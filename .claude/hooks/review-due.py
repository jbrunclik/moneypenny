#!/usr/bin/env python3
"""SessionStart hook: say when the regular review is due.

Reads only the file names in the review report folder - $MONEYPENNY_REVIEWS_DIR,
else ~/.local/share/moneypenny/reviews/ - and prints one line for the
session's context when a weekly or monthly review is due
(docs/regular-review.md). Silent when nothing is due or the folder doesn't
exist (another machine, a cloud session); never fails a session.
"""

# Claude Code may run this with macOS's own python3 (3.9): keep annotations lazy
from __future__ import annotations

import contextlib
import os
import re
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

WEEKLY_DUE_DAYS = 7
MONTHLY_DUE_DAYS = 30
DEFAULT_REVIEWS_DIR = Path.home() / ".local" / "share" / "moneypenny" / "reviews"

_REPORT_NAME = re.compile(r"^(\d{4}-\d{2}-\d{2})-(weekly|monthly)(-partial)?\.md$")


def _day(d: date) -> str:
    return f"{d:%b} {d.day}"


def _reports(reports_dir: Path, today: date) -> tuple[list[tuple[date, str]], list[date]]:
    """Full reports as (date, kind) and partial reports' dates, newest first;
    stray names, impossible dates and dates after today are skipped."""
    full: list[tuple[date, str]] = []
    partial: list[date] = []
    for path in reports_dir.iterdir():
        match = _REPORT_NAME.match(path.name)
        if not match:
            continue
        try:
            day = date.fromisoformat(match.group(1))
        except ValueError:
            continue
        if day > today:
            continue
        if match.group(3):
            partial.append(day)
        else:
            full.append((day, match.group(2)))
    return sorted(full, reverse=True), sorted(partial, reverse=True)


def due_message(reports_dir: Path, today: date) -> str | None:
    """The line to show, or None when nothing is due (or this machine keeps no reports)."""
    if not reports_dir.is_dir():
        return None
    full, partial = _reports(reports_dir, today)
    if not full:
        seen = f" (a partial one {_day(partial[0])})" if partial else ""
        what = (
            "no full regular review recorded yet" if partial else "no regular review recorded yet"
        )
        return f"Regular review: {what}{seen}. Run /product-review monthly for a full one."

    last_day = full[0][0]
    monthlies = [day for day, kind in full if kind == "monthly"]
    weekly_due = (today - last_day).days >= WEEKLY_DUE_DAYS
    monthly_due = not monthlies or (today - monthlies[0]).days >= MONTHLY_DUE_DAYS
    if not weekly_due and not monthly_due:
        return None

    newer_partial = next((day for day in partial if day > last_day), None)
    partial_note = f"; a partial one {_day(newer_partial)}" if newer_partial else ""
    ago = (today - last_day).days
    parts = []
    if weekly_due and not monthly_due:
        parts.append(
            f"the weekly is due (last full review {_day(last_day)}, {ago} days ago{partial_note})"
        )
        next_monthly = monthlies[0] + timedelta(days=MONTHLY_DUE_DAYS)
        parts.append(f"next monthly {_day(next_monthly)}")
        command = "/product-review"
    else:
        since = f"last {_day(monthlies[0])}" if monthlies else "none yet"
        parts.append(
            f"the monthly is due ({since}; last full review {_day(last_day)}, {ago} days ago{partial_note})"
        )
        command = "/product-review monthly"
    return f"Regular review: {'; '.join(parts)}. Run {command}."


def main() -> None:
    # A session must start whatever happens here: any error means no line
    with contextlib.suppress(Exception):
        folder = Path(os.environ.get("MONEYPENNY_REVIEWS_DIR") or DEFAULT_REVIEWS_DIR).expanduser()
        message = due_message(folder, datetime.now().astimezone().date())  # the local day
        if message:
            sys.stdout.write(message + "\n")
    sys.exit(0)


if __name__ == "__main__":
    main()
