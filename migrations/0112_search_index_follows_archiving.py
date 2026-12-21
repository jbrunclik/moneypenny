"""Word search follows archiving. Archived chats are left out of the index,
but only when a row was written: archiving left the chat's rows (found until
the next edit), and messages written while archived were never indexed, even
after unarchiving (What's new unarchives itself on each post). Archiving now
drops the chat's rows; unarchiving rebuilds them (title, messages, artifact
titles), as the insert triggers would have written them. The backfill drops
the rows of chats archived now and indexes what unarchived chats missed.
"""

from yoyo import step

__depends__ = {"0111_filtered_messages_follow_delete"}

# A chat type search indexes (its archived state aside)
_INDEXED_TYPE = """(NEW.is_planning = 0 OR NEW.is_planning IS NULL)
            AND (NEW.is_agent = 0 OR NEW.is_agent IS NULL)
            AND (NEW.is_sports = 0 OR NEW.is_sports IS NULL)
            AND (NEW.is_language = 0 OR NEW.is_language IS NULL)"""

_DROP_ROWS = """DELETE FROM search_index WHERE rowid IN (
                SELECT fts_rowid FROM search_index_keys WHERE conversation_id = NEW.id);
            DELETE FROM search_index_keys WHERE conversation_id = NEW.id;"""

# The artifact's row points at the reply that first built it (0105)
_ARTIFACT_MESSAGE = """(SELECT v.created_by_message_id FROM artifact_versions v
                     WHERE v.artifact_id = a.id AND v.version = 1)"""

_INDEXED_CONVERSATION = """c.deleted_at IS NULL
        AND (c.archived = 0 OR c.archived IS NULL)
        AND (c.is_planning = 0 OR c.is_planning IS NULL)
        AND (c.is_agent = 0 OR c.is_agent IS NULL)
        AND (c.is_sports = 0 OR c.is_sports IS NULL)
        AND (c.is_language = 0 OR c.is_language IS NULL)"""

steps = [
    step(
        f"""CREATE TRIGGER fts_archive_conversation AFTER UPDATE OF archived ON conversations
        WHEN NEW.archived = 1 AND (OLD.archived = 0 OR OLD.archived IS NULL)
        BEGIN
            {_DROP_ROWS}
        END""",
        "DROP TRIGGER fts_archive_conversation",
    ),
    step(
        f"""CREATE TRIGGER fts_unarchive_conversation AFTER UPDATE OF archived ON conversations
        WHEN OLD.archived = 1 AND (NEW.archived = 0 OR NEW.archived IS NULL)
            AND {_INDEXED_TYPE}
        BEGIN
            {_DROP_ROWS}
            INSERT INTO search_index_keys(conversation_id, message_id) VALUES (NEW.id, NULL);
            INSERT INTO search_index(rowid, user_id, conversation_id, message_id, type, title, content)
            VALUES (last_insert_rowid(), NEW.user_id, NEW.id, NULL, 'conversation', NEW.title, '');
            INSERT INTO search_index_keys(conversation_id, message_id)
            SELECT NEW.id, m.id FROM messages m WHERE m.conversation_id = NEW.id;
            INSERT INTO search_index(rowid, user_id, conversation_id, message_id, type, title, content)
            SELECT k.fts_rowid, NEW.user_id, NEW.id, m.id, 'message', '', m.content
            FROM search_index_keys k JOIN messages m ON m.id = k.message_id
            WHERE k.conversation_id = NEW.id;
            INSERT INTO search_index_keys(conversation_id, message_id, artifact_id)
            SELECT NEW.id, NULL, a.id FROM artifacts a WHERE a.conversation_id = NEW.id;
            INSERT INTO search_index(rowid, user_id, conversation_id, message_id, type, title, content)
            SELECT k.fts_rowid, NEW.user_id, NEW.id, {_ARTIFACT_MESSAGE}, 'artifact', a.title, ''
            FROM search_index_keys k JOIN artifacts a ON a.id = k.artifact_id
            WHERE k.conversation_id = NEW.id;
        END""",
        "DROP TRIGGER fts_unarchive_conversation",
    ),
    # irreversible: the backfill rows dropped and added are what the index
    # should have held. Archived chats lose their rows...
    step(
        """DELETE FROM search_index WHERE rowid IN (
               SELECT k.fts_rowid FROM search_index_keys k
               JOIN conversations c ON c.id = k.conversation_id WHERE c.archived = 1)"""
    ),
    step(
        """DELETE FROM search_index_keys WHERE conversation_id IN (
               SELECT id FROM conversations WHERE archived = 1)"""
    ),
    # ...and the messages indexed chats never got (written while archived) are added
    step(
        f"""INSERT INTO search_index_keys(conversation_id, message_id)
            SELECT m.conversation_id, m.id FROM messages m
            JOIN conversations c ON c.id = m.conversation_id
            WHERE {_INDEXED_CONVERSATION}
              AND NOT EXISTS (SELECT 1 FROM search_index_keys k WHERE k.message_id = m.id)"""
    ),
    step(
        """INSERT INTO search_index(rowid, user_id, conversation_id, message_id, type, title, content)
           SELECT k.fts_rowid, c.user_id, k.conversation_id, m.id, 'message', '', m.content
           FROM search_index_keys k
           JOIN messages m ON m.id = k.message_id
           JOIN conversations c ON c.id = k.conversation_id
           WHERE NOT EXISTS (SELECT 1 FROM search_index s WHERE s.rowid = k.fts_rowid)"""
    ),
]
