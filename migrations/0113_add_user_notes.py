"""Topic notes (Dec 23 2026): what a lasting topic's chats settled - where it
stands (body) and dated decisions - looked up on demand, never listed in the
prompt. previous_body keeps the text before the last change; links names the
owners of its current facts (JSON list: sports:<program>, language:<program>,
project:<id>). Soft delete mirrors user_documents."""

from yoyo import step

__depends__ = {"0112_search_index_follows_archiving"}

steps = [
    step(
        """CREATE TABLE user_notes (
               id TEXT PRIMARY KEY,
               user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
               title TEXT NOT NULL,
               body TEXT NOT NULL,
               previous_body TEXT,
               links TEXT NOT NULL DEFAULT '[]',
               source_conversation_id TEXT,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               deleted_at TEXT,
               last_opened_at TEXT
           )""",
        "DROP TABLE user_notes",
    ),
    step(
        "CREATE INDEX idx_user_notes_user ON user_notes(user_id, deleted_at)",
        "DROP INDEX idx_user_notes_user",
    ),
    step(
        """CREATE TABLE user_note_decisions (
               id TEXT PRIMARY KEY,
               note_id TEXT NOT NULL REFERENCES user_notes(id) ON DELETE CASCADE,
               decided_on TEXT NOT NULL,
               text TEXT NOT NULL,
               why TEXT NOT NULL,
               revisit TEXT NOT NULL DEFAULT '',
               created_at TEXT NOT NULL
           )""",
        "DROP TABLE user_note_decisions",
    ),
    step(
        "CREATE INDEX idx_user_note_decisions_note ON user_note_decisions(note_id, decided_on)",
        "DROP INDEX idx_user_note_decisions_note",
    ),
]
