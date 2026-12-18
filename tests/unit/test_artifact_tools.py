"""Artifact tools (src/agent/tools/artifacts.py)."""

import json
from collections.abc import Iterator
from typing import Any

import pytest

from src.agent.tools import artifacts as artifact_tools
from src.agent.tools.artifacts import (
    EditError,
    apply_edits,
    create_artifact,
    read_artifact,
    update_artifact,
)
from src.agent.tools.context import set_conversation_context
from src.config import Config


@pytest.fixture
def ctx(test_database: Any, test_conversation: Any) -> Iterator[Any]:
    set_conversation_context(test_conversation.id, test_conversation.user_id)
    yield test_conversation
    set_conversation_context(None, None)


def _call(tool: Any, **args: Any) -> dict[str, Any]:
    result: dict[str, Any] = json.loads(tool.invoke(args))
    return result


def test_create_returns_the_ref(ctx: Any) -> None:
    out = _call(create_artifact, title="Tips", html="<p>hi</p>")
    assert out["success"] is True
    assert out["artifact"]["version"] == 1 and out["artifact"]["title"] == "Tips"


def test_create_rejects_oversized_html(ctx: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(Config, "ARTIFACT_MAX_BYTES", 10)
    out = _call(create_artifact, title="T", html="<p>far too long</p>")
    assert out["success"] is False and "limit" in out["error"]


def test_create_rejects_past_the_per_conversation_cap(
    ctx: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(Config, "ARTIFACT_MAX_PER_CONVERSATION", 1)
    _call(create_artifact, title="A", html="a")
    assert _call(create_artifact, title="B", html="b")["success"] is False


def test_read_reports_a_checklist_with_its_saved_ticks(ctx: Any) -> None:
    html = (
        '<ul class="mp-checklist"><li><label><input type="checkbox"> Milk</label></li>'
        '<li><label><input type="checkbox"> Bread</label></li></ul>'
    )
    art = _call(create_artifact, title="Shopping", html=html)["artifact"]
    artifact_tools.db.set_artifact_state(art["id"], {"app": None, "checklist": {"Milk": True}})
    out = _call(read_artifact, artifact_id=art["id"])
    assert out["checklist"] == {"done": ["Milk"], "open": ["Bread"]}


def test_read_of_a_page_without_a_checklist_has_no_checklist(ctx: Any) -> None:
    art = _call(create_artifact, title="Tips", html="<p>hi</p>")["artifact"]
    assert "checklist" not in _call(read_artifact, artifact_id=art["id"])


def test_create_without_a_conversation_fails() -> None:
    set_conversation_context(None, None)
    assert _call(create_artifact, title="T", html="x")["success"] is False


def test_apply_edits_exactly_once() -> None:
    edited = apply_edits("<b>1</b><i>2</i>", [{"find": "1", "replace": "one"}])
    assert edited == "<b>one</b><i>2</i>"
    with pytest.raises(EditError, match="not found"):
        apply_edits("<b>1</b>", [{"find": "9", "replace": "x"}])
    with pytest.raises(EditError, match="2 times"):
        apply_edits("<b>1</b><b>1</b>", [{"find": "<b>1</b>", "replace": "x"}])


def test_update_with_edits_makes_version_two(ctx: Any) -> None:
    art = _call(create_artifact, title="T", html="<p>old</p>")["artifact"]
    out = _call(update_artifact, artifact_id=art["id"], edits=[{"find": "old", "replace": "new"}])
    assert out["artifact"]["version"] == 2
    assert _call(read_artifact, artifact_id=art["id"])["html"] == "<p>new</p>"


def test_update_with_html_replaces_the_document(ctx: Any) -> None:
    art = _call(create_artifact, title="T", html="<p>old</p>")["artifact"]
    out = _call(update_artifact, artifact_id=art["id"], html="<p>fresh</p>", title="T2")
    assert out["artifact"] == {"id": art["id"], "version": 2, "title": "T2"}
    assert _call(read_artifact, artifact_id=art["id"])["html"] == "<p>fresh</p>"


def test_failed_edit_shows_an_excerpt_and_writes_nothing(ctx: Any) -> None:
    art = _call(create_artifact, title="T", html="<p>alpha beta</p>")["artifact"]
    out = _call(update_artifact, artifact_id=art["id"], edits=[{"find": "gamma", "replace": "x"}])
    assert out["success"] is False and "alpha beta" in out["error"]
    assert _call(read_artifact, artifact_id=art["id"])["artifact"]["version"] == 1


def test_update_needs_edits_or_html(ctx: Any) -> None:
    art = _call(create_artifact, title="T", html="x")["artifact"]
    assert _call(update_artifact, artifact_id=art["id"])["success"] is False


def test_other_conversations_artifacts_are_invisible(
    ctx: Any, test_database: Any, test_user: Any
) -> None:
    other = test_database.create_conversation(user_id=test_user.id, title="other")
    foreign, _ = test_database.create_artifact(other.id, test_user.id, "F", "x")
    assert _call(read_artifact, artifact_id=foreign.id)["success"] is False
    out = _call(update_artifact, artifact_id=foreign.id, html="y")
    assert out["success"] is False


@pytest.mark.parametrize("tool", [create_artifact, update_artifact, read_artifact])
def test_every_param_has_a_concrete_type(tool: Any) -> None:
    # An Any-typed param breaks Gemini schema conversion for every chat
    for name, schema in tool.args.items():
        assert "type" in schema or "anyOf" in schema, f"{tool.name}.{name}: {schema}"


def test_converts_to_genai_declarations() -> None:
    try:
        from langchain_google_genai._function_utils import (
            convert_to_genai_function_declarations,
        )
    except Exception:  # noqa: BLE001 - private langchain helper: skip when it moved or broke
        return
    convert_to_genai_function_declarations([create_artifact, update_artifact, read_artifact])


_NAMES = {"create_artifact", "update_artifact", "read_artifact"}


def test_bound_in_every_chat_but_not_unattended_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    from src.agent.tools import get_tools_for_request

    monkeypatch.setattr(Config, "ARTIFACTS_ENABLED", True)

    def names(tools):
        return {t.name for t in tools}

    assert names(get_tools_for_request()) >= _NAMES
    assert names(get_tools_for_request(anonymous_mode=True)) >= _NAMES
    assert names(get_tools_for_request(standing=True)) >= _NAMES
    assert not _NAMES & _agent_run_names(sorted(_NAMES))
    monkeypatch.setattr(Config, "ARTIFACTS_ENABLED", False)
    assert not _NAMES & names(get_tools_for_request())


def test_parallel_edits_both_land(ctx: Any) -> None:
    import threading

    art = _call(create_artifact, title="T", html="<p>A</p><p>B</p>")["artifact"]
    conv_id, user_id = ctx.id, ctx.user_id

    def edit(find: str, replace: str) -> None:
        set_conversation_context(conv_id, user_id)
        _call(update_artifact, artifact_id=art["id"], edits=[{"find": find, "replace": replace}])

    threads = [
        threading.Thread(target=edit, args=("<p>A</p>", "<p>A2</p>")),
        threading.Thread(target=edit, args=("<p>B</p>", "<p>B2</p>")),
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    html = _call(read_artifact, artifact_id=art["id"])["html"]
    assert "<p>A2</p>" in html and "<p>B2</p>" in html


def test_description_names_checklists_and_explainers_and_the_prose_cases() -> None:
    """The Oct 2026 usage audit: checklists and explainers are the prime uses
    the agent missed, and the when-not cases keep short answers, text to copy
    and Todoist/Calendar items in prose (artifact_* evals measure the effect)."""
    text = create_artifact.description.lower()
    for use in ("checklist", "packing", "explainer", "dose", "comparison", "save themselves"):
        assert use in text, use
    for prose in ("short answer", "copy", "todoist", "calendar"):
        assert prose in text, prose
    assert "never for plain answers, lists, tables" not in text


def test_description_names_the_fits_the_nov_2026_audit_found_in_prose() -> None:
    """Nov 20 2026 re-measure on Hydrogen: 2 artifacts in 649 chat turns, both
    recipes asked for by name, while comparisons, things to buy, step-by-step
    guides and school material went out as long prose, often deep in a thread."""
    text = create_artifact.description.lower()
    for use in ("what to buy", "step-by-step", "study guide", "meal idea"):
        assert use in text, use
    for nudge in ("without being asked", "middle of a conversation"):
        assert nudge in text, nudge
    # Still prose: an opinion in conversation, and text handed to someone else
    for prose in ("opinion", "another agent"):
        assert prose in text, prose


def _agent_run_names(tool_permissions: list[str] | None) -> set[str]:
    from src.agent.tools import tools_for_grants

    grants = ["*"] if tool_permissions is None else tool_permissions
    return {t.name for t in tools_for_grants(grants, "u1")}


def test_create_and_update_carry_the_check(ctx: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    checked: list[str] = []

    def check(html: str) -> str:
        checked.append(html)
        return "Loaded in a browser: no script errors."

    monkeypatch.setattr(artifact_tools, "check_artifact", check)
    made = _call(create_artifact, title="T", html="<p>one</p>")
    changed = _call(
        update_artifact,
        artifact_id=made["artifact"]["id"],
        edits=[{"find": "one", "replace": "two"}],
    )

    assert made["check"] == changed["check"] == "Loaded in a browser: no script errors."
    assert checked == ["<p>one</p>", "<p>two</p>"]


def test_no_check_no_key(ctx: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(artifact_tools, "check_artifact", lambda html: None)
    assert "check" not in _call(create_artifact, title="T", html="<p>one</p>")
