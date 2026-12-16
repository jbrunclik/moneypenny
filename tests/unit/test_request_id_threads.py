"""Work handed to another thread logs under the request that started it.

Contextvars do not cross threads, so a bare `Thread` or `submit` drops the
request id (Dec 16 2026: every streamed turn's agent lines had none). The
scan keeps new threads from doing it again (docs/logging.md "Request IDs").
"""

import ast
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from src.utils.logging import carry_request_id, get_request_id, request_id_scope

_SRC = Path(__file__).parents[2] / "src"

# Threads that outlive any request: they serve the process, not a caller
# (the browser worker takes each command's id with the command)
_PROCESS_THREADS = {
    "DevAgentScheduler",
    "THREAD_NAME",  # src/utils/malloc_trim.py
    "browser-session-cleanup",
    "browser-worker",
    "sandbox-session-cleanup",
    "tool-results-cleanup",
}


def test_carried_work_sees_the_callers_id_and_leaves_none_behind() -> None:
    with ThreadPoolExecutor(max_workers=1) as pool:  # one thread, reused
        with request_id_scope("req-1"):
            carried = carry_request_id(get_request_id)
        assert pool.submit(carried).result() == "req-1"
        assert pool.submit(get_request_id).result() is None


def test_scope_restores_the_previous_id() -> None:
    with request_id_scope("outer"):
        with request_id_scope("inner"):
            assert get_request_id() == "inner"
        assert get_request_id() == "outer"


def _carries(work: ast.expr | None) -> bool:
    """Whether a thread's work keeps the id: carry_request_id(...), or a
    copied context's .run."""
    if isinstance(work, ast.Call):
        return isinstance(work.func, ast.Name) and work.func.id == "carry_request_id"
    return isinstance(work, ast.Attribute) and work.attr == "run"


def _keyword(call: ast.Call, name: str) -> ast.expr | None:
    return next((k.value for k in call.keywords if k.arg == name), None)


def _is_process_thread(call: ast.Call) -> bool:
    name = _keyword(call, "name")
    label = name.value if isinstance(name, ast.Constant) else getattr(name, "id", None)
    return label in _PROCESS_THREADS


def _handoffs() -> list[tuple[str, bool]]:
    """(where, keeps the id) of every Thread(...) and pool.submit(...) in src."""
    found = []
    for path in sorted(_SRC.rglob("*.py")):
        for node in ast.walk(ast.parse(path.read_text())):
            if not isinstance(node, ast.Call):
                continue
            called = getattr(node.func, "attr", getattr(node.func, "id", None))
            where = f"{path.relative_to(_SRC)}:{node.lineno}"
            if called == "Thread":
                kept = _carries(_keyword(node, "target")) or _is_process_thread(node)
                found.append((where, kept))
            elif called == "submit" and node.args:
                found.append((where, _carries(node.args[0])))
    return found


def test_every_thread_keeps_the_request_id() -> None:
    dropped = [where for where, kept in _handoffs() if not kept]
    assert dropped == [], "wrap the work in carry_request_id() (src/utils/logging.py)"


def test_the_scan_sees_the_threads() -> None:
    """Guards the scan itself."""
    assert len(_handoffs()) > 15
