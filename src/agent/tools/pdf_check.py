"""The check of the PDFs a code run made, before the model calls them done.

A PDF the agent built could come out with text running off the page or
lines printed on top of each other (fixed line spacing, a long cell), and
the reply said it was ready (Dec 17 2026 review of finished chats). After a
run that made PDFs, a short script in the same sandbox measures every page
with pdfplumber (installed there, not in the app) and the result tells the
model what it found: a confirmation, or the pages to fix first.

The check is extra: if it cannot run (timeout, a crash, odd output) the run's
result goes out as it was, without a verdict.
"""

from __future__ import annotations

import json
from typing import Protocol, TypedDict, cast

from src.agent.tools.docker_sandbox import ExecResult
from src.agent.tools.web_content import wrap_untrusted_content
from src.utils.logging import get_logger

logger = get_logger(__name__)

# Measuring a page takes ~10-50 ms; a long report stays well inside this
PDF_CHECK_TIMEOUT_SECONDS = 15
PDF_CHECK_MAX_PAGES = 40
# Overlaps are searched among a page's first words only (pairwise)
PDF_CHECK_MAX_WORDS = 1500

FIX_FIRST = "Fix the PDF and check it again before telling the user it is done."

PDF_CHECK_SCRIPT = """
import json
import pdfplumber

NAMES = json.loads(%(names)r)
MAX_PAGES, MAX_WORDS, SLACK = %(max_pages)d, %(max_words)d, 1.0


def line_at(page, top):
    line = sorted((c for c in page.chars if abs(c["top"] - top) < 1), key=lambda c: c["x0"])
    return "".join(c["text"] for c in line).strip()[:60]


def off_page(page):
    edges = {"left": [], "right": [], "top": [], "bottom": []}
    for c in page.chars:
        if c["x1"] > page.width + SLACK:
            edges["right"].append(c)
        elif c["x0"] < -SLACK:
            edges["left"].append(c)
        elif c["bottom"] > page.height + SLACK:
            edges["bottom"].append(c)
        elif c["top"] < -SLACK:
            edges["top"].append(c)
    edge, chars = max(edges.items(), key=lambda item: len(item[1]))
    if not chars:
        return None
    first = min(chars, key=lambda c: (c["top"], c["x0"]))
    return {"chars": len(chars), "edge": edge, "text": line_at(page, first["top"])}


def overlap(page):
    words = page.extract_words()[:MAX_WORDS]
    words.sort(key=lambda w: w["top"])
    for i, a in enumerate(words):
        for b in words[i + 1:]:
            if b["top"] >= a["bottom"]:
                break
            if abs(a["top"] - b["top"]) < 1:
                continue
            w = min(a["x1"], b["x1"]) - max(a["x0"], b["x0"])
            h = min(a["bottom"], b["bottom"]) - max(a["top"], b["top"])
            if w <= 0 or h <= 0:
                continue
            smaller = min((a["x1"] - a["x0"]) * (a["bottom"] - a["top"]),
                          (b["x1"] - b["x0"]) * (b["bottom"] - b["top"]))
            if smaller > 0 and w * h > 0.4 * smaller:
                return {"a": line_at(page, a["top"]), "b": line_at(page, b["top"])}
    return None


report = {}
for name in NAMES:
    try:
        with pdfplumber.open("/output/" + name) as pdf:
            found = {"pages": len(pdf.pages), "off_page": [], "overlaps": []}
            for number, page in enumerate(pdf.pages[:MAX_PAGES], 1):
                if (off := off_page(page)):
                    found["off_page"].append({"page": number, **off})
                if (over := overlap(page)):
                    found["overlaps"].append({"page": number, **over})
            report[name] = found
    except Exception as e:  # noqa: BLE001 - the check is extra: it must never fail the run
        report[name] = {"error": str(e)[:200]}
print(json.dumps(report, ensure_ascii=False))
"""


class _OffPage(TypedDict):
    page: int
    chars: int
    edge: str
    text: str


class _Overlap(TypedDict):
    page: int
    a: str
    b: str


class _Found(TypedDict, total=False):
    """What the script found in one PDF (or why it could not open it)."""

    pages: int
    off_page: list[_OffPage]
    overlaps: list[_Overlap]
    error: str


class _Runner(Protocol):
    """The sandbox session's run (DockerSandbox)."""

    def run(self, code: str, timeout_s: float, /) -> ExecResult: ...


def check_script(names: list[str]) -> str:
    """The check script for these files of /output."""
    return PDF_CHECK_SCRIPT % {
        "names": json.dumps(names),
        "max_pages": PDF_CHECK_MAX_PAGES,
        "max_words": PDF_CHECK_MAX_WORDS,
    }


def _file_lines(name: str, found: _Found) -> tuple[list[str], bool]:
    """One PDF's lines for the model, and whether it has a problem."""
    if "error" in found:
        return [f"{name} could not be opened as a PDF: {found['error']}"], True
    problems = [
        f"{name} page {o['page']}: {o['chars']} characters run off the {o['edge']} edge "
        f"(the line starting {o['text']!r})"
        for o in found.get("off_page", [])
    ]
    problems += [
        f"{name} page {o['page']}: {o['a']!r} is printed over {o['b']!r}"
        for o in found.get("overlaps", [])
    ]
    if problems:
        return problems, True
    pages = found.get("pages", 0)
    partly = (
        f" (only the first {PDF_CHECK_MAX_PAGES} were checked)"
        if pages > PDF_CHECK_MAX_PAGES
        else ""
    )
    return [
        f"{name}: {pages} pages{partly}, all text on the page, no lines on top of each other."
    ], False


def _report(session: _Runner, names: list[str]) -> dict[str, _Found] | None:
    """The script's findings per file, or None when the check could not run."""
    try:
        result = session.run(check_script(names), PDF_CHECK_TIMEOUT_SECONDS)
        report = json.loads(result.stdout) if result.exit_code == 0 else None
    except Exception as e:  # noqa: BLE001 - the check is extra: it must never fail the run
        logger.warning("PDF check could not run", extra={"error": str(e)[:200]})
        return None
    if not isinstance(report, dict):
        logger.warning("PDF check could not run", extra={"error": "no report"})
        return None
    return cast("dict[str, _Found]", report)


def check_pdfs(session: _Runner, filenames: list[str]) -> str | None:
    """What the check found in the run's PDFs, for the tool result; None when
    the run made none or the check could not run."""
    names = [n for n in filenames if n.lower().endswith(".pdf")]
    if not names:
        return None
    report = _report(session, names)
    if report is None:
        return None
    lines: list[str] = []
    problems = 0
    for name in names:
        found = report.get(name)
        if not isinstance(found, dict):
            continue
        file_lines, bad = _file_lines(name, found)
        lines += file_lines
        problems += bad
    logger.info("PDF check", extra={"files": len(names), "with_problems": problems})
    if not lines:
        return None
    note = "\n".join(lines)
    if not problems:
        return note
    # The quoted lines are the PDF's own text, which can come from a fetched
    # page or an attachment: framed as data, the instruction stays outside
    return f"{wrap_untrusted_content(note, kind='text quoted from the PDF')}\n{FIX_FIRST}"
