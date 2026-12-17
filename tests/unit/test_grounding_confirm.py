"""The stronger model's second look at contradicted claims."""

from unittest.mock import MagicMock

import pytest

from src.agent import grounding_confirm
from src.agent.grounding_confirm import ConfirmedClaim, ConfirmedClaims, confirm_contradictions
from src.agent.source_pages import SourcePage
from src.db.models.dataclasses import ClaimAnnotation

_ANSWER = "Kindle stojí 3 299 Kč, pouzdro 499 Kč a doprava je zdarma."
_PAGES = [SourcePage("Alza", "https://alza.cz/k", "Kindle - price 4199 CZK. Pouzdro 499 Kč.")]


def _claim(quote: str, verdict: str = "contradicted", prefix: str = "") -> ClaimAnnotation:
    ann: ClaimAnnotation = {
        "type": "claim",
        "verdict": verdict,  # type: ignore[typeddict-item]
        "quote": quote,
        "prefix": prefix,
        "source": 1,
        "source_quote": f"page text for {quote}",
        "reason": "first reason",
    }
    return ann


@pytest.fixture
def ask(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    fake = MagicMock(return_value=ConfirmedClaims(results=[]))
    monkeypatch.setattr(grounding_confirm, "_ask", fake)
    return fake


def test_no_contradicted_claim_costs_no_call(ask: MagicMock) -> None:
    anns = [_claim("499 Kč", "supported"), _claim("zdarma", "not_found")]
    assert confirm_contradictions(anns, _ANSWER, _PAGES) == anns
    ask.assert_not_called()


def test_keeps_the_confirmed_claim_with_the_new_reason_and_drops_the_other(
    ask: MagicMock,
) -> None:
    ask.return_value = ConfirmedClaims(
        results=[
            ConfirmedClaim(item=1, same_thing=True, conflict=True, reason="Stránka: 4 199 Kč."),
            ConfirmedClaim(item=2, same_thing=True, conflict=False),
        ]
    )
    anns = [
        _claim("3 299 Kč", prefix="Kindle stojí "),
        _claim("zdarma", "not_found"),
        _claim("499 Kč"),
    ]
    kept = confirm_contradictions(anns, _ANSWER, _PAGES)
    assert [(a["quote"], a["verdict"], a["reason"]) for a in kept] == [
        ("3 299 Kč", "contradicted", "Stránka: 4 199 Kč."),
        ("zdarma", "not_found", "first reason"),
    ]
    prompt = ask.call_args.args[0]
    assert "CLAIM: 3 299 Kč\nPAGE: Alza (https://alza.cz/k)" in prompt
    assert "Kindle stojí 3 299 Kč, pouzdro" in prompt


def test_a_conflict_about_another_thing_is_dropped(ask: MagicMock) -> None:
    ask.return_value = ConfirmedClaims(
        results=[ConfirmedClaim(item=1, same_thing=False, conflict=True, reason="x")]
    )
    assert confirm_contradictions([_claim("3 299 Kč")], _ANSWER, _PAGES) == []


@pytest.mark.parametrize("failure", [TimeoutError("late"), None])
def test_no_answer_means_not_confirmed(ask: MagicMock, failure: Exception | None) -> None:
    ask.side_effect = [failure]
    assert confirm_contradictions([_claim("3 299 Kč")], _ANSWER, _PAGES) == []


def test_the_check_asks_for_the_second_look(
    ask: MagicMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.agent import grounding_check
    from src.agent.grounding_annotations import ClaimVerdict, GroundingVerdict

    claim = ClaimVerdict(
        quote="3 299 Kč", verdict="contradicted", source=1, source_quote="price 4199 CZK"
    )
    monkeypatch.setattr(
        grounding_check,
        "_run_verifier",
        MagicMock(return_value=(GroundingVerdict(unsupported=[claim]), None)),
    )
    outcome = grounding_check.check_grounding_pages(
        _ANSWER, _PAGES, "", known="", max_source_chars=1000, max_claims=5
    )
    ask.assert_called_once()
    assert not [a for a in outcome.annotations if a["verdict"] == "contradicted"]
