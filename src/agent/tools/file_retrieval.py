"""File retrieval tool for accessing files from conversation history."""

import base64
import json
from typing import Any

from langchain_core.tools import tool

from src.agent.gemini_files import GeminiFileError, ensure_gemini_file_uri_for_key
from src.agent.message_content import office_text_for_model
from src.agent.tools.conversation_files import load_conversation_file
from src.agent.tools.errors import tool_error
from src.config import Config
from src.services.model_provider import active_provider
from src.utils.files import gemini_mime_type, is_media_mime, media_unsupported_reason
from src.utils.images import downscale_image_for_reference
from src.utils.logging import get_logger
from src.utils.office_text import OFFICE_KINDS

logger = get_logger(__name__)


@tool
def retrieve_file(
    message_id: str,
    file_index: int = 0,
) -> str | list[dict[str, Any]]:
    """Retrieve a file from conversation history for analysis.

    Use this tool to:
    - Retrieve a specific file by message_id and file_index for analysis
    - Get images from earlier messages to use with generate_image as references
    - View a video from an earlier message again (videos are only attached on
      the turn they were uploaded)

    Retention: uploaded attachments are temporary — videos are kept 7 days,
    images and other files 30 days. Files marked `"expired": true` in the
    history metadata are gone and CANNOT be retrieved - tell the user instead
    of calling this tool.

    The message_id and file_index can be found in the conversation history metadata.
    Each message with files (the user's uploads, and your own replies' generated images
    and code outputs) includes a "files" array with "id" in format "message_id:file_index".

    Args:
        message_id: The message ID containing the file (from history metadata).
        file_index: Index of the file in the message (0-based, default 0).

    Returns:
        Multimodal content with the file data for analysis (images, PDFs),
        text content for text files, or JSON with error field if not found.

    Examples:
        - retrieve_file(message_id="msg-abc123", file_index=0) - Get first file from message
        - retrieve_file(message_id="msg-abc123") - Same as above (file_index defaults to 0)

    After retrieving an image, you can pass it to generate_image using:
        generate_image(prompt="...", history_image_message_id="msg-abc123", history_image_file_index=0)
    """
    loaded = load_conversation_file(message_id, file_index)
    if isinstance(loaded, str):
        return loaded
    return build_file_content(
        source=f"message {message_id}",
        file_id=loaded.file_id,
        file_name=loaded.name,
        mime_type=loaded.mime_type,
        data=loaded.data,
    )


def _needs_files_api(data: bytes) -> bool:
    """An image or PDF too big to send inline: Gemini takes it via its Files
    API; OpenAI has none, so there it goes inline anyway."""
    return len(data) > Config.GEMINI_INLINE_FILE_MAX_BYTES and active_provider() == "gemini"


def _via_files_api(
    header: str, file_name: str, file_id: str, mime_type: str, data: bytes
) -> str | list[dict[str, str]]:
    """Video and audio always, and oversized images/PDFs, go via the Gemini
    Files API (no base64: a 100MB video would be needlessly inflated)."""
    if active_provider() != "gemini":
        # OpenAI takes neither video nor audio, and has no Files API to send them by
        note = f"[{file_name} could not be opened: {media_unsupported_reason(mime_type)}.]"
        return [{"type": "text", "text": header}, {"type": "text", "text": note}]
    kind = mime_type.split("/")[0] if is_media_mime(mime_type) else "file"
    try:
        uri = ensure_gemini_file_uri_for_key(file_id, data, mime_type)
    except GeminiFileError as e:
        return tool_error(f"Failed to prepare {kind} for viewing: {e}")
    logger.info(
        "retrieve_file: file prepared via Files API",
        extra={"file_id": file_id, "mime_type": mime_type},
    )
    return [
        {"type": "text", "text": header},
        {"type": "media", "file_uri": uri, "mime_type": gemini_mime_type(mime_type)},
    ]


def build_file_content(
    *,
    source: str,
    file_id: str,
    file_name: str,
    mime_type: str,
    data: bytes,
) -> str | list[dict[str, Any]]:
    """Turn file bytes into tool content the chat model can consume
    (retrieve_file and open_document).

    Everything returned here is sent inline on every later model call in the
    turn, so it must stay well under Gemini's ~20 MB inline request limit.

    Args:
        source: Where the file comes from, for the header ("message <id>")
        file_id: The file's id - its Files API cache key and the id Office
            text names ("<message_id>:<index>", "doc:<id>")
    """
    binary_data = data
    file_size = len(binary_data)
    header = f"Here is {file_name} ({mime_type}, {file_size} bytes) from {source}:"

    # Analysis doesn't need more than ~2K pixels; shrinks 4K generations ~10x
    if mime_type.startswith("image/"):
        binary_data, mime_type = downscale_image_for_reference(binary_data, mime_type)

    is_visual = mime_type.startswith("image/") or mime_type == "application/pdf"
    if is_media_mime(mime_type) or (is_visual and _needs_files_api(binary_data)):
        return _via_files_api(header, file_name, file_id, mime_type, binary_data)

    if is_visual:
        return [
            {"type": "text", "text": header},
            {
                "type": "image",  # LangChain uses "image" type for both images and PDFs
                "base64": base64.b64encode(binary_data).decode("utf-8"),
                "mime_type": mime_type,
            },
        ]

    if mime_type in OFFICE_KINDS:
        return office_text_for_model(file_name, mime_type, binary_data, file_id)

    # For text files, decode and return as (capped) text
    if mime_type.startswith("text/") or mime_type in (
        "application/json",
        "application/xml",
    ):
        try:
            text_content = binary_data.decode("utf-8")
        except UnicodeDecodeError:
            pass  # Fall through to the metadata-only return
        else:
            max_chars = Config.RETRIEVE_FILE_TEXT_MAX_CHARS
            if len(text_content) > max_chars:
                shown = text_content[:max_chars]  # cut: the note after it
                text_content = (
                    f"{shown}\n\n[... truncated: showing the first "
                    f"{max_chars} of {len(text_content)} characters]"
                )
            return f"Here is the content of {file_name} ({mime_type}):\n\n{text_content}"

    # Other binary files: base64 as text is unreadable to the model and costs
    # tokens proportional to size, so return metadata only
    return json.dumps(
        {
            "success": True,
            "file": {
                "id": file_id,
                "name": file_name,
                "type": mime_type,
                "size": file_size,
            },
            "note": "Binary file content cannot be shown directly.",
        }
    )
