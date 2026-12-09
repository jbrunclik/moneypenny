"""The Daily Briefing's data, fetched by code before the model writes.

Dec 9 2026 review: the briefing prompt asked the model for ~8 lookups. On
OpenAI they ran one per round, and a scheduled run (at most 180 s) hit the
wrap-up notice part-way, so sections went missing. The fixed sources are
fetched here in parallel and handed over as the run's first tool round (like
the freshness gate's research); the model still makes the conditional calls
(a program's routine, the route to the first event).
"""

from __future__ import annotations

import contextvars
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from langchain_core.messages import AIMessage, BaseMessage, ToolMessage
from langchain_core.tools import BaseTool

from src.agent.content import strip_full_result_from_tool_content
from src.agent.tool_round_check import tool_message_error
from src.agent.tools.errors import tool_error
from src.agent.tools.web_content import FRAMED_TOOL_KINDS, frame_tool_result
from src.utils.logging import get_logger

logger = get_logger(__name__)

# What the stock briefing prompt asks for first, in its order
_TASKS_FILTER = "overdue | today | next 3 days"


def _sources(day: str) -> list[tuple[str, dict[str, object]]]:
    return [
        (
            "google_calendar",
            {"action": "list_events", "time_min": f"{day}T00:00:00", "time_max": f"{day}T23:59:59"},
        ),
        ("todoist", {"action": "list_tasks", "filter_string": _TASKS_FILTER}),
        ("garmin_connect", {"action": "get_morning_summary"}),
        ("kv_store", {"action": "list", "namespace": "sports"}),
    ]


def _run(tool: BaseTool, args: dict[str, object]) -> str:
    try:
        return str(tool.invoke(args))
    except Exception as e:  # a failed source is reported, never fatal
        logger.warning("Briefing prefetch source failed", extra={"tool": tool.name}, exc_info=True)
        return tool_error(f"{tool.name} failed: {type(e).__name__}")


def _result(name: str, call_id: str, content: str) -> ToolMessage:
    msg = ToolMessage(
        content=strip_full_result_from_tool_content(content), tool_call_id=call_id, name=name
    )
    kind = FRAMED_TOOL_KINDS.get(name)
    # The tool node frames these after a model's call; prefetched results skip it
    if kind and tool_message_error(msg) is None:
        msg.content = frame_tool_result(str(msg.content), kind)
    return msg


def briefing_prefetch(tools: list[BaseTool], day: str) -> list[BaseMessage]:
    """Today's calendar, tasks, Garmin morning summary and sports keys, fetched
    in parallel from the granted `tools`: one AIMessage with the calls and their
    results, or [] when none of the sources is granted. `day` is YYYY-MM-DD."""
    by_name = {t.name: t for t in tools}
    calls = [(name, args) for name, args in _sources(day) if name in by_name]
    if not calls:
        return []
    started = time.monotonic()
    contexts = [contextvars.copy_context() for _ in calls]  # job and user context
    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        contents = list(
            pool.map(lambda ctx, call: ctx.run(_run, by_name[call[0]], call[1]), contexts, calls)
        )
    ids = [f"briefing-{uuid.uuid4().hex[:12]}" for _ in calls]
    results = [
        _result(name, cid, c) for (name, _), cid, c in zip(calls, ids, contents, strict=True)
    ]
    logger.info(
        "Briefing prefetched",
        extra={
            "tools": [name for name, _ in calls],
            "errors": sum(1 for r in results if tool_message_error(r) is not None),
            "elapsed_ms": round((time.monotonic() - started) * 1000),
        },
    )
    call = AIMessage(
        content="",
        tool_calls=[
            {"name": name, "args": args, "id": cid}
            for (name, args), cid in zip(calls, ids, strict=True)
        ],
    )
    return [call, *results]
