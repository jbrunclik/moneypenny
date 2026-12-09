# Regular review: a prompt to run it, a place for its reports, the missing checks - design

Dec 9 2026. Status: for Jiri's approval (builder check done).

## Why

Moneypenny is used daily and changed mostly by agents, so quality and cost
drift unless someone looks on a schedule. The regular review
([docs/regular-review.md](../../regular-review.md), run with `/product-review`)
already covers errors, agents, cost, answer quality (now with answer
feedback), code health and dependencies, at a weekly (sections 1-4) and
monthly (all) cadence. It doesn't run on that cadence: one full review
(Oct 25 2026) and ad-hoc re-measures since. Nothing prompts it, and no
report is kept, so each review has to ask for the last one to show trends.

Jiri wants the review holistic and wants to be prompted to run it, in Claude
Code (where it can be run), not on the phone.

## Goals

1. When a review is due, a Claude Code session in this repo says so at its
   start, once, briefly, with how overdue it is. Nothing when none is due.
2. Every review saves its report where the next review and the prompt can
   find it, outside the public repo.
3. The checklist gains what it misses (Jiri's picks, Dec 9 2026):
   - eval spend (Claude Code usage dropped, Jiri, Dec 9 2026);
   - provider changes: price changes, deprecations and newly available models;
   - security: `make audit` and how long Dependabot security alerts stay open;
   - sign-in, push and other app telemetry (front-end errors are already in
     section 1).

## Non-goals and anti-goals

- No automatic run: the review needs Jiri's consent for read-only production
  access each session, and it costs tokens. The prompt only says it is due.
- No phone push, no Moneypenny feature, no production change.
- No production host health (disk, memory, backups) - Jiri left it out.
- Anti-goal: a nag. The line appears at session start only when due, and the
  agent mentions it once and drops it if Jiri says later.
- Anti-goal: anything about the family's usage in the public repo. Reports
  hold per-person numbers; they never go in git.
- Not now: a collector script for the mechanical numbers (option 3 below) -
  only if the review turns out slow or its numbers wobble.

## Approaches (Jiri picked 1, Dec 9 2026)

1. **Extend the one review** - new checks as sections of
   `docs/regular-review.md`, `/product-review` stays the one command; add the
   session-start prompt and the report folder. One report, one trend line,
   fewest parts; the agent derives every number by hand. **Picked.**
2. Separate review skills per area under an umbrella command - one area can
   run alone, but more files to keep in step and the parts drift; nobody
   asked to run one area alone.
3. Option 1 plus a collector script for the numbers that need no judgment
   (Dependabot and audit counts, provider model lists, eval spend, CI times).
   Faster and steadier; one more thing to maintain. Deferred.

## Design

### The report folder

- One Markdown file per review: `YYYY-MM-DD-weekly.md` or
  `YYYY-MM-DD-monthly.md`, the report template from the review doc.
- Where: `$MONEYPENNY_REVIEWS_DIR` if set, else
  `~/.local/share/moneypenny/reviews/` - outside every checkout, so all
  worktrees and sessions share it and git never sees it. (My call: a fixed
  per-user path, not the Claude memory folder, which belongs to Claude and is
  keyed by checkout path.)
- `/product-review` step 3 (compare) reads the newest report there instead of
  asking; a new step writes the report there at the end. The tracked docs name
  only the variable and the default, nothing machine-specific.
- First run: no report yet - the review says "no previous report" and uses the
  Oct 25 2026 baseline numbers it can find in the docs.
- **A partial review** (no production access that session, so no journal or
  database numbers) saves `YYYY-MM-DD-weekly-partial.md` (or `-monthly-partial`).
  It is a report the next review can compare with, but it does not reset the
  clock: the journal keeps only a few days, so the prompt stays on until a full
  review runs. (My call, from the builder check.)

### The prompt

- A `SessionStart` hook in the tracked `.claude/settings.json`, a small script
  in `.claude/hooks/` (Python 3 standard library, like `guard-git.py`).
- **Only on Jiri's machine** (my call, from the builder check): the hook is
  silent when the report folder does not exist - another contributor's clone,
  a cloud or CI session. Setup creates the folder once on Jiri's Mac, so the
  first session there says no review is recorded yet.
- It reads the report folder's file names (no contents), and prints for the
  session's context:
  - weekly due when the newest report of either kind is 7+ days old;
  - monthly due when the newest monthly report is 30+ days old;
  - no report at all: "no regular review recorded yet";
  - nothing at all when neither is due.
  Example: `Regular review: the weekly is due (last Dec 2, 7 days ago); the monthly is due Dec 25. Run /product-review (monthly: /product-review monthly).`
- A monthly report counts as a weekly too. Dates are local dates.
- The agent's reaction is a rule in `AGENTS.md`: in a session with Jiri,
  mention a due review in one line at the start of the first reply, then do
  what was asked; if Jiri defers it, don't raise it again that session.
  Autonomous and scheduled runs (overnight churn, `claude -p`) ignore it.
- Partial reports don't count for "due"; the line says when the last full one
  was ("last full review Dec 2; a partial one Dec 5").
- The thresholds (7 and 30 days) live as named constants in the script.

### New checklist items

Added to `docs/regular-review.md` (sections as noted; each with where the
number comes from and what counts as a finding):

- **Eval spend** (section 3): `cost_usd` summed from `evals/history.jsonl`
  over the window, with the biggest runs. (Claude Code usage is out - Jiri,
  Dec 9 2026: only eval spend matters.)
- **Provider changes** (new part of section 6, monthly; also weekly while a
  trial runs):
  - the models each configured provider offers now (Gemini's model list API,
    the OpenAI deployment's model list) against `Config.MODELS` - new ones in
    the families we use, ones marked deprecated or with a shutdown date;
  - the providers' price and deprecation pages, checked by web search, against
    `MODEL_PRICING_CHANGES` and the pricing table;
  - a finding is a model we use with a shutdown date, a price change not in
    the table, or a new model worth an eval comparison (propose the
    `make eval-ab` run with its estimated cost; don't run it).
  - Keys are read from the environment as the app does and never printed.
- **Security** (section 6, monthly; weekly for open alerts): `make audit`
  results, open Dependabot security alerts and their age (`gh api` on the
  repo's alerts), and security PRs open over a week.
- **Sign-in and push** (section 1, weekly):
  - sign-in: failed sign-ins per day by reason at the sign-in endpoint (needs
    a new log line - below), and failures that repeat on several days. Both
    failures come before the account lookup, so the person is never known: a
    refused account is reported by email domain only (the email never goes in
    a log).
    Expired or missing tokens on ordinary requests are not sign-in failures -
    they are session expiry, already logged, and too noisy to count here.
  - push: "Push send failed unexpectedly", subscriptions deleted (gone
    endpoints) per user, and **users who have something to push but no
    subscription** - a scheduled item, reminder or agent that delivers by push
    while the user has no `push_subscriptions` row: a phone that silently
    stopped getting reminders. (My call, from the builder check: the server has
    no per-user "push on" flag, and this definition needs a query only.)

### Instrumentation (A8)

- A structured log line for a failed sign-in at the sign-in endpoint
  (`src/api/routes/auth.py`): `Sign-in failed` with `reason` (token
  verification failed, not on the allowed list), the verification error's
  head for the first and `email_domain` for the second - never the email.
  (No `user_id`: both failures come before the account lookup.) It replaces the endpoint's existing warning lines for the same cases,
  so each failure logs once.
- Push already logs sends that fail and gone subscriptions; if the "push on but
  no live subscription" count needs a query only, no new line.

### TODO and docs

- TODO: a re-measure ~Jan 9 2027 - were the reviews run on the cadence (count
  the reports), and did the prompt annoy (ask Jiri)?
- `docs/regular-review.md`: the report folder, the new items; the cadence
  paragraph mentions the session-start prompt.
- No announcement: nothing family-visible.

## Left to the builder

- The exact wording of the session-start line and the AGENTS.md rule.
- How Claude Code usage is read and priced.
- Which provider API calls list models, and how the OpenAI deployment's list
  is reached with the app's existing configuration.
- Tests for the hook script (thresholds, no folder, only monthly reports,
  future-dated files), in the repo's test style.
