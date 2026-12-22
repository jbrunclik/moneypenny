"""A model that is down (503 UNAVAILABLE) fails fast and the turn falls back
to the other MODELS tier (Aug 27 2026: Flash 503'd for minutes while Pro was
up; stacked SDK + with_retry retries kept turns on "Thinking" ~3 min/call)."""

from typing import Any
from unittest.mock import MagicMock

import httpx2
import openai
import pytest
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

from src.agent import chat_model
from src.agent import chat_node as chat_node_module
from src.agent.chat_model import fallback_model_id
from src.agent.chat_node import chat_node
from src.agent.retry import (
    PartialStreamError,
    fallback_reason,
    is_model_unavailable,
    is_model_unresponsive,
    is_provider_overloaded,
    with_retry,
)
from src.agent.turn_usage import batch_usage_info
from src.api.errors import APIError
from src.api.helpers.stream_consumer import build_error_data
from src.api.routes.chat import raise_chat_error
from src.config import Config

# Exactly as logged in prod on Aug 27 2026
_PROD_503 = (
    "503 UNAVAILABLE. {'error': {'code': 503, 'message': 'This model is currently "
    "experiencing high demand. Spikes in demand are usually temporary. Please try "
    "again later.', 'status': 'UNAVAILABLE'}}"
)


# Azure's, exactly as logged in prod on Dec 16 2026 (GPT-6.3 Astra)
_PROD_OPENAI_OVERLOADED = (
    "The system is currently experiencing high demand and cannot process your request. "
    "Your request exceeds the maximum usage size allowed during peak load. For improved "
    "capacity reliability, consider switching to Provisioned Throughput."
)


def _openai_overloaded() -> Exception:
    """A 200 stream that then sent an error event: a bare APIError, no status."""
    request = httpx2.Request("POST", "https://foundry.example/")
    return openai.APIError(_PROD_OPENAI_OVERLOADED, request, body=None)


class TestOpenAIOverloaded:
    def test_it_counts_as_unavailable(self) -> None:
        assert is_model_unavailable(_openai_overloaded())
        assert fallback_reason(_openai_overloaded()) == "unavailable"

    def test_not_after_streamed_text(self) -> None:
        error = PartialStreamError(_PROD_OPENAI_OVERLOADED)
        error.__cause__ = _openai_overloaded()
        assert not is_model_unavailable(error)
        assert not is_model_unresponsive(error)

    def test_the_turn_falls_back_after_one_try(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        primary = MagicMock()
        primary.invoke.side_effect = _openai_overloaded()
        backup = MagicMock()
        backup.invoke.return_value = AIMessage(content="answer")

        out = chat_node(_state(), primary, fallback=lambda: ("gpt-6.1-terra", backup))

        assert out["model_fallback"] == "gpt-6.1-terra"
        assert primary.invoke.call_count == 1

    def test_the_user_is_told_the_provider_is_overloaded(self) -> None:
        for error in (_openai_overloaded(), PartialStreamError(_PROD_OPENAI_OVERLOADED)):
            data = build_error_data(error)
            assert data["code"] == "SERVICE_UNAVAILABLE"
            assert "overloaded" in data["message"]
            assert data["retryable"] is True

    def test_the_batch_route_says_so_too(self) -> None:
        with pytest.raises(APIError) as caught:
            raise_chat_error(_openai_overloaded())
        assert caught.value.code == "SERVICE_UNAVAILABLE"
        assert caught.value.status_code == 503

    def test_the_words_inside_a_long_payload_do_not_count(self) -> None:
        assert not is_provider_overloaded(ValueError("x" * 400 + " experiencing high demand"))


class TestDetection:
    def test_the_logged_prod_error_is_model_unavailable(self) -> None:
        assert is_model_unavailable(RuntimeError(_PROD_503))

    def test_a_wrapped_503_is_found_in_the_cause_chain(self) -> None:
        try:
            try:
                raise RuntimeError(_PROD_503)
            except RuntimeError as inner:
                raise ValueError("ChatGoogleGenerativeAIError: invoke failed") from inner
        except ValueError as outer:
            assert is_model_unavailable(outer)

    @pytest.mark.parametrize(
        "message", ["429 RESOURCE_EXHAUSTED. quota", "timeout", "500 INTERNAL error"]
    )
    def test_other_errors_are_not(self, message: str) -> None:
        assert not is_model_unavailable(RuntimeError(message))

    def test_with_retry_does_not_retry_a_model_that_is_down(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        calls = MagicMock(side_effect=RuntimeError(_PROD_503))

        with pytest.raises(RuntimeError):
            with_retry(calls, max_retries=3)()

        assert calls.call_count == 1


# Exactly as logged in prod on Nov 26 2026 (Carbon hung for 20+ minutes)
_PROD_504 = (
    "504 DEADLINE_EXCEEDED. {'error': {'code': 504, 'message': 'Deadline expired "
    "before operation could complete.', 'status': 'DEADLINE_EXCEEDED'}}"
)


def _sdk_504() -> Exception:
    """What the SDK raises for it (a plain RuntimeError is not retried at all)."""
    from langchain_google_genai.chat_models import GoogleAPIError

    return GoogleAPIError(code=504, response_json={"error": {"status": "DEADLINE_EXCEEDED"}})


class TestUnresponsive:
    """Nov 26 2026: Carbon answered every call with a 504 or nothing for 180 s;
    three retries per call ran each turn into its 10-minute limit, no reply."""

    def test_the_logged_prod_504_is_unresponsive(self) -> None:
        assert is_model_unresponsive(RuntimeError(_PROD_504))

    def test_the_sdks_504_is_unresponsive(self) -> None:
        from langchain_google_genai.chat_models import GoogleAPIError

        err = GoogleAPIError(code=504, response_json={"error": {"status": "DEADLINE_EXCEEDED"}})
        assert is_model_unresponsive(err)

    def test_a_read_timeout_is_unresponsive(self) -> None:
        import httpx
        import httpx2

        assert is_model_unresponsive(httpx2.ReadTimeout("The read operation timed out"))
        assert is_model_unresponsive(httpx.ReadTimeout("The read operation timed out"))
        assert is_model_unresponsive(TimeoutError("The read operation timed out"))

    def test_a_wrapped_timeout_is_found_in_the_cause_chain(self) -> None:
        import httpx2

        try:
            try:
                raise httpx2.ReadTimeout("The read operation timed out")
            except httpx2.ReadTimeout as inner:
                raise RuntimeError("Error calling model") from inner
        except RuntimeError as outer:
            assert is_model_unresponsive(outer)

    def test_a_503_is_unresponsive_too(self) -> None:
        assert is_model_unresponsive(RuntimeError(_PROD_503))

    @pytest.mark.parametrize(
        "message", ["429 RESOURCE_EXHAUSTED. quota", "500 INTERNAL error", "400 INVALID_ARGUMENT"]
    )
    def test_other_errors_are_not(self, message: str) -> None:
        assert not is_model_unresponsive(RuntimeError(message))

    def test_a_connection_reset_is_not(self) -> None:
        """A dropped connection is retried on the same model, as before."""
        import httpx2

        assert not is_model_unresponsive(httpx2.ConnectError("[Errno 104] reset"))

    def test_a_failure_after_streamed_text_is_not(self) -> None:
        from src.agent.retry import PartialStreamError

        try:
            try:
                raise RuntimeError(_PROD_504)
            except RuntimeError as inner:
                raise PartialStreamError("after text") from inner
        except PartialStreamError as outer:
            assert not is_model_unresponsive(outer)

    def test_with_retry_still_retries_a_504_without_a_fallback(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        calls = MagicMock(side_effect=[_sdk_504(), "ok"])

        assert with_retry(calls, max_retries=3)() == "ok"

    def test_with_retry_gives_up_at_once_when_told_to(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        calls = MagicMock(side_effect=RuntimeError(_PROD_504))

        with pytest.raises(RuntimeError):
            with_retry(calls, max_retries=3, give_up=is_model_unresponsive)()

        assert calls.call_count == 1


class TestFallbackBySlot:
    """Fallback goes by slot on the model's own provider, never across."""

    @pytest.mark.parametrize(
        ("model", "fallback"),
        [
            ("gemini-4-helium", "gemini-4-neon"),
            ("gemini-4-neon", "gemini-4-helium"),
            ("gemini-4-carbon", "gemini-4-helium"),
            ("gpt-6.1-terra", "gpt-6.2-sol"),
            ("gpt-6.2-sol", "gpt-6.1-terra"),
            ("gpt-6.3-astra", "gpt-6.1-terra"),
        ],
    )
    def test_each_slot_falls_back_on_its_own_provider(self, model: str, fallback: str) -> None:
        assert fallback_model_id(model) == fallback

    def test_every_fallback_is_another_model_of_the_same_provider(self) -> None:
        for provider, roles in Config.MODEL_ROLES.items():
            for slot in ("fast", "balanced", "advanced"):
                fallback = fallback_model_id(roles[slot])
                assert fallback in roles.values() and fallback != roles[slot], (provider, slot)

    def test_unknown_model_has_no_fallback(self) -> None:
        assert fallback_model_id("some-other-model") is None
        assert fallback_model_id("gemini-3.5-flash-lite") is None  # a side role, not a slot


def _state() -> Any:
    return {"messages": [HumanMessage(content="hi")], "tool_retries": 0, "tool_rounds": 0}


class TestChatNodeFallback:
    def test_falls_back_and_marks_the_reply(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        primary = MagicMock(model_name="gemini-fast")
        primary.invoke.side_effect = RuntimeError(_PROD_503)
        backup = MagicMock(model_name="gemini-pro")
        backup.invoke.return_value = AIMessage(content="answer")

        out = chat_node(_state(), primary, fallback=lambda: ("gemini-pro", backup))

        assert out["messages"][0].content == "answer"
        assert out["messages"][0].response_metadata["model_fallback"] == "gemini-pro"
        assert out["model_fallback"] == "gemini-pro"
        assert primary.invoke.call_count == 1

    def test_later_rounds_of_the_turn_stay_on_the_fallback(self) -> None:
        primary = MagicMock(model_name="gemini-fast")
        backup = MagicMock(model_name="gemini-pro")
        backup.invoke.return_value = AIMessage(content="again")
        state = {**_state(), "model_fallback": "gemini-pro"}

        out = chat_node(state, primary, fallback=lambda: ("gemini-pro", backup))

        primary.invoke.assert_not_called()
        assert out["messages"][0].response_metadata["model_fallback"] == "gemini-pro"

    @pytest.mark.parametrize("error", [RuntimeError(_PROD_504), TimeoutError("timed out")])
    def test_a_504_or_a_timeout_falls_back_after_one_try(
        self, monkeypatch: pytest.MonkeyPatch, error: Exception
    ) -> None:
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        primary = MagicMock(model_name="gemini-4-carbon")
        primary.invoke.side_effect = error
        backup = MagicMock(model_name="gemini-4-helium")
        backup.invoke.return_value = AIMessage(content="answer")

        out = chat_node(_state(), primary, fallback=lambda: ("gemini-4-helium", backup))

        assert out["model_fallback"] == "gemini-4-helium"
        assert primary.invoke.call_count == 1

    def test_the_fallback_itself_is_still_retried(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        primary = MagicMock(model_name="gemini-4-carbon")
        primary.invoke.side_effect = RuntimeError(_PROD_504)
        backup = MagicMock(model_name="gemini-4-helium")
        backup.invoke.side_effect = [_sdk_504(), AIMessage(content="answer")]

        out = chat_node(_state(), primary, fallback=lambda: ("gemini-4-helium", backup))

        assert out["messages"][0].content == "answer"
        assert backup.invoke.call_count == 2

    def test_without_a_fallback_a_504_is_retried(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: MagicMock())
        monkeypatch.setattr("src.agent.retry.time.sleep", lambda _s: None)
        primary = MagicMock(model_name="gemini-4-carbon")
        primary.invoke.side_effect = [_sdk_504(), AIMessage(content="answer")]

        out = chat_node(_state(), primary, fallback=None)

        assert out["messages"][0].content == "answer"
        assert primary.invoke.call_count == 2

    def test_without_a_fallback_the_error_surfaces(self) -> None:
        primary = MagicMock(model_name="gemini-fast")
        primary.invoke.side_effect = RuntimeError(_PROD_503)

        with pytest.raises(RuntimeError):
            chat_node(_state(), primary, fallback=None)


def test_chat_model_sdk_retries_are_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    llm_cls = MagicMock()
    monkeypatch.setattr(chat_model, "ChatGoogleGenerativeAI", llm_cls)

    chat_model.create_chat_model("gemini-fast", with_tools=False)

    assert llm_cls.call_args.kwargs["max_retries"] == Config.AGENT_MODEL_SDK_MAX_RETRIES


def test_usage_names_the_fallback_model() -> None:
    reply = AIMessage(content="x", response_metadata={"model_fallback": "gemini-pro"})
    reply.usage_metadata = {"input_tokens": 5, "output_tokens": 2, "total_tokens": 7}

    assert batch_usage_info([reply], 10)["model_fallback"] == "gemini-pro"
    assert "model_fallback" not in batch_usage_info([AIMessage(content="y")], 10)


def test_stream_forwards_the_fallback_note() -> None:
    from src.agent.stream_events import StreamEventProcessor

    processor = StreamEventProcessor([])
    events = list(
        processor.process("custom", {"type": "model_fallback", "from": "a", "to": "gemini-pro"})
    )

    assert events == [{"type": "model_fallback", "to": "gemini-pro"}]


def _used(content: str, input_tokens: int, output_tokens: int) -> dict[str, Any]:
    total = input_tokens + output_tokens
    return {
        "content": content,
        "usage_metadata": {
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "total_tokens": total,
        },
    }


_BEFORE_FALLBACK = {
    "model": "gpt-6.3-astra",
    "input_tokens": 1000,
    "output_tokens": 100,
    "cached_input_tokens": 0,
    "cache_write_tokens": 0,
}


def test_a_streamed_turn_records_the_fallback() -> None:
    """Dec 21 2026: the chunks don't carry chat_node's response_metadata, so
    streamed fallbacks were saved and priced as the model that was down."""
    from src.agent.stream_events import StreamEventProcessor

    processor = StreamEventProcessor([])
    node = {"langgraph_node": "chat"}
    list(processor.process("messages", (AIMessageChunk(**_used("a", 1000, 100)), node)))
    list(
        processor.process(
            "custom",
            {
                "type": "model_fallback",
                "from": "gpt-6.3-astra",
                "to": "fast",
                "model": "gpt-6.1-terra",
            },
        )
    )
    list(processor.process("messages", (AIMessageChunk(**_used("b", 2000, 200)), node)))
    usage = list(processor.finish(0.0))[-1]["usage_info"]

    assert usage["model_fallback"] == "gpt-6.1-terra"
    assert usage["before_fallback"] == _BEFORE_FALLBACK
    assert usage["input_tokens"] == 3000


def test_the_node_tells_the_stream_which_model_answers(monkeypatch: pytest.MonkeyPatch) -> None:
    writer = MagicMock()
    monkeypatch.setattr(chat_node_module, "get_stream_writer", lambda: writer)
    primary = MagicMock()
    primary.invoke.side_effect = RuntimeError(_PROD_503)
    backup = MagicMock()
    backup.invoke.return_value = AIMessage(content="answer")

    chat_node(
        _state(),
        primary,
        fallback=lambda: ("gpt-6.1-terra", backup),
        model_name="gpt-6.3-astra",
    )

    event = writer.call_args.args[0]
    assert (event["from"], event["model"]) == ("gpt-6.3-astra", "gpt-6.1-terra")


def test_a_batch_turn_splits_its_tokens_at_the_fallback() -> None:
    mark = {"model_fallback": "gpt-6.1-terra", "fallback_from": "gpt-6.3-astra"}
    usage = batch_usage_info(
        [
            AIMessage(**_used("a", 1000, 100)),
            AIMessage(**_used("b", 2000, 200), response_metadata=mark),
        ],
        10,
    )

    assert usage["model_fallback"] == "gpt-6.1-terra"
    assert usage["before_fallback"] == _BEFORE_FALLBACK


def test_calls_before_the_fallback_keep_their_models_price(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.services import costs

    monkeypatch.setattr(costs, "db", MagicMock())
    usage = {
        "input_tokens": 3000,
        "output_tokens": 300,
        "before_fallback": _BEFORE_FALLBACK,
    }

    cost = costs.calculate_and_save_message_cost("m", "c", "u", "gpt-6.1-terra", usage, [], 5)

    assert cost == pytest.approx(
        costs.calculate_token_cost("gpt-6.3-astra", 1000, 100)
        + costs.calculate_token_cost("gpt-6.1-terra", 2000, 200)
    )


def test_cost_is_priced_at_the_model_that_answered(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.api.helpers import chat_save

    priced = MagicMock()
    monkeypatch.setattr(chat_save, "calculate_and_save_message_cost", priced)
    monkeypatch.setattr(
        chat_save, "_persist_assistant_message", MagicMock(return_value=MagicMock(id="m1"))
    )
    monkeypatch.setattr(chat_save, "resolve_title_update", MagicMock(return_value=None))
    monkeypatch.setattr(chat_save, "_collect_generated_files", MagicMock(return_value=([], [])))

    chat_save.save_message_to_db(
        "answer",
        [],
        [],
        {"model_fallback": "gemini-pro"},
        "c1",
        "u1",
        "gemini-fast",
        "q",
        "r1",
        True,
    )

    assert priced.call_args.args[3] == "gemini-pro"


def test_fallback_model_is_built_once_with_the_same_tools(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fast, balanced = "gemini-4-helium", "gemini-4-neon"
    built = MagicMock(return_value="backup-model")
    monkeypatch.setattr(chat_model, "create_chat_model", built)
    tools = [MagicMock(name="tool")]

    factory = chat_model.fallback_model_factory(fast, True, False, tools)
    assert factory is not None
    built.assert_not_called()  # built lazily, on the first fallback

    assert factory() == (balanced, "backup-model")
    assert factory() == (balanced, "backup-model")
    built.assert_called_once_with(balanced, with_tools=True, include_thoughts=False, tools=tools)


def test_unknown_model_gets_no_fallback_factory() -> None:
    assert chat_model.fallback_model_factory("some-other-model", True, False, []) is None
