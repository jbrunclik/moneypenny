"""A write cannot silently drop list entries the model never saw.

Dec 9 2026 review: a program value over PROGRAM_KV_INJECTION_MAX_CHARS reaches
the prompt cut off, and merge replaces a list whole - a merge built from the
cut copy dropped every entry past the cut (one prod key, 12.7k chars, was over).
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

import pytest

from src.agent.tools.agent_kv import kv_store
from src.config import Config

if TYPE_CHECKING:
    from src.db.models import Database, User

_NS = "sports"
_KEY = "p1:progress"


@pytest.fixture
def turn(
    test_database: Database, test_user: User, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Database]:
    monkeypatch.setattr(Config, "PROGRAM_KV_INJECTION_MAX_CHARS", 200)
    with (
        patch(
            "src.agent.tools.agent_kv.get_conversation_context", return_value=("c1", test_user.id)
        ),
        patch("src.agent.run_context.get_job_context", return_value=None),
        patch("src.agent.tools.agent_kv.get_standing_namespace", return_value=_NS),
        patch("src.agent.tools.agent_kv.db", test_database),
    ):
        yield test_database


def _sessions(n: int) -> list[dict[str, Any]]:
    return [{"date": f"2026-11-{i + 1:02d}", "note": "squat 5x5"} for i in range(n)]


def _store(db: Database, user: User, value: dict[str, Any]) -> None:
    db.kv_set(user.id, _NS, _KEY, json.dumps(value))


def _stored(db: Database, user: User) -> dict[str, Any]:
    return dict(json.loads(db.kv_get(user.id, _NS, _KEY) or "{}"))


def _call(**kwargs: Any) -> str:
    return str(kv_store.invoke(kwargs))


def test_a_merge_that_shortens_a_long_values_list_is_refused(
    turn: Database, test_user: User
) -> None:
    _store(turn, test_user, {"sessions": _sessions(20), "goal": "100 kg"})
    result = _call(action="merge", key=_KEY, value=json.dumps({"sessions": _sessions(3)}))
    assert "error" in result
    assert "sessions" in result and "20" in result and "get" in result
    assert len(_stored(turn, test_user)["sessions"]) == 20


def test_a_set_that_shortens_a_long_values_list_is_refused(turn: Database, test_user: User) -> None:
    _store(turn, test_user, {"sessions": _sessions(20)})
    result = _call(action="set", key=_KEY, value=json.dumps({"sessions": _sessions(3)}))
    assert "error" in result
    assert len(_stored(turn, test_user)["sessions"]) == 20


def test_a_meant_removal_goes_through_with_allow_shrink(turn: Database, test_user: User) -> None:
    _store(turn, test_user, {"sessions": _sessions(20)})
    result = _call(
        action="merge", key=_KEY, value=json.dumps({"sessions": _sessions(19)}), allow_shrink=True
    )
    assert "error" not in result
    assert len(_stored(turn, test_user)["sessions"]) == 19


def test_growing_a_long_values_list_is_fine(turn: Database, test_user: User) -> None:
    _store(turn, test_user, {"sessions": _sessions(20)})
    result = _call(action="merge", key=_KEY, value=json.dumps({"sessions": _sessions(21)}))
    assert "error" not in result


def test_a_short_value_is_shown_whole_so_any_write_goes(turn: Database, test_user: User) -> None:
    _store(turn, test_user, {"sessions": _sessions(2)})
    result = _call(action="merge", key=_KEY, value=json.dumps({"sessions": _sessions(1)}))
    assert "error" not in result
