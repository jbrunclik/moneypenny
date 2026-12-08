"""Chats and jobs store a slot (fast/balanced/advanced), never a model id:
migration 0108, the API, and the model a slot builds (docs/features/model-providers.md)."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from yoyo import get_backend, read_migrations

from src.config import Config
from src.db.models import Database
from src.db.models import base as db_base
from src.db.models.dataclasses import ScheduledItem

if TYPE_CHECKING:
    from pathlib import Path

    from flask.testing import FlaskClient

    from src.db.models import User

_ID = "0108_model_slots"
_NOW = datetime(2026, 12, 8, 9, 0, tzinfo=UTC)
_BEFORE = {
    "gemini-4-hydrogen": "fast",
    "gemini-3.8-flash": "fast",
    "gemini-4-neon": "balanced",
    "gemini-4-carbon": "advanced",
    "gemini-0-retired": "fast",
}
_ROLLED_BACK = {
    "fast": "gemini-4-hydrogen",
    "balanced": "gemini-4-neon",
    "advanced": "gemini-4-carbon",
}


def _migrate(path: Path, *, up: bool) -> None:
    backend = get_backend(f"sqlite:///{path}")
    migrations = read_migrations(str(db_base.MIGRATIONS_DIR))
    with backend.lock():
        if up:
            backend.apply_migrations(backend.to_apply(migrations).filter(lambda m: m.id == _ID))
        else:
            backend.rollback_migrations(
                backend.to_rollback(migrations).filter(lambda m: m.id == _ID)
            )


def _item(user_id: str, conv_id: str) -> ScheduledItem:
    return ScheduledItem(
        id=str(uuid.uuid4()),
        user_id=user_id,
        conversation_id=conv_id,
        kind="watcher",
        text="the school's job board",
        end_condition="a job is posted",
        schedule=None,
        interval_hours=24,
        next_run_at=_NOW,
        expires_at=None,
        status="running",
        last_result=None,
        quiet_runs=0,
        failures=0,
        created_at=_NOW,
    )


def _seed_legacy_rows(db: Database, path: Path) -> dict[str, str]:
    """One chat and one job per legacy model id; returns conv id -> stored id."""
    user = db.get_or_create_user(email="m@example.com", name="M", picture="")
    rows: list[tuple[str, str, str]] = []
    for legacy in _BEFORE:
        conv = db.create_conversation(user.id)
        rows.append((legacy, conv.id, db.add_item(_item(user.id, conv.id)).id))
    conn = sqlite3.connect(path)
    try:
        for legacy, conv_id, item_id in rows:
            conn.execute("UPDATE conversations SET model = ? WHERE id = ?", (legacy, conv_id))
            conn.execute("UPDATE scheduled_items SET model = ? WHERE id = ?", (legacy, item_id))
        conn.commit()
    finally:
        conn.close()
    return {conv_id: legacy for legacy, conv_id, _ in rows}


def _models(path: Path, table: str, key: str) -> dict[str, str]:
    conn = sqlite3.connect(path)
    try:
        return dict(conn.execute(f"SELECT {key}, model FROM {table}").fetchall())
    finally:
        conn.close()


def test_0108_maps_model_ids_to_slots_and_back(test_db_path: Path) -> None:
    db = Database(db_path=test_db_path)
    stored = _seed_legacy_rows(db, test_db_path)
    db.close()
    # Back to before 0108 (model ids pass through its rollback untouched), then up
    _migrate(test_db_path, up=False)
    _migrate(test_db_path, up=True)
    convs = _models(test_db_path, "conversations", "id")
    items = _models(test_db_path, "scheduled_items", "conversation_id")
    for conv_id, legacy in stored.items():
        assert convs[conv_id] == _BEFORE[legacy], legacy
        assert items[conv_id] == _BEFORE[legacy], legacy

    _migrate(test_db_path, up=False)
    convs = _models(test_db_path, "conversations", "id")
    for conv_id, legacy in stored.items():
        assert convs[conv_id] == _ROLLED_BACK[_BEFORE[legacy]], legacy


def test_a_legacy_model_id_from_a_stale_client_is_stored_as_its_slot(
    client: FlaskClient, auth_headers: dict[str, str]
) -> None:
    resp = client.post(
        "/api/conversations", headers=auth_headers, json={"model": "gemini-4-hydrogen"}
    )

    assert resp.status_code == 201
    assert resp.get_json()["model"] == "fast"


def test_a_new_chat_defaults_to_fast(client: FlaskClient, auth_headers: dict[str, str]) -> None:
    resp = client.post("/api/conversations", headers=auth_headers, json={})

    assert resp.get_json()["model"] == "fast"


def test_unknown_values_are_refused(client: FlaskClient, auth_headers: dict[str, str]) -> None:
    resp = client.post("/api/conversations", headers=auth_headers, json={"model": "turbo"})

    assert resp.status_code == 400


def test_the_family_may_not_pick_an_admin_only_slot(
    client: FlaskClient, auth_headers: dict[str, str]
) -> None:
    with patch.object(Config, "ADMIN_EMAILS", ["someone-else@example.com"]):
        resp = client.post("/api/conversations", headers=auth_headers, json={"model": "advanced"})
        legacy = client.post(
            "/api/conversations", headers=auth_headers, json={"model": "gemini-4-carbon"}
        )

    assert resp.status_code == 400
    assert legacy.status_code == 400


def test_an_admin_may_pick_advanced(
    client: FlaskClient, auth_headers: dict[str, str], test_user: User
) -> None:
    with patch.object(Config, "ADMIN_EMAILS", [test_user.email]):
        resp = client.post("/api/conversations", headers=auth_headers, json={"model": "advanced"})

    assert resp.status_code == 201
    assert resp.get_json()["model"] == "advanced"


def test_the_models_list_names_no_model(
    client: FlaskClient, auth_headers: dict[str, str], test_user: User
) -> None:
    with patch.object(Config, "ADMIN_EMAILS", [test_user.email]):
        data = client.get("/api/models", headers=auth_headers).get_json()

    assert [m["id"] for m in data["models"]] == ["fast", "balanced", "advanced"]
    assert data["models"][0] == {
        "id": "fast",
        "short_name": "Fast",
        "description": "Quick everyday answers",
    }
    assert data["default"] == "fast"
    text = json.dumps(data).lower()
    assert "gemini" not in text
    assert "gpt" not in text


def test_a_fast_slot_builds_the_active_providers_model() -> None:
    """A job stored as fast runs on whatever provider is active at run time."""
    from src.agent import agent as agent_mod

    built: list[Any] = []

    def fake_graph(model_name: str, **_kwargs: Any) -> object:
        built.append(model_name)
        return object()

    with (
        patch("src.services.model_provider.active_provider", return_value="openai"),
        patch.object(agent_mod, "get_compiled_graph", side_effect=fake_graph),
    ):
        chat_agent = agent_mod.ChatAgent(slot="fast", is_autonomous=True)

    assert chat_agent.model_name == "gpt-6.1-terra"
    assert set(built) == {"gpt-6.1-terra"}
