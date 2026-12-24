"""Indexes for the queries that scan, and none the planner has no use for.

Added: proposals by request (every saved reply links its cards), and a user's
costs by time (the month and today's spend read all of the user's rows).

Dropped: idx_messages_role has two values, and made the planner read every
user's messages to find one user's; the others are the first columns of a
longer index or of the primary key, which serves the same lookups. Each cost a
write per insert.
"""

from yoyo import step

__depends__ = {"0114_message_topic_notes"}

_ADDED = {
    "idx_proposals_request": "proposals(request_id)",
    "idx_message_costs_user_created": "message_costs(user_id, created_at)",
}
_DROPPED = {
    "idx_message_costs_user_id": "message_costs(user_id)",
    "idx_messages_role": "messages(role)",
    "idx_messages_conversation_id": "messages(conversation_id)",
    "idx_conversations_user_id": "conversations(user_id)",
    "idx_job_runs_item": "job_runs(item_id)",
    "idx_kv_store_user_namespace": "kv_store(user_id, namespace)",
}

# Safe to run again: the steps are committed before yoyo records the migration,
# so a run cut off in between is repeated at the next start
steps = [
    *(
        step(f"CREATE INDEX IF NOT EXISTS {name} ON {on}", f"DROP INDEX {name}")
        for name, on in _ADDED.items()
    ),
    *(
        step(f"DROP INDEX IF EXISTS {name}", f"CREATE INDEX {name} ON {on}")
        for name, on in _DROPPED.items()
    ),
]
