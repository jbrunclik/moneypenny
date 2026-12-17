"""The freshness gate (src/agent/freshness.py).

Oct 2026: a September keynote and a Prague council reshuffle were answered
from training data - no tool at all on most follow-ups, and only after the user
pushed back did the agent look anything up. The prompt's "ALWAYS use web tools
for recent events" was measured to be ignored, so a small model decides before
the turn whether the answer needs fresh facts, and the lookup runs first.
"""

import json
import logging
from datetime import date
from typing import Any
from unittest.mock import MagicMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from src.agent import freshness, gemini_clients
from src.config import Config


def _verdict_model(verdict: Any, *, raises: Exception | None = None) -> MagicMock:
    raw = MagicMock(usage_metadata={"input_tokens": 300, "output_tokens": 20})
    structured = MagicMock()
    if raises:
        structured.invoke.side_effect = raises
    else:
        structured.invoke.return_value = {"raw": raw, "parsed": verdict}
    model = MagicMock()
    model.with_structured_output.return_value = structured
    return model


_TURN = [
    SystemMessage(content="system"),
    HumanMessage(content="Sleduju zářijovou keynote, jak funguje Siri AI?"),
    AIMessage(content='Siri AI běží na třívrstvém modelu…<!-- MSG_CONTEXT: {"x": 1} -->'),
    HumanMessage(content="Jaký externí modely maj?"),
]


@pytest.fixture(autouse=True)
def _enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "FRESHNESS_GATE_ENABLED", True)
    monkeypatch.setattr(freshness, "_today", lambda: date(2026, 10, 10))


class TestLatestExchange:
    def test_last_user_message_and_the_reply_before_it_without_metadata(self) -> None:
        user, previous = freshness.latest_exchange(_TURN)
        assert user == "Jaký externí modely maj?"
        assert previous.startswith("Siri AI běží")
        assert "MSG_CONTEXT" not in previous

    def test_multimodal_content_keeps_the_text(self) -> None:
        turn = [
            HumanMessage(
                content=[{"type": "text", "text": "Co je na fotce?"}, {"type": "image_url"}]
            )
        ]
        assert freshness.latest_exchange(turn) == ("Co je na fotce?", "")


class TestDecide:
    def test_a_lookup_comes_with_dated_queries_and_priced_usage(self) -> None:
        verdict = freshness.GateVerdict(
            lookup=True,
            queries=["Apple Siri AI external models září 2026", "a", "b", "c"],
            reason="keynote follow-up",
        )
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            decision = freshness.decide_freshness(_TURN)
        assert decision.lookup is True
        assert decision.queries[0] == "Apple Siri AI external models září 2026"
        assert len(decision.queries) <= Config.FRESHNESS_GATE_MAX_QUERIES
        assert decision.usage == {
            "model": "gemini-3.5-flash-lite",  # the light role on Gemini
            "input_tokens": 300,
            "output_tokens": 20,
            "cached_input_tokens": 0,
            "cache_write_tokens": 0,
        }

    def test_the_prompt_is_dated_and_carries_the_exchange(self) -> None:
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            freshness.decide_freshness(_TURN)
        prompt = model.with_structured_output.return_value.invoke.call_args.args[0]
        assert "TODAY: 2026-10-10" in prompt
        assert "Jaký externí modely maj?" in prompt and "Siri AI běží" in prompt

    def test_a_lasting_correction_of_the_reply_form_is_not_a_low_turn(self) -> None:
        """At low thinking the model narrated the instructions card instead of
        calling propose_instruction_change (instructions_style_rule: 5/10 at
        low, 10/10 at medium, Nov 23 2026)."""
        from src.agent.prompt_texts.freshness import FRESHNESS_GATE_PROMPT

        medium = FRESHNESS_GATE_PROMPT.split('thinking="medium"')[1].split('thinking="low"')[0]
        assert "from now on" in medium

    def test_the_prompt_says_when_the_message_has_attachments(self) -> None:
        # cz_image_reading: "kdy tam maji otevreno v sobotu? foto cedule v priloze"
        # looked opening hours up on the web; the gate never saw the photo
        turn = [
            HumanMessage(
                content=[
                    {"type": "text", "text": "kdy tam maji otevreno v sobotu?"},
                    {"type": "image", "base64": "x", "mime_type": "image/png"},
                ]
            )
        ]
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            freshness.decide_freshness(turn)
        prompt = model.with_structured_output.return_value.invoke.call_args.args[0]
        assert "ATTACHMENTS: 1 image or file" in prompt

    def test_the_prompt_says_when_there_are_no_attachments(self) -> None:
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            freshness.decide_freshness(_TURN)
        prompt = model.with_structured_output.return_value.invoke.call_args.args[0]
        assert "ATTACHMENTS: none" in prompt

    def test_fails_open_on_any_error(self) -> None:
        model = _verdict_model(None, raises=TimeoutError("slow"))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            assert freshness.decide_freshness(_TURN).lookup is False

    def test_a_lookup_without_queries_is_no_lookup(self) -> None:
        verdict = freshness.GateVerdict(lookup=True, queries=[" "])
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            assert freshness.decide_freshness(_TURN).lookup is False

    def test_disabled_makes_no_call(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(Config, "FRESHNESS_GATE_ENABLED", False)
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI") as model_class:
            assert freshness.decide_freshness(_TURN).lookup is False
        model_class.assert_not_called()


class TestThinking:
    """Oct 2026: low thinking halved plain turns (12.9 -> 5.6 s) but skipped
    skills and delegation on hard ones, so the gate - already one call before
    every turn - picks the turn's thinking level. Nov 2026, Gemini 4 Hydrogen:
    low / medium / high, where medium is the model's own default."""

    def _decide(self, verdict: freshness.GateVerdict) -> freshness.FreshnessDecision:
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            return freshness.decide_freshness(_TURN)

    @pytest.mark.parametrize("level", ["low", "medium", "high"])
    def test_the_gate_picks_the_level(self, level: str) -> None:
        assert self._decide(freshness.GateVerdict(lookup=False, thinking=level)).thinking == level

    def test_an_error_leaves_the_model_default(self) -> None:
        model = _verdict_model(None, raises=TimeoutError("slow"))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            assert freshness.decide_freshness(_TURN).thinking is None

    def test_an_unparsed_answer_leaves_the_model_default(self) -> None:
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(None)
        ):
            assert freshness.decide_freshness(_TURN).thinking is None

    def test_a_timeout_leaves_the_model_default(self, monkeypatch: pytest.MonkeyPatch) -> None:
        import time

        monkeypatch.setattr(Config, "FRESHNESS_GATE_TIMEOUT_SECONDS", 0.1)

        def slow(*_args: Any) -> Any:
            time.sleep(1)  # a gate call slower than its cap; nothing to poll
            return freshness.GateVerdict(lookup=False, thinking="low"), None

        with patch.object(freshness, "_ask_gate", side_effect=slow):
            assert freshness.decide_freshness(_TURN).thinking is None

    def test_a_disabled_gate_leaves_the_model_default(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(Config, "FRESHNESS_GATE_ENABLED", False)
        assert freshness.decide_freshness(_TURN).thinking is None


class TestPrefetch:
    def test_runs_research_and_returns_the_call_and_its_result(self) -> None:
        decision = freshness.FreshnessDecision(lookup=True, queries=["q1 září 2026"], reason="r")
        body = json.dumps({"sources": [{"url": "https://a.example"}], "_full_result": {"x": 1}})
        with patch.object(freshness, "_run_research", return_value=body) as research:
            call, result = freshness.prefetch_messages(decision, "Jaký externí modely maj?")

        research.assert_called_once_with(
            {"question": "Jaký externí modely maj?", "queries": ["q1 září 2026"]}
        )
        assert isinstance(call, AIMessage) and call.tool_calls[0]["name"] == "research"
        assert isinstance(result, ToolMessage) and result.name == "research"
        assert result.tool_call_id == call.tool_calls[0]["id"]
        assert "_full_result" not in str(result.content)


class TestDeadlines:
    def test_the_api_deadline_respects_gemini_minimum(self) -> None:
        from src.constants import GEMINI_MIN_REQUEST_DEADLINE_SECONDS

        with patch.object(
            gemini_clients,
            "ChatGoogleGenerativeAI",
            return_value=_verdict_model(freshness.GateVerdict(lookup=False)),
        ) as model_class:
            freshness.decide_freshness(_TURN)
        assert model_class.call_args.kwargs["timeout"] >= GEMINI_MIN_REQUEST_DEADLINE_SECONDS

    def test_a_slow_gate_is_cut_off_at_its_own_cap(self, monkeypatch: pytest.MonkeyPatch) -> None:
        import time

        monkeypatch.setattr(Config, "FRESHNESS_GATE_TIMEOUT_SECONDS", 0.2)

        def slow(*_args: Any) -> Any:
            time.sleep(2)  # a gate call slower than its cap; nothing to poll
            return freshness.GateVerdict(lookup=True, queries=["q"]), None

        started = time.monotonic()
        with patch.object(freshness, "_ask_gate", side_effect=slow):
            decision = freshness.decide_freshness(_TURN)
        assert decision.lookup is False
        assert decision.failed is True  # the model is told the check did not run
        assert time.monotonic() - started < 1.0

    def test_a_gate_error_is_a_failed_check(self) -> None:
        with patch.object(freshness, "_ask_gate", side_effect=RuntimeError("boom")):
            decision = freshness.decide_freshness(_TURN)
        assert (decision.lookup, decision.failed) == (False, True)

    def test_a_gate_that_answers_no_lookup_did_not_fail(self) -> None:
        with patch.object(
            freshness, "_ask_gate", return_value=(freshness.GateVerdict(lookup=False), None)
        ):
            decision = freshness.decide_freshness(_TURN)
        assert (decision.lookup, decision.failed) == (False, False)

    @pytest.mark.parametrize(("has_gemini", "asked"), [(True, "gemini"), (False, None)])
    def test_gemini_decides_for_both_providers(self, has_gemini: bool, asked: str | None) -> None:
        """Dec 10-17 2026: OpenAI's light model took ~4 s and missed the cap on 56
        of 236 turns; Gemini's took 0.7 s and missed none of 181."""
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        with (
            patch("src.services.model_provider.active_provider", return_value="openai"),
            patch.object(Config, "provider_credentials_ok", return_value=has_gemini),
            patch.object(freshness, "side_chat_model", return_value=("m", model)) as side,
        ):
            freshness.decide_freshness(_TURN)
        assert side.call_args.kwargs["provider"] == asked

    def test_openai_waits_its_own_longer_cap(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """Dec 9 2026: Luna at medium effort answered in 2.5 s p50 and missed the
        3 s cap on 3 of 7 prod turns (Gemini: 2 of 462)."""
        import time

        monkeypatch.setattr(Config, "FRESHNESS_GATE_TIMEOUT_SECONDS", 0.2)
        monkeypatch.setattr(Config, "FRESHNESS_GATE_OPENAI_TIMEOUT_SECONDS", 3.0)

        def slower_than_gemini_cap(*_args: Any) -> Any:
            time.sleep(0.5)  # slower than the Gemini cap, inside the OpenAI one; nothing to poll
            return freshness.GateVerdict(lookup=True, queries=["q"]), None

        with (
            patch("src.services.model_provider.active_provider", return_value="openai"),
            patch.object(Config, "provider_credentials_ok", return_value=False),  # no Gemini key
            patch.object(freshness, "_ask_gate", side_effect=slower_than_gemini_cap),
        ):
            decision = freshness.decide_freshness(_TURN)
        assert decision.lookup is True


class TestFailedLookup:
    def test_a_failed_lookup_says_to_admit_it_not_to_answer_from_memory(self) -> None:
        decision = freshness.FreshnessDecision(lookup=True, queries=["q 2026"], reason="r")
        body = json.dumps(
            {"error": "All searches failed. Answer from what you know.", "retriable": True}
        )
        with patch.object(freshness, "_run_research", return_value=body):
            _call, result = freshness.prefetch_messages(decision, "Kdo je teď náměstek?")
        content = json.loads(str(result.content))
        assert "could not look up" in content["_freshness"]
        assert "from what you know" not in str(result.content)


class TestDisputes:
    """Pushback: a lookup alone did not stop the agent agreeing with a user who
    was wrong (fresh_pushback_holds 1/3). The disputed turn's research result
    says how to decide."""

    def test_the_gate_reports_a_dispute(self) -> None:
        verdict = freshness.GateVerdict(lookup=True, queries=["q 2026"], disputed=True)
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            assert freshness.decide_freshness(_TURN).disputed is True

    def test_a_disputed_lookup_carries_the_decide_from_sources_note(self) -> None:
        decision = freshness.FreshnessDecision(lookup=True, queries=["q 2026"], disputed=True)
        body = json.dumps({"sources": [{"url": "https://a.example", "content": "x"}]})
        with patch.object(freshness, "_run_research", return_value=body):
            _call, result = freshness.prefetch_messages(decision, "To není pravda")
        note = json.loads(str(result.content))["_dispute"]
        assert "do not apologise" in note and "correct" in note

    def test_a_dispute_is_looked_up_even_when_the_gate_said_no_lookup(self) -> None:
        # Nov 2026 audit: 102 of 125 disputed turns ran no lookup, so the note
        # never reached the model ("To je nesmysl, pumpu za 2000 bez výměny baterky")
        verdict = freshness.GateVerdict(lookup=False, queries=["pumpa baterie 2026"], disputed=True)
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            decision = freshness.decide_freshness(_TURN)
        assert decision.lookup is True and decision.disputed is True

    def test_a_dispute_without_queries_carries_no_dispute(self) -> None:
        verdict = freshness.GateVerdict(lookup=False, disputed=True)
        with patch.object(
            gemini_clients, "ChatGoogleGenerativeAI", return_value=_verdict_model(verdict)
        ):
            decision = freshness.decide_freshness(_TURN)
        assert decision.lookup is False and decision.disputed is False

    def test_no_note_without_a_dispute(self) -> None:
        decision = freshness.FreshnessDecision(lookup=True, queries=["q 2026"])
        body = json.dumps({"sources": []})
        with patch.object(freshness, "_run_research", return_value=body):
            _call, result = freshness.prefetch_messages(decision, "q")
        assert "_dispute" not in str(result.content)


class TestStartedEarly:
    """The route starts the gate as soon as the turn is accepted, so it runs
    while history, compaction and the prompt are built (Nov 16 2026: the gate
    took a median 943 ms in series before every turn)."""

    def test_a_started_gate_is_waited_on_not_asked_again(self) -> None:
        verdict = freshness.GateVerdict(lookup=False, thinking="low")
        with patch.object(freshness, "_ask_gate", return_value=(verdict, None)) as ask:
            pending = freshness.start_gate("Jaký externí modely maj?", "Siri AI…", 0)
            decision = freshness.decide_freshness(_TURN, pending=pending)
        ask.assert_called_once()
        assert ask.call_args.args[:3] == ("Jaký externí modely maj?", "Siri AI…", 0)
        assert decision.thinking == "low"

    def test_the_cap_counts_from_the_start(self, monkeypatch: pytest.MonkeyPatch) -> None:
        import time

        monkeypatch.setattr(Config, "FRESHNESS_GATE_TIMEOUT_SECONDS", 0.3)

        def slow(*_args: Any) -> Any:
            time.sleep(2)  # a gate call slower than its cap; nothing to poll
            return freshness.GateVerdict(lookup=True, queries=["q"]), None

        with patch.object(freshness, "_ask_gate", side_effect=slow):
            pending = freshness.start_gate("q", "", 0)
            time.sleep(0.25)  # the turn's preparation
            waited = time.monotonic()
            decision = freshness.decide_freshness(_TURN, pending=pending)
        assert decision.lookup is False
        assert time.monotonic() - waited < 0.2

    def test_the_call_time_is_kept_apart_from_the_wait(self) -> None:
        import time

        def answer(*_args: Any) -> Any:
            time.sleep(0.05)  # the call's own duration, to be measured
            return freshness.GateVerdict(lookup=False), None

        with patch.object(freshness, "_ask_gate", side_effect=answer):
            pending = freshness.start_gate("q", "", 0)
            time.sleep(0.1)  # the gate is done before the turn asks
            decision = freshness.decide_freshness(_TURN, pending=pending)
        assert decision.call_ms is not None and decision.call_ms >= 40

    def test_disabled_starts_nothing(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(Config, "FRESHNESS_GATE_ENABLED", False)
        with patch.object(freshness, "_ask_gate") as ask:
            assert freshness.start_gate("q", "", 0) is None
        ask.assert_not_called()

    def test_an_empty_message_starts_nothing(self) -> None:
        with patch.object(freshness, "_ask_gate") as ask:
            assert freshness.start_gate("  ", "", 0) is None
        ask.assert_not_called()


class TestCallTimingLine:
    """Dec 9 2026: on OpenAI the gate timed out on ~half the turns at 5 s, while
    the same call measured alone took ~2 s (laptop and the production host). The
    line splits a call's time so the slow part can be found, late calls included."""

    @staticmethod
    def _line(caplog: pytest.LogCaptureFixture) -> logging.LogRecord:
        [line] = [r for r in caplog.records if r.getMessage() == "Freshness gate call finished"]
        return line

    def test_a_call_logs_where_its_time_went(self, caplog: pytest.LogCaptureFixture) -> None:
        caplog.set_level(logging.INFO)
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            freshness.decide_freshness(_TURN)
        line = self._line(caplog)
        assert line.provider == "gemini"  # type: ignore[attr-defined]
        for field in ("queue_ms", "setup_ms", "http_ms"):
            assert isinstance(getattr(line, field), int)
        assert line.late is False  # type: ignore[attr-defined]
        assert line.spilled_over is None  # type: ignore[attr-defined]  # Gemini sends no such header

    def test_a_call_that_ends_after_the_turn_gave_up_is_logged_late(
        self, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
    ) -> None:
        import time

        caplog.set_level(logging.INFO)
        monkeypatch.setattr(Config, "FRESHNESS_GATE_TIMEOUT_SECONDS", 0.1)
        model = _verdict_model(freshness.GateVerdict(lookup=False))
        answer = model.with_structured_output.return_value.invoke.return_value

        def slow(_prompt: str) -> Any:
            time.sleep(0.4)  # slower than the cap; nothing to poll
            return answer

        model.with_structured_output.return_value.invoke.side_effect = slow
        with patch.object(gemini_clients, "ChatGoogleGenerativeAI", return_value=model):
            pending = freshness.start_gate("Jaký externí modely maj?", "", 0)
            assert pending is not None
            assert freshness.decide_freshness(_TURN, pending).failed is True
            pending.future.result(timeout=5)  # the dropped call still finishes
        line = self._line(caplog)
        assert line.late is True  # type: ignore[attr-defined]
        assert line.http_ms >= 400  # type: ignore[attr-defined]

    @pytest.mark.parametrize(
        ("headers", "expected"),
        [
            ({"x-ms-is-spilled-over": "true"}, True),
            ({"x-ms-is-spilled-over": "false"}, False),
            ({}, None),
        ],
    )
    def test_foundry_spillover_is_read_from_the_headers(
        self, headers: dict[str, str], expected: bool | None
    ) -> None:
        raw = AIMessage(content="", response_metadata={"headers": headers})
        assert freshness._spilled_over(raw) is expected
