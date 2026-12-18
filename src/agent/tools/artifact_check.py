"""The check of an artifact the agent saved, before the model calls it done.

Finished chats showed artifacts whose tabs did nothing or whose script threw,
while the reply said they were ready (Dec 17 2026 review). After a save whose
page has scripts, the browser worker loads it in the app's own frame bundle,
offline (browser_artifact_check.py), and the tool result tells the model what
happened: a confirmation, or the errors and dead tabs to fix first. A page
without scripts cannot throw or have a broken tab and is not loaded.

The check is extra: if it cannot run (no browser, a timeout) the save's result
goes out as it was, without a verdict.
"""

from __future__ import annotations

import re
from typing import cast

from src.agent.tools.browser import is_browser_available
from src.agent.tools.browser_artifact_check import (
    PROBE_TIMEOUT_MS,
    RENDER_TIMEOUT_MS,
    ArtifactFindings,
)
from src.agent.tools.browser_worker import get_worker
from src.agent.tools.web_content import wrap_untrusted_content
from src.config import Config
from src.utils.logging import get_logger

logger = get_logger(__name__)

# A <script> element or an inline handler (onclick=...)
_SCRIPTED = re.compile(r"<script\b|\son[a-z]+\s*=", re.IGNORECASE)
FIX_FIRST = "Fix it with update_artifact and read the new check before telling the user it is done."


def _problems(found: ArtifactFindings) -> list[str]:
    problems = [f"Script error: {error}" for error in found["errors"]]
    problems += [f"The tab {tab!r} changes nothing when clicked." for tab in found["dead"]]
    if not found["rendered"]:
        seconds = RENDER_TIMEOUT_MS // 1000
        problems.insert(0, f"The page did not finish loading within {seconds} s.")
    elif not found["probe_finished"]:
        seconds = PROBE_TIMEOUT_MS // 1000
        problems.insert(
            0,
            f"Testing its buttons did not finish within {seconds} s: a click may freeze the page.",
        )
    return problems


def check_artifact(html: str) -> str | None:
    """What loading the saved page showed, for the tool result; None when it
    has no scripts or the check could not run."""
    if not _SCRIPTED.search(html) or not Config.BROWSER_ENABLED or not is_browser_available():
        return None
    try:
        found = cast("ArtifactFindings", get_worker().execute("artifact_check", html=html))
    except Exception as e:  # noqa: BLE001 - the check is extra: it must never fail the save
        logger.warning("Artifact check could not run", extra={"error": str(e)[:200]})
        return None
    problems = _problems(found)
    logger.info(
        "Artifact check",
        extra={
            "rendered": found["rendered"],
            "probe_finished": found["probe_finished"],
            "errors": len(found["errors"]),
            "tabs": found["tabs"],
            "dead_tabs": len(found["dead"]),
            "requests_blocked": found["requests_blocked"],
            "ms": found["ms"],
        },
    )
    if not problems:
        tabs = ", and each tab changes the view" if found["tabs"] else ""
        return f"Loaded in a browser: no script errors{tabs}."
    # Error messages and tab labels are the page's own text, which can come
    # from a fetched page: framed as data, the instruction stays outside
    framed = wrap_untrusted_content("\n".join(problems), kind="text from the artifact check")
    return f"{framed}\n{FIX_FIRST}"
