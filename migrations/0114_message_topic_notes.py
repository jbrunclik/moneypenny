"""Replies get topic_notes: the topic notes the turn opened or changed (JSON
list of {id, title, action}). It labels the reply with the changes and keeps
the chat's notes in view of later turns (src/agent/note_uses.py)."""

from yoyo import step

__depends__ = {"0113_add_user_notes"}

steps = [
    step(
        "ALTER TABLE messages ADD COLUMN topic_notes TEXT",
        "ALTER TABLE messages DROP COLUMN topic_notes",
    ),
]
