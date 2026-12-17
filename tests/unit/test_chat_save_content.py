"""The reply text save_message_to_db stores for files-only and stopped turns."""

import logging
from typing import Any
from unittest.mock import MagicMock, patch

import pytest

from src.agent.cancellation import STOPPED_EMPTY_TEXT
from src.agent.tool_results import get_full_tool_results, store_tool_result
from src.api.helpers.chat_save import save_message_to_db
from src.config import Config


def _saved_content(
    content: str,
    files: list[dict],
    stop_reason: str | None,
    model: str = "model",
    usage: dict[str, Any] | None = None,
) -> str:
    """Run the save with every collaborator faked; return the text it persisted."""
    module = "src.api.helpers.chat_save"
    with (
        patch(f"{module}.db") as mock_db,
        patch(f"{module}._extract_stream_metadata", return_value=([], [], "en")),
        patch(f"{module}._collect_generated_files", return_value=(files, [])),
        patch(f"{module}._research_for_turn", return_value=None),
        patch(f"{module}.resolve_title_update", return_value=None),
        patch(f"{module}.calculate_and_save_message_cost", return_value=0.0),
        patch(f"{module}.extract_artifact_refs", return_value=[]),
        patch(f"{module}.build_tool_outputs", return_value=None),
    ):
        mock_db.add_message.return_value = MagicMock(id="m1")
        result = save_message_to_db(
            content,
            [],
            [],
            usage or {},
            "c1",
            "u1",
            model,
            "hi",
            "r1",
            True,
            stop_reason=stop_reason,
        )
    assert result is not None
    return mock_db.add_message.call_args.args[2]


def test_files_only_turn_gets_the_default_text() -> None:
    saved = _saved_content("", [{"name": "a.png"}], None)
    assert saved == Config.DEFAULT_IMAGE_GENERATION_MESSAGE


def test_stopped_turn_without_text_gets_the_stop_placeholder() -> None:
    assert _saved_content("  ", [], "user") == STOPPED_EMPTY_TEXT


def test_text_is_saved_as_is() -> None:
    assert _saved_content("hello", [{"name": "a.png"}], "user") == "hello"


def _turn_line(caplog: pytest.LogCaptureFixture) -> logging.LogRecord:
    return next(r for r in caplog.records if r.getMessage() == "Chat turn completed and saved")


def test_the_turn_line_names_the_answering_model_and_its_provider(
    caplog: pytest.LogCaptureFixture,
) -> None:
    gpt = Config.MODEL_ROLES["openai"]["balanced"]
    with caplog.at_level(logging.INFO):
        _saved_content("hello", [], None, model=gpt)
    line = _turn_line(caplog)
    assert line.model == gpt
    assert line.provider == "openai"


def test_a_fallback_reply_logs_the_model_that_answered(caplog: pytest.LogCaptureFixture) -> None:
    fast = Config.MODEL_ROLES["gemini"]["fast"]
    with caplog.at_level(logging.INFO):
        _saved_content(
            "hello",
            [],
            None,
            model=Config.MODEL_ROLES["gemini"]["advanced"],
            usage={"model_fallback": fast},
        )
    line = _turn_line(caplog)
    assert (line.model, line.provider) == (fast, "gemini")


def test_a_saved_reply_survives_a_failing_follow_up_step() -> None:
    """The save reported a failure when only the bookkeeping after it broke, and
    a batch turn then deleted the reply it had just stored."""
    module = "src.api.helpers.chat_save"
    with (
        patch(f"{module}.db") as mock_db,
        patch(f"{module}._extract_stream_metadata", return_value=([], [], "en")),
        patch(f"{module}._collect_generated_files", return_value=([], [])),
        patch(f"{module}._research_for_turn", return_value=None),
        patch(f"{module}.extract_artifact_refs", return_value=[]),
        patch(f"{module}.build_tool_outputs", return_value=None),
        patch(f"{module}.calculate_and_save_message_cost", side_effect=RuntimeError("locked")),
        patch(f"{module}.resolve_title_update", return_value="A title"),
        patch(f"{module}.record_turn_facts") as facts,
    ):
        mock_db.add_message.return_value = MagicMock(id="m1")
        mock_db.link_proposals.side_effect = RuntimeError("locked")
        saved = save_message_to_db("hello", [], [], {}, "c1", "u1", "model", "hi", "r1", True)

    assert saved is not None and saved.message_id == "m1"
    assert saved.generated_title == "A title"
    facts.assert_called_once()


def test_a_failed_save_keeps_the_tool_results_for_the_retry() -> None:
    """The cleanup thread saves again; the first try had taken the files."""
    store_tool_result("r-retry", "an image")
    with patch("src.api.helpers.chat_save.db") as mock_db:
        mock_db.add_message.side_effect = RuntimeError("locked")
        assert (
            save_message_to_db("hello", [], [], {}, "c1", "u1", "model", "hi", "r-retry", True)
            is None
        )
    assert [r["content"] for r in get_full_tool_results("r-retry")] == ["an image"]
