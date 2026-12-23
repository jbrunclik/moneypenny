"""/test/* control endpoints: reset, seeding, error simulation, mock turn behavior."""

import time
from typing import Any

from flask import Blueprint, g

from tests.e2e_server.context import DEFAULT_CONFIG, MOCK_CONFIG, isolated_configs

test_bp = Blueprint("test", __name__)


@test_bp.route("/test/reset", methods=["POST"])
def reset_database() -> tuple[dict[str, str], int]:
    """Reset database, blob store, and mock config to clean state for test isolation."""
    from flask import request

    # Reset main database (g.db is already the correct tenant DB)
    with g.db._pool.get_connection() as conn:
        # Delete all data but keep tables
        conn.execute("DELETE FROM message_costs")
        conn.execute("DELETE FROM messages")
        conn.execute("DELETE FROM conversations")
        conn.execute("DELETE FROM user_memories")
        conn.execute("DELETE FROM user_documents")
        conn.execute("DELETE FROM user_note_decisions")
        conn.execute("DELETE FROM user_notes")
        conn.execute("DELETE FROM users")
        conn.commit()

    # Reset blob store
    with g.blob_store._pool.get_connection() as conn:
        conn.execute("DELETE FROM blobs")
        conn.commit()

    # Reset mock config to defaults for this test context
    test_id = request.headers.get("X-Test-Execution-Id", "default-shared-session")
    isolated_configs[test_id] = DEFAULT_CONFIG.copy()

    return {"status": "reset"}, 200


@test_bp.route("/test/seed", methods=["POST"])
def seed_data() -> tuple[dict[str, Any], int]:
    """Seed test data directly into database."""
    from flask import request

    data = request.get_json() or {}
    conversations_data = data.get("conversations", [])
    created_ids = []

    # Get or create the same user that auth bypass uses
    user = g.db.get_or_create_user(
        email="local@localhost",
        name="Local User",
    )

    for conv_data in conversations_data:
        # Create conversation
        title = conv_data.get("title", "Test Conversation")
        # "program": "sports:<id>" / "language:<id>" seeds that program's chat
        program = conv_data.get("program")
        if program:
            namespace, program_id = program.split(":", 1)
            conv = g.db.get_or_create_program_conversation(namespace, user.id, program_id)
        else:
            conv = g.db.create_conversation(user.id, title=title)
        created_ids.append(conv.id)

        # Add messages
        messages = conv_data.get("messages", [])
        for msg in messages:
            role = msg.get("role", "user")
            content = msg.get("content", "")
            files = msg.get("files")
            added = g.db.add_message(
                conv.id,
                role,
                content,
                files=files,
                delivery=msg.get("delivery"),
                topic_notes=msg.get("topic_notes"),
            )
            if msg.get("memory_note"):
                g.db.set_memory_note(added.id, msg["memory_note"])
            # Optional per-turn cost row (message_costs): tool rounds, why
            # the turn stopped early (stopped_by: cost/time/rounds/loop -
            # its reply offers Continue), or spend (cost_usd) for the spend
            # warning and the admin page
            if msg.get("tool_rounds") or msg.get("cost_usd") or msg.get("stopped_by"):
                g.db.save_message_cost(
                    added.id,
                    conv.id,
                    user.id,
                    "e2e",
                    0,
                    0,
                    float(msg.get("cost_usd", 0.0)),
                    tool_rounds=int(msg.get("tool_rounds", 0)),
                    stopped_by=msg.get("stopped_by"),
                )

        # Seeded history counts as already read (as a real device that
        # wrote it would have reported); "unread": true keeps it unread
        if not conv_data.get("unread"):
            g.db.mark_conversation_read(conv.id, user.id, len(messages))

        # Optional running-summary state, as conversation compaction
        # persists it ({summary, covered_count, generation})
        compaction = conv_data.get("compaction")
        if compaction:
            import json

            from src.agent.conversation_compaction import KV_NAMESPACE

            g.db.kv_set(user.id, KV_NAMESPACE, conv.id, json.dumps(compaction))

        # Optional settled facts ([{key, text}]), owned by the last reply
        facts = conv_data.get("facts")
        if facts and messages:
            last = g.db.get_messages(conv.id)[-1]
            g.db.apply_conversation_facts(
                conv.id, user.id, last.id, [(f["key"], f["text"]) for f in facts], []
            )

        # Optional items scheduled from this chat ([{kind, text, ...}])
        for spec in conv_data.get("scheduled_items", []):
            _seed_item(user.id, conv.id, spec)

    return {"status": "seeded", "conversation_ids": created_ids}, 200


@test_bp.route("/test/seed-item", methods=["POST"])
def seed_item() -> tuple[dict[str, Any], int]:
    """Seed one scheduled item into an existing chat (e.g. an agent's)."""
    from flask import request

    data = request.get_json() or {}
    user = g.db.get_or_create_user(email="local@localhost", name="Local User")
    _seed_item(user.id, data["conversation_id"], data["item"])
    return {"status": "seeded"}, 200


def _seed_item(user_id: str, conversation_id: str, spec: dict[str, Any]) -> None:
    import uuid
    from datetime import timedelta

    from src.db.models.dataclasses import ScheduledItem
    from src.utils.clock import utc_now

    now = utc_now()
    g.db.add_item(
        ScheduledItem(
            id=str(uuid.uuid4()),
            user_id=user_id,
            conversation_id=conversation_id,
            kind=spec["kind"],
            text=spec["text"],
            end_condition=spec.get("end_condition"),
            schedule=spec.get("schedule"),
            interval_hours=spec.get("interval_hours"),
            next_run_at=now + timedelta(days=1),
            expires_at=None,
            status=spec.get("status", "active"),
            last_result=None,
            quiet_runs=0,
            failures=0,
            created_at=now,
            grants=spec.get("grants"),
            paused_reason=spec.get("paused_reason"),
        )
    )


@test_bp.route("/test/dump-threads", methods=["GET"])
def dump_threads() -> tuple[str, int]:
    """Dump all thread stacks (debugging aid for stuck E2E streams)."""
    import sys as _sys
    import traceback as _tb

    out = []
    for tid, frame in _sys._current_frames().items():
        out.append(f"--- thread {tid} ---")
        out.extend(_tb.format_stack(frame))
    return "\n".join(out), 200


@test_bp.route("/test/simulate-error", methods=["POST"])
def simulate_error() -> tuple[dict[str, Any], int]:
    """Simulate an error for testing error UI."""
    from src.api.errors import server_error

    return server_error("Simulated server error for testing")


@test_bp.route("/test/simulate-timeout", methods=["POST"])
def simulate_timeout() -> tuple[dict[str, Any], int]:
    """Simulate a timeout for testing error UI."""
    time.sleep(10)  # Delay long enough to trigger frontend timeout
    return {"status": "ok"}, 200


@test_bp.route("/test/set-mock-response", methods=["POST"])
def set_mock_response() -> tuple[dict[str, str], int]:
    from flask import request

    data = request.get_json() or {}
    response = data.get("response")
    # Uses context-aware MOCK_CONFIG
    MOCK_CONFIG["custom_response"] = response
    return {"status": "set", "response": response or "(default)"}, 200


@test_bp.route("/test/clear-mock-response", methods=["POST"])
def clear_mock_response() -> tuple[dict[str, str], int]:
    MOCK_CONFIG["custom_response"] = None
    return {"status": "cleared"}, 200


@test_bp.route("/test/set-stream-shape", methods=["POST"])
def set_stream_shape() -> tuple[dict[str, Any], int]:
    """Forced tools' call args ({tool: args}) and a one-shot stopped_by."""
    from flask import request

    data = request.get_json() or {}
    MOCK_CONFIG["tool_args"] = data.get("tool_args", {})
    MOCK_CONFIG["stopped_by"] = data.get("stopped_by")
    return {"status": "set"}, 200


@test_bp.route("/test/set-stream-delay", methods=["POST"])
def set_stream_delay() -> tuple[dict[str, Any], int]:
    from flask import request

    data = request.get_json() or {}
    # Support both delay_ms (int) and delay (float seconds)
    if "delay_ms" in data:
        delay_ms = float(data["delay_ms"])
    else:
        delay_ms = float(data.get("delay", 0.05)) * 1000
    # Uses context-aware MOCK_CONFIG
    MOCK_CONFIG["stream_delay_ms"] = delay_ms
    return {"status": "set", "delay_ms": delay_ms}, 200


@test_bp.route("/test/set-emit-thinking", methods=["POST"])
def set_emit_thinking() -> tuple[dict[str, Any], int]:
    from flask import request

    data = request.get_json() or {}
    emit = data.get("emit", True)
    MOCK_CONFIG["emit_thinking"] = emit
    MOCK_CONFIG["thinking_text"] = data.get("text", "Let me think about this...")
    MOCK_CONFIG["thinking_hold_ms"] = int(data.get("hold_ms", 0))
    MOCK_CONFIG["thinking_until_released"] = bool(data.get("until_released", False))
    MOCK_CONFIG["thinking_released"] = False
    return {"status": "set", "emit_thinking": emit}, 200


@test_bp.route("/test/release-thinking", methods=["POST"])
def release_thinking() -> tuple[dict[str, Any], int]:
    # The held stream thread reads this same per-test config dict
    MOCK_CONFIG["thinking_released"] = True
    return {"status": "released"}, 200


@test_bp.route("/test/set-emit-retry", methods=["POST"])
def set_emit_retry() -> tuple[dict[str, Any], int]:
    from flask import request

    data = request.get_json() or {}
    hold_ms = int(data.get("hold_ms", 0))
    MOCK_CONFIG["emit_retry_hold_ms"] = hold_ms
    return {"status": "set", "emit_retry_hold_ms": hold_ms}, 200


@test_bp.route("/test/set-model-fallback", methods=["POST"])
def set_model_fallback() -> tuple[dict[str, Any], int]:
    from flask import request

    MOCK_CONFIG["fallback_model"] = (request.get_json() or {}).get("model")
    return {"status": "set", "fallback_model": MOCK_CONFIG["fallback_model"]}, 200


@test_bp.route("/test/fail-next-stream", methods=["POST"])
def fail_next_stream() -> tuple[dict[str, Any], int]:
    MOCK_CONFIG["fail_next_stream"] = True
    return {"status": "set"}, 200


@test_bp.route("/test/set-consume-steering", methods=["POST"])
def set_consume_steering() -> tuple[dict[str, Any], int]:
    from flask import request

    MOCK_CONFIG["consume_steering"] = bool((request.get_json() or {}).get("consume", True))
    return {"status": "set"}, 200


@test_bp.route("/test/set-batch-delay", methods=["POST"])
def set_batch_delay() -> tuple[dict[str, Any], int]:
    from flask import request

    data = request.get_json() or {}
    # Support both delay_ms (int) and delay (float seconds)
    if "delay_ms" in data:
        delay_ms = float(data["delay_ms"])
    else:
        delay_ms = float(data.get("delay", 0.05)) * 1000
    MOCK_CONFIG["batch_delay_ms"] = delay_ms
    return {"status": "set", "delay_ms": delay_ms}, 200


@test_bp.route("/test/set-grounding-result", methods=["POST"])
def set_grounding_result() -> tuple[dict[str, Any], int]:
    """Make the (patched) grounding check return canned annotations."""
    from flask import request

    MOCK_CONFIG["grounding_result"] = request.get_json(silent=True) or None
    return {"status": "set"}, 200


@test_bp.route("/test/set-deep-research", methods=["POST"])
def set_deep_research() -> tuple[dict[str, Any], int]:
    """The next streamed turn proposes deep research with these offer args
    ({question, context, sub_questions, run_now?}); step_ms paces the fake run."""
    from flask import request

    data = request.get_json(silent=True) or {}
    MOCK_CONFIG["deep_research_offer"] = data.get("offer")
    if "step_ms" in data:
        MOCK_CONFIG["deep_research_step_ms"] = float(data["step_ms"])
    return {"status": "set"}, 200


@test_bp.route("/test/set-artifact", methods=["POST"])
def set_artifact() -> tuple[dict[str, Any], int]:
    """The next streamed turn makes an artifact through the real tool:
    {title, html} creates one, {html, update: true} adds a version."""
    from flask import request

    MOCK_CONFIG["artifact_next"] = request.get_json(silent=True) or None
    return {"status": "set"}, 200


@test_bp.route("/test/set-search-results", methods=["POST"])
def set_search_results() -> tuple[dict[str, Any], int]:
    """Set custom search results for testing search UI."""
    from flask import request

    data = request.get_json() or {}
    MOCK_CONFIG["search_results"] = data.get("results")
    MOCK_CONFIG["search_total"] = data.get("total", 0)
    return {"status": "set"}, 200


@test_bp.route("/test/clear-search-results", methods=["POST"])
def clear_search_results() -> tuple[dict[str, str], int]:
    """Clear custom search results to restore default behavior."""
    MOCK_CONFIG["search_results"] = None
    MOCK_CONFIG["search_total"] = 0
    return {"status": "cleared"}, 200


@test_bp.route("/test/set-missing-assets", methods=["POST"])
def set_missing_assets() -> tuple[dict[str, Any], int]:
    """404 the /static/assets files matching these fnmatch patterns (a deleted build)."""
    from flask import request

    data = request.get_json() or {}
    MOCK_CONFIG["missing_assets"] = tuple(data.get("patterns", ()))
    return {"status": "set", "patterns": list(MOCK_CONFIG["missing_assets"])}, 200
