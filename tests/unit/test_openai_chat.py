"""OpenAI chat models behind the provider switch (src/agent/openai_chat.py,
src/agent/chat_model.py): message conversion, the tool rules, the reasoning
stream, errors and the same-provider fallback."""

from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

import httpx
import openai
import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_google_genai import ChatGoogleGenerativeAI

from src.agent import chat_model
from src.agent import chat_node as chat_node_module
from src.agent.chat_node import chat_node
from src.agent.content import extract_thinking_and_text
from src.agent.openai_chat import OPENAI_TOOL_RULES, openai_chat_model, to_openai_messages
from src.agent.retry import is_model_unavailable, is_model_unresponsive, is_transient_error
from src.api.utils import add_model_fallback
from src.config import Config
from src.utils.model_roles import slot_of_model

_REQUEST = httpx.Request("POST", "https://foundry.example/openai/v1/responses")


@pytest.fixture(autouse=True)
def _credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "FOUNDRY_ENDPOINT", "https://foundry.example/")
    monkeypatch.setattr(Config, "FOUNDRY_API_KEY", "k")


def _status_error(cls: type[openai.APIStatusError], code: int) -> openai.APIStatusError:
    return cls("boom", response=httpx.Response(code, request=_REQUEST), body=None)


class TestMessages:
    def test_a_pdf_goes_as_a_file_block(self) -> None:
        pdf = {"type": "image", "base64": "JVBER", "mime_type": "application/pdf"}
        photo = {"type": "image", "base64": "iVBOR", "mime_type": "image/png"}

        out = to_openai_messages([HumanMessage(content=[pdf, photo])])

        assert out[0].content[0]["type"] == "file"
        assert out[0].content[0]["mime_type"] == "application/pdf"
        assert out[0].content[1] == photo

    @pytest.mark.parametrize(
        ("mime", "says"), [("video/mp4", "cannot watch videos"), ("audio/mpeg", "cannot listen")]
    )
    def test_video_and_audio_become_a_note_to_tell_the_user(self, mime: str, says: str) -> None:
        media = {"type": "media", "file_uri": "https://files/abc", "mime_type": mime}

        out = to_openai_messages([HumanMessage(content=[{"type": "text", "text": "hi"}, media])])

        note = out[0].content[1]
        assert note["type"] == "text"
        assert says in note["text"]
        assert "Tell the user" in note["text"]

    def test_gemini_thinking_and_signatures_are_dropped(self) -> None:
        """A chat that switched provider mid-conversation (Review Focus 1)."""
        gemini = AIMessage(
            content=[
                {"type": "thinking", "thinking": "hmm", "signature": "c2ln"},
                {"type": "text", "text": "Hello", "extras": {"signature": "c2ln"}},
            ],
            additional_kwargs={"__gemini_function_call_thought_signatures__": {"c1": "c2ln"}},
        )

        out = to_openai_messages([gemini])[0]

        assert out.content == [{"type": "text", "text": "Hello"}]
        assert "__gemini_function_call_thought_signatures__" not in out.additional_kwargs

    def test_the_tool_rules_end_the_system_prompt(self) -> None:
        out = to_openai_messages([SystemMessage(content="You are Moneypenny."), HumanMessage("hi")])

        assert out[0].content == "You are Moneypenny." + OPENAI_TOOL_RULES
        assert "call\n  manage_memory before you reply" in OPENAI_TOOL_RULES
        assert out[1].content == "hi"

    def test_the_request_carries_the_rules_and_the_file_block(self) -> None:
        model = openai_chat_model(
            "gpt-6.1-terra", effort="medium", include_thoughts=True, timeout=5, max_retries=0
        )
        pdf = {"type": "image", "base64": "JVBER", "mime_type": "application/pdf"}

        payload: dict[str, Any] = model._get_request_payload(
            [SystemMessage(content="S"), HumanMessage(content=[pdf])]
        )

        text = str(payload["input"])
        assert "Tool use rules" in text
        assert "input_file" in text
        assert payload["reasoning"] == {"effort": "medium", "summary": "auto"}
        assert payload["store"] is False

    def test_the_reasoning_of_a_tool_round_goes_back_with_its_calls(self) -> None:
        """Dec 9 2026 review: with store=False and no encrypted reasoning, each
        tool round replayed its calls without the reasoning behind them."""
        model = openai_chat_model(
            "gpt-6.1-terra", effort="medium", include_thoughts=False, timeout=5, max_retries=0
        )
        round_one = AIMessage(
            content=[
                {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "ZW5j"}
            ],
            tool_calls=[{"id": "call_1", "name": "get_weather", "args": {}}],
        )
        payload: dict[str, Any] = model._get_request_payload(
            [
                HumanMessage("weather?"),
                round_one,
                ToolMessage(content="sunny", tool_call_id="call_1"),
            ]
        )

        assert "reasoning.encrypted_content" in payload["include"]
        assert any(
            item.get("type") == "reasoning" and item.get("encrypted_content") == "ZW5j"
            for item in payload["input"]
        )


class TestModels:
    def test_a_model_without_tools_gets_no_tool_rules(self) -> None:
        """Dec 9 2026 review: the research writer and the tools-off final reply
        were told to call manage_memory and make changes with a tool."""
        model = chat_model.create_chat_model("gpt-6.1-terra", with_tools=False)

        payload: dict[str, Any] = model._get_request_payload(  # type: ignore[attr-defined]
            [SystemMessage(content="Write the report."), HumanMessage("go")]
        )

        assert "Tool use rules" not in str(payload["input"])

    def test_an_openai_id_builds_an_openai_model_with_the_effort(self) -> None:
        model = chat_model.create_chat_model(
            "gpt-6.1-terra", with_tools=False, thinking_level="low"
        )

        assert not isinstance(model, ChatGoogleGenerativeAI)
        assert model.reasoning == {"effort": "low"}  # type: ignore[attr-defined]

    def test_without_a_thinking_level_the_role_sets_the_effort(self) -> None:
        model = chat_model.create_chat_model("gpt-6.2-sol", with_tools=False, role="writer")

        assert model.reasoning == {"effort": "high"}  # type: ignore[attr-defined]

    def test_without_a_role_a_chat_model_takes_its_slots_effort(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Chat turns, their fallback and the no-tools retry pass no role
        efforts = {**Config.OPENAI_REASONING_EFFORT, "advanced": "high"}
        monkeypatch.setattr(Config, "OPENAI_REASONING_EFFORT", efforts)
        advanced = Config.MODEL_ROLES["openai"]["advanced"]

        model = chat_model.create_chat_model(advanced, with_tools=False)

        assert model.reasoning == {"effort": "high"}  # type: ignore[attr-defined]

    def test_a_gemini_id_still_builds_gemini(self) -> None:
        model = chat_model.create_chat_model("gemini-4-hydrogen", with_tools=False)

        assert isinstance(model, ChatGoogleGenerativeAI)

    def test_no_credentials_no_model(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(Config, "FOUNDRY_ENDPOINT", "http://plain.example/")

        with pytest.raises(ValueError, match="FOUNDRY"):
            chat_model.create_chat_model("gpt-6.1-terra", with_tools=False)


class TestReasoningStream:
    def test_a_reasoning_summary_chunk_is_thinking(self) -> None:
        chunk = [
            {
                "type": "reasoning",
                "id": "rs_1",
                "index": 0,
                "summary": [{"type": "summary_text", "text": "Checking the plan", "index": 0}],
            }
        ]

        assert extract_thinking_and_text(chunk) == ("Checking the plan", "")

    def test_a_text_chunk_is_text(self) -> None:
        chunk = [{"type": "text", "text": "Hi", "annotations": [], "id": "msg_1", "index": 1}]

        assert extract_thinking_and_text(chunk) == (None, "Hi")


class TestErrors:
    def test_a_timeout_is_unresponsive(self) -> None:
        assert is_model_unresponsive(openai.APITimeoutError(request=_REQUEST))

    def test_a_503_is_unavailable(self) -> None:
        assert is_model_unavailable(_status_error(openai.InternalServerError, 503))

    def test_rate_limits_and_5xx_are_retried_but_not_400s(self) -> None:
        assert is_transient_error(_status_error(openai.RateLimitError, 429))
        assert is_transient_error(_status_error(openai.InternalServerError, 500))
        assert not is_transient_error(_status_error(openai.BadRequestError, 400))


class TestFallback:
    def test_openai_down_never_calls_gemini(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Both OpenAI models time out: the turn fails; no Gemini model is ever
        built (Review Focus 3: Gemini may be cut off)."""
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        gemini = MagicMock(side_effect=AssertionError("Gemini built"))
        monkeypatch.setattr(chat_model, "ChatGoogleGenerativeAI", gemini)
        down = MagicMock()
        down.invoke.side_effect = openai.APITimeoutError(request=_REQUEST)
        down.bind_tools.return_value = down
        monkeypatch.setattr(chat_model, "openai_chat_model", lambda *_a, **_k: down)

        factory = chat_model.fallback_model_factory("gpt-6.1-terra", True, False, [])
        assert factory is not None
        with pytest.raises(openai.APITimeoutError):
            chat_node(
                {"messages": [HumanMessage("hi")], "tool_retries": 0, "tool_rounds": 0},
                down,
                fallback=factory,
                model_name="gpt-6.1-terra",
            )

        assert factory()[0] == "gpt-6.2-sol"
        gemini.assert_not_called()


class TestFallbackNote:
    """The reply records the model that answered (costs price it); the API
    shows its slot, the name the picker uses."""

    @pytest.mark.parametrize(
        ("model", "slot"),
        [
            ("gpt-6.2-sol", "balanced"),
            ("gemini-4-hydrogen", "fast"),
            ("gemini-4-carbon", "advanced"),
        ],
    )
    def test_the_slot_of_a_model(self, model: str, slot: str) -> None:
        assert slot_of_model(model) == slot

    def test_the_api_shows_the_slot(self) -> None:
        data: dict[str, object] = {}

        add_model_fallback(data, SimpleNamespace(model_fallback="gpt-6.1-terra"))  # type: ignore[arg-type]

        assert data["model_fallback"] == "fast"
