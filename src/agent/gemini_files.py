"""Bridge to the Gemini Files API for large media (videos).

Gemini's inline generateContent limit is ~20MB, so videos are uploaded to
the Files API and referenced by file_uri. Uploaded files live 48h on
Google's side; we cache the URI in kv_store for 47h and re-upload on demand.
"""

import base64
import binascii
import io
import json
import time
from datetime import timedelta
from typing import Any

from google import genai
from google.genai import types as genai_types

from src.agent.gemini_clients import shared_genai_client
from src.db.models import db
from src.db.models.timestamps import from_db
from src.services.gemini_file_cache import GEMINI_FILES_NAMESPACE, SYSTEM_KV_USER_ID, cache_key
from src.services.model_provider import active_provider
from src.utils.clock import to_api, utc_now
from src.utils.files import (
    UploadedFile,
    gemini_mime_type,
    is_media_mime,
    media_unsupported_reason,
)
from src.utils.logging import get_logger

logger = get_logger(__name__)

CACHE_TTL_HOURS = 47  # Gemini keeps files 48h; refresh one hour early
POLL_INTERVAL_SECONDS = 2
PROCESSING_TIMEOUT_SECONDS = 120


class GeminiFileError(Exception):
    """Raised when uploading or processing a file via the Files API fails."""


def _get_client() -> genai.Client:
    return shared_genai_client()


def _get_cached_uri(key: str) -> str | None:
    raw = db.kv_get(SYSTEM_KV_USER_ID, GEMINI_FILES_NAMESPACE, key)
    if not raw:
        return None
    try:
        entry = json.loads(raw)
        if utc_now() < from_db(entry["expires_at"]):
            return str(entry["uri"])
    except json.JSONDecodeError, KeyError, TypeError, ValueError:
        pass
    return None


def ensure_gemini_file_uri(message_id: str, file_index: int, data: bytes, mime_type: str) -> str:
    """Return an ACTIVE Gemini Files API URI for an attachment, uploading if needed.

    Raises:
        GeminiFileError: if upload or server-side processing fails.
    """
    return ensure_gemini_file_uri_for_key(cache_key(message_id, file_index), data, mime_type)


def ensure_gemini_file_uri_for_key(key: str, data: bytes, mime_type: str) -> str:
    """Return an ACTIVE Gemini Files API URI for these bytes, cached under ``key``
    ("<message_id>:<index>" for attachments, "doc:<id>" for saved documents).

    Raises:
        GeminiFileError: if upload or server-side processing fails.
    """
    cached = _get_cached_uri(key)
    if cached:
        logger.debug("Gemini file URI cache hit", extra={"cache_key": key})
        return cached

    client = _get_client()
    logger.info(
        "Uploading file to Gemini Files API",
        extra={"cache_key": key, "mime_type": mime_type, "size": len(data)},
    )

    def _state_name(f: Any) -> str:
        return f.state.name if f.state else "UNKNOWN"

    try:
        gfile = client.files.upload(
            file=io.BytesIO(data),
            config=genai_types.UploadFileConfig(mime_type=gemini_mime_type(mime_type)),
        )
        deadline = time.monotonic() + PROCESSING_TIMEOUT_SECONDS
        while _state_name(gfile) == "PROCESSING":
            if time.monotonic() > deadline:
                raise GeminiFileError("Timed out waiting for Gemini to process the file")
            time.sleep(POLL_INTERVAL_SECONDS)
            if not gfile.name:
                raise GeminiFileError("Gemini file upload returned no file name")
            gfile = client.files.get(name=gfile.name)
    except GeminiFileError:
        raise
    except Exception as e:
        raise GeminiFileError(f"Gemini Files API upload failed: {e}") from e

    if _state_name(gfile) != "ACTIVE":
        raise GeminiFileError(f"Gemini file processing failed (state: {_state_name(gfile)})")

    expires_at = to_api(utc_now() + timedelta(hours=CACHE_TTL_HOURS))
    if not gfile.uri:
        raise GeminiFileError("Gemini returned an ACTIVE file without a URI")

    db.kv_set(
        SYSTEM_KV_USER_ID,
        GEMINI_FILES_NAMESPACE,
        key,
        json.dumps({"uri": gfile.uri, "name": gfile.name, "expires_at": expires_at}),
    )
    return str(gfile.uri)


def attach_gemini_file_uris(message_id: str, files: list[UploadedFile]) -> None:
    """Upload video and audio attachments to the Files API, annotating file dicts in place.

    Adds "gemini_file_uri" on success or "gemini_upload_error" on failure.
    Never raises — a failed video upload must not fail the whole chat request.
    On OpenAI, which takes neither video nor audio, nothing is uploaded: the
    error says so, and the model is told.
    """
    on_gemini = active_provider() == "gemini"
    for idx, file in enumerate(files):
        mime_type = file.get("type", "")
        if not is_media_mime(mime_type):
            continue
        if not on_gemini:
            file["gemini_upload_error"] = media_unsupported_reason(mime_type)
            continue
        try:
            data = base64.b64decode(file.get("data", ""))
            file["gemini_file_uri"] = ensure_gemini_file_uri(message_id, idx, data, mime_type)
        except Exception as e:
            # Broad catch is deliberate: any failure here (upload, DB cache,
            # client construction) must degrade to a text notice for the LLM,
            # never fail the whole chat request.
            logger.error(  # noqa: TRY400 - traceback only for unexpected errors (exc_info below)
                "Failed to prepare media for Gemini",
                extra={"message_id": message_id, "file_index": idx, "error": str(e)},
                exc_info=not isinstance(e, (GeminiFileError, binascii.Error)),
            )
            file["gemini_upload_error"] = str(e)
