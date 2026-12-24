"""Row -> dataclass converters and helpers shared by the conversation mixins."""

from __future__ import annotations

import re
import sqlite3

from src.db.models.dataclasses import Conversation
from src.db.models.helpers import build_cursor, parse_cursor
from src.db.models.timestamps import from_db, from_db_or_none, normalize_cursor

# A chat search may find (alias c): not the planner or a program chat (Dec 21
# 2026 - the word index's triggers skip them too). Agent chats stay findable
# by meaning: the search tool finds a scheduled agent's runs, labelled.
SEARCHABLE_CHAT_SQL = """(c.is_planning = 0 OR c.is_planning IS NULL)
  AND (c.is_sports = 0 OR c.is_sports IS NULL)
  AND (c.is_language = 0 OR c.is_language IS NULL)"""

# A chat of the sidebar's lists (alias c): searchable, and not an agent chat
# (agents have their own page). Pinned and archived hold only these.
LISTED_CHAT_SQL = f"""{SEARCHABLE_CHAT_SQL}
  AND (c.is_agent = 0 OR c.is_agent IS NULL)"""

# A row row_to_conversation_summary reads. The count is a subquery, not a JOIN
# with GROUP BY: that counted every chat's messages before LIMIT took a page
CHAT_SUMMARY_SELECT = """SELECT c.*,
       (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
       (SELECT m2.content FROM messages m2
        WHERE m2.conversation_id = c.id
        ORDER BY m2.created_at DESC, m2.id DESC LIMIT 1) AS last_message
  FROM conversations c"""

# The order page_rows' cursor continues (alias c)
NEWEST_FIRST_SQL = "ORDER BY c.updated_at DESC, c.id DESC"

_PREVIEW_MAX_CHARS = 120

_MD_PATTERNS = (
    # A quiz renders as a card; its body is JSON, not words
    (re.compile(r"```quiz[ \t]*\n.*?(?:\n```|\Z)", re.DOTALL), " "),
    (re.compile(r"```[a-zA-Z0-9_-]*"), " "),  # code fence openers (incl. language)
    (re.compile(r"!?\[([^\]]*)\]\([^)]*\)"), r"\1"),  # links/images -> their text
    (re.compile(r"(\*\*|__|\*|_|`|~~)"), ""),  # emphasis / code markers
    (re.compile(r"^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+", re.MULTILINE), " "),  # block prefixes
)


def build_message_preview(content: str | None) -> str | None:
    """One-line sidebar snippet: markdown stripped to plain text, whitespace
    collapsed, truncated with an ellipsis. Rendering markdown in a one-line
    preview is pointless - raw markers ("**Vezmi...") just read as noise."""
    if not content:
        return None
    text = content
    for pattern, replacement in _MD_PATTERNS:
        text = pattern.sub(replacement, text)
    collapsed = " ".join(text.split())
    if not collapsed:
        return None
    if len(collapsed) <= _PREVIEW_MAX_CHARS:
        return collapsed
    return collapsed[:_PREVIEW_MAX_CHARS] + "\u2026"


def row_to_conversation(row: sqlite3.Row) -> Conversation:
    """Convert a ``conversations`` row (every column, ``c.*``) to a Conversation."""
    return Conversation(
        id=row["id"],
        user_id=row["user_id"],
        title=row["title"],
        model=row["model"],
        created_at=from_db(row["created_at"]),
        updated_at=from_db(row["updated_at"]),
        is_planning=bool(row["is_planning"]),
        last_reset=from_db_or_none(row["last_reset"]),
        is_agent=bool(row["is_agent"]),
        job_id=row["job_id"],
        archived=bool(row["archived"]),
        pinned=bool(row["pinned"]),
        is_sports=bool(row["is_sports"]),
        sports_program=row["sports_program"],
        is_language=bool(row["is_language"]),
        language_program=row["language_program"],
        is_whats_new=bool(row["is_whats_new"]),
        anonymous_mode=bool(row["anonymous_mode"]),
        standing_name=row["standing_name"],
        standing_instructions=row["standing_instructions"],
        standing_type=row["standing_type"],
        deleted_at=from_db_or_none(row["deleted_at"]),
        read_message_count=int(row["read_message_count"] or 0),
        project_id=row["project_id"],
    )


def row_to_conversation_summary(row: sqlite3.Row) -> tuple[Conversation, int, str | None]:
    """(Conversation, message_count, last-message preview) for sidebar listings."""
    return (
        row_to_conversation(row),
        int(row["message_count"]),
        build_message_preview(row["last_message"]),
    )


def after_cursor(cursor: str | None) -> tuple[str, tuple[str, ...]]:
    """The condition (alias c) and parameters that continue a list after `cursor`;
    empty for the first page."""
    if not cursor:
        return "", ()
    timestamp, conv_id = parse_cursor(cursor)
    timestamp = normalize_cursor(timestamp)
    return (
        "AND (c.updated_at < ? OR (c.updated_at = ? AND c.id < ?))",
        (timestamp, timestamp, conv_id),
    )


def page_rows(rows: list[sqlite3.Row], limit: int) -> tuple[list[sqlite3.Row], str | None, bool]:
    """Trim a limit + 1 fetch to one page; returns (rows, next_cursor, has_more)."""
    # Check if there are more pages
    has_more = len(rows) > limit
    if has_more:
        rows = rows[:limit]

    # Build cursor for next page from last item
    next_cursor = None
    if has_more and rows:
        last_row = rows[-1]
        next_cursor = build_cursor(last_row["updated_at"], last_row["id"])
    return rows, next_cursor, has_more
