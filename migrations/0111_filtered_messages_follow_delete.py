"""A chat's blocked-message list goes with the chat, as its other kv state
(0102). filtered_messages (Dec 9 2026) is keyed by conversation id and was
left out of the delete trigger, so every hard delete (a chat, the trash
purge, a standing chat, a program) left its row behind. The trigger is
recreated with it; the backfill drops the rows of chats already gone.
"""

from yoyo import step

__depends__ = {"0110_message_feedback"}

# Owners as 0102's, plus agent/filtered_messages. A test checks the trigger
# names each owner's constant
NAMESPACES_SQL = (
    "'conv_compaction', 'memory_review', 'cancel', 'cancel_pending',"
    " 'deep_research_finish', 'interject', 'lost_actions', 'filtered_messages'"
)
OLD_NAMESPACES_SQL = (
    "'conv_compaction', 'memory_review', 'cancel', 'cancel_pending',"
    " 'deep_research_finish', 'interject', 'lost_actions'"
)


def _trigger(namespaces: str) -> str:
    return f"""CREATE TRIGGER conversations_kv_delete
           AFTER DELETE ON conversations
           BEGIN
               DELETE FROM kv_store WHERE user_id = OLD.user_id
               AND namespace IN ({namespaces})
               AND (key = OLD.id OR substr(key, 1, length(OLD.id) + 1) = OLD.id || ':');
           END"""


steps = [
    step("DROP TRIGGER conversations_kv_delete", _trigger(OLD_NAMESPACES_SQL)),
    step(_trigger(NAMESPACES_SQL), "DROP TRIGGER conversations_kv_delete"),
    # irreversible: the purged rows belonged to chats that no longer exist
    step(
        """DELETE FROM kv_store WHERE namespace = 'filtered_messages'
           AND key NOT IN (SELECT id FROM conversations)"""
    ),
]
