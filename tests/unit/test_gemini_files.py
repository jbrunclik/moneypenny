"""Tests for the Gemini Files API bridge."""

import base64
import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from src.agent import gemini_files
from src.agent.gemini_files import (
    GeminiFileError,
    attach_gemini_file_uris,
    ensure_gemini_file_uri,
    ensure_gemini_file_uri_for_key,
)
from src.services.gemini_file_cache import (
    GEMINI_FILES_NAMESPACE,
    SYSTEM_KV_USER_ID,
    delete_cached_file_uri,
)


@pytest.fixture(autouse=True)
def _use_test_db(test_database, monkeypatch):
    """Point the module's db reference at the isolated test database."""
    monkeypatch.setattr(gemini_files, "db", test_database)
    yield


def _mock_client(state_sequence=("ACTIVE",), uri="https://files.example/f1"):
    """Build a genai client mock whose files.get walks state_sequence."""
    client = MagicMock()
    uploaded = SimpleNamespace(
        name="files/f1", uri=uri, state=SimpleNamespace(name=state_sequence[0])
    )
    client.files.upload.return_value = uploaded
    states = [
        SimpleNamespace(name="files/f1", uri=uri, state=SimpleNamespace(name=s))
        for s in state_sequence[1:]
    ]
    client.files.get.side_effect = states
    return client


class TestEnsureGeminiFileUri:
    def test_uploads_and_caches(self, test_database) -> None:
        client = _mock_client(("ACTIVE",))
        with patch("src.agent.gemini_files._get_client", return_value=client):
            uri = ensure_gemini_file_uri("msg-1", 0, b"vid", "video/mp4")
        assert uri == "https://files.example/f1"
        cached = test_database.kv_get(SYSTEM_KV_USER_ID, GEMINI_FILES_NAMESPACE, "msg-1:0")
        assert cached is not None
        assert json.loads(cached)["uri"] == uri

    def test_any_key_caches_under_that_key(self, test_database) -> None:
        client = _mock_client(("ACTIVE",))
        with patch("src.agent.gemini_files._get_client", return_value=client):
            uri = ensure_gemini_file_uri_for_key("doc:abc", b"%PDF", "application/pdf")
            ensure_gemini_file_uri_for_key("doc:abc", b"%PDF", "application/pdf")
        assert client.files.upload.call_count == 1
        cached = test_database.kv_get(SYSTEM_KV_USER_ID, GEMINI_FILES_NAMESPACE, "doc:abc")
        assert cached is not None
        assert json.loads(cached)["uri"] == uri

    def test_cache_hit_skips_upload(self) -> None:
        client = _mock_client(("ACTIVE",))
        with patch("src.agent.gemini_files._get_client", return_value=client):
            ensure_gemini_file_uri("msg-2", 0, b"vid", "video/mp4")
            ensure_gemini_file_uri("msg-2", 0, b"vid", "video/mp4")
        assert client.files.upload.call_count == 1

    def test_expired_cache_reuploads(self, test_database) -> None:
        test_database.kv_set(
            SYSTEM_KV_USER_ID,
            GEMINI_FILES_NAMESPACE,
            "msg-old:0",
            json.dumps(
                {
                    "uri": "https://files.example/stale",
                    "name": "files/stale",
                    "expires_at": "2020-01-01T00:00:00",
                }
            ),
        )
        client = _mock_client(("ACTIVE",))
        with patch("src.agent.gemini_files._get_client", return_value=client):
            uri = ensure_gemini_file_uri("msg-old", 0, b"vid", "video/mp4")
        assert uri == "https://files.example/f1"
        assert client.files.upload.call_count == 1

    def test_polls_until_active(self) -> None:
        client = _mock_client(("PROCESSING", "ACTIVE"))
        with (
            patch("src.agent.gemini_files._get_client", return_value=client),
            patch("src.agent.gemini_files.time.sleep"),
        ):
            uri = ensure_gemini_file_uri("msg-3", 0, b"vid", "video/mp4")
        assert uri == "https://files.example/f1"

    def test_failed_processing_raises(self) -> None:
        client = _mock_client(("PROCESSING", "FAILED"))
        with (
            patch("src.agent.gemini_files._get_client", return_value=client),
            patch("src.agent.gemini_files.time.sleep"),
            pytest.raises(GeminiFileError),
        ):
            ensure_gemini_file_uri("msg-4", 0, b"vid", "video/mp4")

    def test_upload_exception_wrapped(self) -> None:
        client = MagicMock()
        client.files.upload.side_effect = RuntimeError("network down")
        with (
            patch("src.agent.gemini_files._get_client", return_value=client),
            pytest.raises(GeminiFileError, match="network down"),
        ):
            ensure_gemini_file_uri("msg-5", 0, b"vid", "video/mp4")


class TestAttachGeminiFileUris:
    def test_attaches_uri_to_videos_only(self) -> None:
        client = _mock_client(("ACTIVE",))
        files = [
            {"name": "a.png", "type": "image/png", "data": base64.b64encode(b"x").decode()},
            {"name": "b.mp4", "type": "video/mp4", "data": base64.b64encode(b"v").decode()},
        ]
        with patch("src.agent.gemini_files._get_client", return_value=client):
            attach_gemini_file_uris("msg-6", files)
        assert "gemini_file_uri" not in files[0]
        assert files[1]["gemini_file_uri"] == "https://files.example/f1"

    def test_upload_failure_sets_error_not_exception(self) -> None:
        client = _mock_client(("PROCESSING", "FAILED"))
        files = [{"name": "b.mp4", "type": "video/mp4", "data": base64.b64encode(b"v").decode()}]
        with (
            patch("src.agent.gemini_files._get_client", return_value=client),
            patch("src.agent.gemini_files.time.sleep"),
        ):
            attach_gemini_file_uris("msg-7", files)
        assert "gemini_file_uri" not in files[0]
        assert "gemini_upload_error" in files[0]


class TestAttachOnOpenAI:
    """OpenAI takes neither video nor audio: no Files API upload, and the
    model is told it cannot watch or listen."""

    @pytest.mark.parametrize(
        ("mime", "reason"),
        [
            ("video/mp4", "this assistant cannot watch videos"),
            ("audio/x-m4a", "this assistant cannot listen to audio"),
        ],
    )
    def test_media_is_not_uploaded(self, mime: str, reason: str) -> None:
        files = [{"name": "b", "type": mime, "data": base64.b64encode(b"v").decode()}]
        with (
            patch("src.agent.gemini_files.active_provider", return_value="openai"),
            patch("src.agent.gemini_files._get_client") as client,
        ):
            attach_gemini_file_uris("msg-10", files)

        client.assert_not_called()
        assert "gemini_file_uri" not in files[0]
        assert files[0]["gemini_upload_error"] == reason


class TestAttachAudio:
    def test_audio_is_uploaded_with_a_type_gemini_knows(self) -> None:
        client = _mock_client(("ACTIVE",))
        files = [{"name": "m.m4a", "type": "audio/x-m4a", "data": base64.b64encode(b"a").decode()}]
        with patch("src.agent.gemini_files._get_client", return_value=client):
            attach_gemini_file_uris("msg-9", files)
        assert files[0]["gemini_file_uri"] == "https://files.example/f1"
        config = client.files.upload.call_args.kwargs["config"]
        assert config.mime_type == "audio/mp4"


class TestDeleteCachedFileUri:
    def test_deletes_cache_entry(self, test_database) -> None:
        test_database.kv_set(SYSTEM_KV_USER_ID, GEMINI_FILES_NAMESPACE, "msg-8:0", '{"uri": "x"}')
        with patch("src.db.models.db", test_database):
            delete_cached_file_uri("msg-8", 0)
        assert test_database.kv_get(SYSTEM_KV_USER_ID, GEMINI_FILES_NAMESPACE, "msg-8:0") is None


class TestAttachNeverRaises:
    def test_unexpected_exception_degrades_to_error_annotation(self) -> None:
        """DB/client failures must not propagate — the chat request must survive."""
        files = [{"name": "b.mp4", "type": "video/mp4", "data": base64.b64encode(b"v").decode()}]
        with patch(
            "src.agent.gemini_files.ensure_gemini_file_uri",
            side_effect=RuntimeError("db lock timeout"),
        ):
            attach_gemini_file_uris("msg-9", files)
        assert "gemini_file_uri" not in files[0]
        assert "db lock timeout" in files[0]["gemini_upload_error"]

    def test_active_file_without_uri_raises_gemini_error(self) -> None:
        client = _mock_client(("ACTIVE",), uri=None)
        with (
            patch("src.agent.gemini_files._get_client", return_value=client),
            pytest.raises(GeminiFileError, match="without a URI"),
        ):
            ensure_gemini_file_uri("msg-10", 0, b"vid", "video/mp4")
