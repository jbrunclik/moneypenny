"""Row -> dataclass converter shared by the message mixins."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from src.db.models.dataclasses import Message
from src.db.models.timestamps import from_db
from src.enums import MessageRole


def row_to_message(row: sqlite3.Row) -> Message:
    """Convert a ``messages`` row to a Message object."""
    return Message(
        id=row["id"],
        conversation_id=row["conversation_id"],
        role=MessageRole(row["role"]),
        content=row["content"],
        created_at=from_db(row["created_at"]),
        files=json.loads(row["files"]) if row["files"] else [],
        sources=json.loads(row["sources"]) if row["sources"] else None,
        tool_outputs=json.loads(row["tool_outputs"]) if row["tool_outputs"] else None,
        generated_images=json.loads(row["generated_images"]) if row["generated_images"] else None,
        language=row["language"],
        stop_reason=row["stop_reason"],
        annotations=_json_column(row, "annotations"),
        grounding=_json_column(row, "grounding"),
        research=_json_column(row, "research"),
        action=_json_column(row, "action"),
        artifacts=_json_column(row, "artifacts"),
        topic_notes=_json_column(row, "topic_notes"),
        delivery=_json_column(row, "delivery"),
        memory_note=row["memory_note"],
        model_fallback=row["model_fallback"],
    )


def _json_column(row: sqlite3.Row, name: str) -> Any:
    """Parsed JSON of a nullable JSON column."""
    return json.loads(row[name]) if row[name] else None
