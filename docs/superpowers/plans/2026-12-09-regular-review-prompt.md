# Regular review prompt Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Claude Code sessions in this repo say when the regular review is due; each review saves its report privately; the checklist gains spend outside the app, provider changes, security, and sign-in and push health.

**Architecture:** A `SessionStart` hook (stdlib Python in `.claude/hooks/`) reads report file names in a per-user folder outside every checkout and prints a due line into the session's context. `/product-review` and `docs/regular-review.md` gain the report folder and the new checks. One new structured log line for failed sign-ins.

**Tech Stack:** Python 3 stdlib (hook), Flask route logging, Claude Code hooks, Markdown docs.

**Spec:** `docs/superpowers/specs/2026-12-09-regular-review-prompt-design.md`

## Global Constraints

- Report folder: `$MONEYPENNY_REVIEWS_DIR`, else `~/.local/share/moneypenny/reviews/`. Names: `YYYY-MM-DD-weekly.md`, `YYYY-MM-DD-monthly.md`, `-weekly-partial.md`, `-monthly-partial.md`.
- Weekly due at 7+ days since the newest full report of either kind; monthly due at 30+ days since the newest full monthly. Partial reports never count. Dates are local dates.
- The hook is silent when the folder doesn't exist, and never fails a session (any error: print nothing, exit 0).
- The public repo: tracked files name only the variable and the default path; no host names, no per-person numbers; reports never go in git.
- Logs carry no email: `email_domain` only.
- The review never runs by itself; production stays read-only with Jiri's per-session consent.

## Review Focus

1. Stray files in the folder (`notes.md`, `.DS_Store`, a misspelled name) - ignored, not counted and no crash. Test in Task 1.
2. A report dated after today (a typo or a clock change) - ignored, so it can't silence the prompt for weeks. Test in Task 1.
3. Only partial reports - "no full review recorded yet" plus the partial's date. Test in Task 1.
4. An unreadable folder or a hook exception - the session starts normally, nothing printed. Test in Task 1.
5. A token that fails verification twice in a row - two `Sign-in failed` lines, no email anywhere in the log record. Test in Task 2.

---

### Task 1: The session-start prompt

**Files:**
- Create: `.claude/hooks/review-due.py`
- Modify: `.claude/settings.json` (a `SessionStart` entry, like the others: `python3 "$CLAUDE_PROJECT_DIR"/.claude/hooks/review-due.py`, timeout 10)
- Modify: `AGENTS.md` (`## Workflow`: the reaction rule)
- Test: `tests/unit/test_claude_hooks.py` (load the script with `importlib.util.spec_from_file_location`, as its name has a hyphen)

**Interfaces:**
- Produces: `due_message(reports_dir: Path, today: date) -> str | None` (None: say nothing); constants `WEEKLY_DUE_DAYS = 7`, `MONTHLY_DUE_DAYS = 30`; `main()` reads the env var / default, calls `due_message` with `date.today()`, prints the result if any, always exits 0.

- [ ] **Step 1: Write the failing tests** (a `tmp_path` folder; `touch` the names; `TODAY = date(2026, 12, 9)`):
  - `test_silent_without_the_folder` - missing folder → `None`.
  - `test_no_report_yet` - empty folder → contains `"no regular review recorded yet"` and `/product-review`.
  - `test_nothing_due` - `2026-12-05-weekly.md` and `2026-11-20-monthly.md` → `None`.
  - `test_weekly_due_after_seven_days` - `2026-12-02-weekly.md`, `2026-11-20-monthly.md` → contains `"weekly"`, `"Dec 2"`, `"7 days ago"`; not `"monthly is due"`.
  - `test_a_monthly_counts_as_a_weekly` - only `2026-12-05-monthly.md` → `None`.
  - `test_monthly_due_after_thirty_days` - `2026-12-06-weekly.md`, `2026-11-09-monthly.md` → contains `"monthly"` and `"/product-review monthly"`.
  - `test_partial_reports_do_not_count` - `2026-12-08-weekly-partial.md`, `2026-12-01-weekly.md` → weekly due, mentions the partial (`"Dec 8"`).
  - `test_only_partial_reports` - `2026-12-08-weekly-partial.md` → `"no full regular review recorded yet"`.
  - `test_stray_and_future_files_are_ignored` - `notes.md`, `.DS_Store`, `2026-13-01-weekly.md`, `2027-01-01-weekly.md`, `2026-12-02-weekly.md` → the same as weekly due from Dec 2.
  - `test_main_never_fails` - run the script with `MONEYPENNY_REVIEWS_DIR` pointing at a file (not a folder) via `subprocess` → exit 0, empty stdout.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest -q tests/unit/test_claude_hooks.py` - Expected: the new tests FAIL (no script).
- [ ] **Step 3: Implement** `review-due.py`: parse names with one regex `^(\d{4}-\d{2}-\d{2})-(weekly|monthly)(-partial)?\.md$`, `date.fromisoformat` (skip invalid dates and dates after today). One line, e.g. `Regular review: the weekly is due (last full review Dec 2, 7 days ago; a partial one Dec 8). The monthly is due Dec 25. Run /product-review (or /product-review monthly).` - wording is the builder's, keeping the facts the tests check.
- [ ] **Step 4: Run** the tests - Expected: PASS. Then `python3 .claude/hooks/review-due.py` with no folder → no output.
- [ ] **Step 5:** `settings.json` entry; `AGENTS.md` rule (in a session with Jiri: one line at the start of the first reply when the context says a review is due, then the task; if he defers, not again that session; autonomous and scheduled runs ignore it). Create the folder on this Mac once: `mkdir -p ~/.local/share/moneypenny/reviews` (outside the repo).

### Task 2: The sign-in failure line

**Files:**
- Modify: `src/api/routes/auth.py:56-68` (`google_auth`)
- Test: `tests/integration/test_routes_auth.py` (beside `test_invalid_token` / `test_email_not_allowed`, with `caplog`)

**Interfaces:**
- Produces: log message `Sign-in failed` with `reason` ∈ {`token_invalid`, `not_allowed`}, `error` (the verification error, cut to 120 characters) for the first, `email_domain` for the second. It replaces the two existing warnings ("Google token verification failed", "Email not in whitelist").

- [ ] **Step 1: Write the failing tests:**
  - `test_invalid_token_logs_a_sign_in_failure` - two posts of a bad token → exactly two `Sign-in failed` records, `reason == "token_invalid"`, and no record contains an `@`.
  - `test_refused_account_logs_its_domain_only` - `unauthorized@example.com` → one record, `reason == "not_allowed"`, `email_domain == "example.com"`, `"unauthorized"` in no record.
- [ ] **Step 2: Run** them - Expected: FAIL (the old messages).
- [ ] **Step 3: Implement** the two log calls.
- [ ] **Step 4: Run** `tests/integration/test_routes_auth.py` - Expected: PASS.

### Task 3: The review doc and command

**Files:**
- Modify: `docs/regular-review.md` (cadence paragraph, report folder, the new items), `.claude/commands/product-review.md` (steps 3 and a new step 6), `TODO.md`

No code; each new item names where its number comes from and what is a finding. Check each command once here, read-only, before writing it into the doc (and print no key):

- [ ] **Step 1: Report folder** - doc: where reports live, the four names, partial = no production access, partial doesn't reset the clock, the session-start prompt. Command step 3: read the newest report in the folder (none: say so and use the doc's baselines). New step 6: save the report there (`-partial` when production was not read); it never goes in git.
- [ ] **Step 2: Section 1, sign-in and push** - `Sign-in failed` per day by `reason`, repeats by `email_domain` across days; push: "Push send failed unexpectedly" and "Push subscription deleted" per user, and users with active scheduled items or standing jobs but no `push_subscriptions` row (write the query from the schema in `src/db/models/push.py` and `scheduled_items.py`).
- [ ] **Step 3: Section 3, spend outside the app** - eval `cost_usd` over the window from `evals/history.jsonl` (biggest runs); Claude Code tokens on this repo's checkouts from the local session logs, priced at API rates (`npx ccusage@latest` with a project filter, or a short script over `~/.claude/projects/*ai-chatbot*` - pick the one that works when you try it), against the app's ~$200 a month.
- [ ] **Step 4: Section 6, provider changes and security** - model lists from each configured provider's API against `Config.MODELS` (new models in the families we use, deprecations, shutdown dates); price and deprecation pages by web search against `MODEL_PRICING_CHANGES`; a finding proposes an `make eval-ab` comparison with its cost, never runs it. Security: `make audit`, open Dependabot security alerts and their age (`gh api repos/{owner}/{repo}/dependabot/alerts?state=open`), security PRs open over a week.
- [ ] **Step 5: TODO** - `Re-measure the review prompt (~Jan 9 2027)`: reports in the folder since Dec 9 against the cadence (weekly 4-5, monthly 1), partial share, and ask Jiri whether the prompt annoyed.

### Task 4: Gate and ship

- [ ] **Step 1:** `make lint`, then `E2E_PORT=8024 make test-all` under `caffeinate -dims` (the repo's commit gate) - Expected: both exit 0.
- [ ] **Step 2: Commit** by path: `feat(review): a session-start prompt for the regular review, private reports, new checks`; push; watch CI and prune a failed run once its cause is fixed. No deploy needed for the hook; the sign-in line ships with the next deploy (hand over the command).
- [ ] **Step 3:** Start a fresh `claude` session in the repo and confirm the line appears ("no regular review recorded yet"), then offer the first review.
