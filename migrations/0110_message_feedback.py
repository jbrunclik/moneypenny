"""
Answer feedback: a thumbs-down with a reason, one row per reply and person
(docs/superpowers/specs/2026-12-09-answer-feedback-design.md).

No foreign key to messages: the row outlives its reply (a down, then
Regenerate, is the most telling case). The answering model and whether a job
run wrote the reply are copied from message_costs when rated. Changes bump the
conversation in the sync change log (as proposals do, 0086); deleting the
conversation deletes its rows, notes included.
"""

from yoyo import step

__depends__ = {"0109_embeddings_per_model"}


# The 0086 bump, for the NEW (insert/update) or OLD (delete) row
_BUMP = """
            UPDATE sync_counter SET value = value + 1 WHERE id = 1;
            INSERT INTO conversation_changes (conversation_id, user_id, seq)
            SELECT ROW.conversation_id,
                (SELECT user_id FROM conversations WHERE id = ROW.conversation_id),
                (SELECT value FROM sync_counter WHERE id = 1)
            WHERE (SELECT user_id FROM conversations WHERE id = ROW.conversation_id) IS NOT NULL
            ON CONFLICT(conversation_id) DO UPDATE SET seq = excluded.seq;"""


def _bump(row: str) -> str:
    return _BUMP.replace("ROW.", f"{row}.")


steps = [
    step(
        """CREATE TABLE message_feedback (
            message_id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id),
            conversation_id TEXT NOT NULL,
            reason TEXT NOT NULL CHECK (reason IN ('wrong', 'not_asked', 'too_long', 'other')),
            note TEXT,
            model TEXT,
            job_run INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (message_id, user_id)
        )""",
        "DROP TABLE message_feedback",
    ),
    step(
        "CREATE INDEX idx_message_feedback_conversation ON message_feedback(conversation_id)",
        "DROP INDEX IF EXISTS idx_message_feedback_conversation",
    ),
    step(
        "CREATE TRIGGER sync_change_feedback_insert AFTER INSERT ON message_feedback "
        f"BEGIN{_bump('NEW')}\n        END",
        "DROP TRIGGER IF EXISTS sync_change_feedback_insert",
    ),
    step(
        "CREATE TRIGGER sync_change_feedback_update AFTER UPDATE ON message_feedback "
        f"BEGIN{_bump('NEW')}\n        END",
        "DROP TRIGGER IF EXISTS sync_change_feedback_update",
    ),
    step(
        "CREATE TRIGGER sync_change_feedback_delete AFTER DELETE ON message_feedback "
        f"BEGIN{_bump('OLD')}\n        END",
        "DROP TRIGGER IF EXISTS sync_change_feedback_delete",
    ),
    step(
        """CREATE TRIGGER message_feedback_conversation_delete AFTER DELETE ON conversations BEGIN
            DELETE FROM message_feedback WHERE conversation_id = OLD.id;
        END""",
        "DROP TRIGGER IF EXISTS message_feedback_conversation_delete",
    ),
]
