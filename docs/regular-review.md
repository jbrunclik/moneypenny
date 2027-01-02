# Regular Review

Moneypenny is used every day and changed mostly by agents. Nobody watches it
continuously, so problems surface only when someone looks: an error every
phone hits, an agent failing nightly, a cost creeping up, a baseline growing
again. The regular review is that look: a fixed checklist, run by an agent
(`/product-review`) and read by the maintainer.

**Cadence:** weekly (the quick pass, sections 1-4), monthly (all of it).
A Claude Code session in this repo says at its start when one is due (the
`SessionStart` hook `.claude/hooks/review-due.py`, from the reports below).
**Output:** a short dated report, most important finding first, each with a
proposed action: a fix to make now, a TODO entry, or "no action, here's why".
The review itself changes nothing in production and edits nothing but
`TODO.md`; fixes follow as their own work, after the maintainer agrees.

## Reports

Each review saves its report (the template at the end) as one file in
`$MONEYPENNY_REVIEWS_DIR`, else `~/.local/share/moneypenny/reviews/` - outside
every checkout, so all worktrees share it and it never goes in git (reports
hold per-person numbers; the repo is public).

- Names: `YYYY-MM-DD-weekly.md`, `YYYY-MM-DD-monthly.md`; a review that could
  not read production that session (no consent) adds `-partial`
  (`YYYY-MM-DD-weekly-partial.md`).
- The next review compares against the newest report there.
- Due: the weekly 7 days after the newest full report of either kind, the
  monthly 30 days after the newest full monthly. A partial report does not
  reset the clock - the journal keeps only a few days, so the prompt stays on
  until a full review runs.
- The folder exists only on the maintainer's machine; without it the hook is
  silent.

## Rules for the reviewer

- **Measure, don't guess.** Every finding cites a number from the data below
  (count, rate, trend) - code reading alone picked the wrong target before.
- **Production is read-only.** Logs and the database are read on the production
  host over SSH only with the maintainer's consent for that session; open the
  database read-only (`sqlite3 -readonly`, or `mode=ro` from Python).
- **Privacy.** Report names and numbers, never a conversation's content.
  Error messages and log excerpts can quote content: cut them to a line.
- **Compare with last time.** A number means little alone; the previous
  report (the newest in [Reports](#reports)) (or the last 7 vs. the previous 30 days) gives the trend.
- **Public repo.** The report and any TODO entry say "the production host",
  never its name or address.

## 1. Errors users hit

- **Browser errors** - the admin page's "Browser errors" section, or the
  `client_errors` table: new fingerprints since last time, anything seen by
  more than one person, anything on the current build. Each needs a cause or
  a TODO entry. See [Browser errors](features/admin.md#browser-errors).
  Connection noise (`[messaging] Streaming failed: Fetch is aborted`,
  `Failed to send message: Network error`) is expected on phones; compare its
  `count` per `app_version` against the last review and look into it only if
  it grows faster than usage. Baseline (Nov 17 2026, 14 days, ~90 user messages
  a day): `Load failed` 60, `Fetch is aborted` 46 (~2 a day, all iPhone),
  `Failed to send message: Network error` 42 (~3 a day on the current build),
  `Stream read timed out` 26, `signal is aborted without reason` 19 - steady
  per-day rates spread over builds, no growth: phone backgrounding and networks. A timeout followed by "Message already received"
  at a deploy is the retry hitting the duplicate guard, which is harmless.
  `The upload stopped moving` is a stalled file upload (30 s without progress,
  since Dec 27 2026): a rise means the limit is too tight or uploads break.
- **Layout checks** - the admin page's "Layout checks" section: a check the
  deployed build fails and the build before it didn't is an iOS layout
  regression. See [Layout checks](ui/mobile-and-pwa.md#layout-checks-field-telemetry).
- **Sign-in** (from Dec 9 2026) - `Sign-in failed` lines per day by `reason`
  (`token_invalid`, `not_allowed`); `not_allowed` repeats by `email_domain`
  across days. The person is never known at this step and the email is never
  logged. Expired tokens on ordinary requests are session expiry, not counted
  here.
- **Push** - "Push send failed unexpectedly" and "Push subscription deleted"
  (a gone phone) per user, and people with something to push but no phone
  subscribed - a reminder that silently stopped reaching them:
  `SELECT user_id, COUNT(*) FROM scheduled_items WHERE status IN ('active', 'running')
  AND user_id NOT IN (SELECT user_id FROM push_subscriptions)
  AND conversation_id IN (SELECT id FROM conversations WHERE deleted_at IS NULL
  AND COALESCE(archived, 0) = 0) GROUP BY user_id` (standing jobs included; items
  in a deleted or archived chat never run, so they don't count).
  Anyone listed is a finding (they may have turned notifications off - ask).
- **Server errors** - `ERROR` lines in the app's journal over the window,
  grouped by logger and message. The journal keeps only a few days, so the
  weekly cadence matters; anything recurring goes in the report.
- **Failed turns** - assistant messages with a `stop_reason` other than a
  normal finish, and turns with `tool_errors > 0` in `message_costs` (the
  admin page shows the rate). A rising rate or one tool dominating is a
  finding.
  From Dec 18 2026 the rate also counts failed code runs (nonzero exit),
  memory and document batches with nothing applied and unknown skills, so
  expect a step up then. What to check: after a failed `execute_code`, did
  the next round change the code ("Code execution failed" followed by
  "Code execution succeeded" in the same turn), or did the reply carry on as
  if it worked? Baseline Nov 18 - Dec 18: 13 of 138 runs failed, 5 memory
  patches refused.
- **PDF check** (from Dec 18 2026; [code-execution.md](features/code-execution.md)) -
  "PDF check" lines: how many PDFs had problems (`with_problems`), and in
  those turns whether a later run fixed them ("PDF check" with 0 problems
  after one with problems) or the reply went out anyway. "PDF check could not
  run" in numbers means the script itself needs a look. Baseline: 58 PDFs made
  Nov 18 - Dec 18, unchecked.
- **Artifact check** (from Dec 18 2026; [artifacts.md](features/artifacts.md#the-check-after-a-save-dec-2026)) -
  "Artifact check" lines: share with `errors` or `dead_tabs`, whether the next
  save in that turn came back clean, and `ms` (p50/p95; above ~3 s it slows
  replies). Read a few flagged pages: a dead tab that works by hand is a false
  alarm to fix in the probe. Baseline: 15 of 64 artifacts had scripts
  Nov 18 - Dec 18, unchecked.
- Model-call retries (from Nov 15 2026; [agent-graph.md](architecture/agent-graph.md#chat-node-and-transient-error-retries)):
  "Transient error, retrying" by error head (500/504/timeouts now retry) and "Model call
  failed after streaming text, not retried" - the latter are turns the user saw fail
  mid-reply; many of them argue for resuming the stream instead. From Dec 16 2026 also
  "Turn cut off mid-answer - keeping partial content" by `marker` (an error, a timeout, an
  overloaded provider): the replies saved half-written. Fewer of these than of the
  "not retried" line means partial text is being lost again.
- Model fallbacks (from Nov 26 2026; [agent-graph.md](architecture/agent-graph.md#chat-node-and-transient-error-retries)):
  "Model unavailable, falling back" per day by `model` and `reason`, and replies with
  `messages.model_fallback` set. A model falling back on most days, or turns that still
  hit "Chat stream timed out", is a finding; so is a Retry right after a fallback note
  that falls back again (the model was still down).

## 2. Agents and integrations

- Failed runs per job over the window (admin page "Agents"; `job_runs` with
  `status = 'failed'`, grouped by `item_id`); a job failing on every run is
  broken, not flaky.
- Runs waiting on their card (`proposals` with `origin = 'run'` and `state =
  'pending'`, by `job_id`), and run cards that expired unanswered (`state =
  'expired'`): an agent whose cards expire is asking for something nobody wants.
- Proposal cards (`proposals`, counts only; [proposals.md](features/proposals.md)): per
  `kind` the share approved / declined / expired / failed, `resolved_by` button vs typed,
  median seconds to an answer. Many expired = people answer in words the typed alias
  misses (look at nothing, only the counts - then widen the word list); many failed =
  apply refusals worth fixing at the source. "Typed answer fits several cards"
  lines (from Dec 17 2026): often = replies offer too much at once.
- Saves (from Dec 17 2026): any "Reply saved, but a follow-up step failed" line
  (`step`) is a lost cost row, title or card link; any "Error saving stream
  message to DB" is a lost reply.
- Planner time blocks (from Dec 2026; [planner.md](features/planner.md#time-blocks)):
  "Time blocks proposed" against "Time blocks reserved" (`reserved`, `failed`) and the
  `time_blocks` cards by state; "Time block edited" lines (often = the proposed lengths are off); "Time blocks refused" (`problems`) often = the model
  misreads the free time; "Time blocks stale" = the day changed before the yes. `moved` and `released` on both lines = plans being repaired; "Next week read" = weekly plans. "Event
  owner set" counts use of the shared-event owner, `usual` the defaults.
- Program self-tuning (from Nov 2026; [ui-composer.md](features/ui-composer.md#self-tuning)):
  "Setup suggestion resolved" per `source` (card / review) and `outcome` - a low
  accepted share means suggestions miss; "Setup change refused" by `reason` (many
  refusals for missing evidence mean the coach proposes on hunches); "Setup review"
  lines with `suggestions` 0 vs more and their `cost_usd`.
- Instructions self-tuning (from Nov 2026; [memory-and-context.md](features/memory-and-context.md#self-tuning)):
  "Instructions suggestion resolved" per `source` (card / review), `outcome` and
  `target` (instructions / memory / move) - a low accepted share means the
  suggestions miss; "Instructions change refused" by `reason` (evidence refusals
  = proposing on hunches); "Instructions review" with `suggestions` 0 vs more and
  `cost_usd` ("Instructions review unreadable" / "Setup review unreadable" should
  be rare; often = the structured output needs attention); from the DB (counts only) the `custom_instructions` length
  distribution against the 8000 limit, and how `custom_instructions` cards end.
- Run continuations and capped runs (from Nov 15 2026;
  [agents.md](features/agents.md)): "Run resumed after cards" per week and its
  `waited_s` (about a minute is expected); "Run continuation held" (logged about
  hourly, with `waited_s`) repeating for one item means a card or budget blocks it; "Run budget capped by the scheduler
  pass" `budget_s` against turns with `stopped_by = 'time'` from the scheduler -
  a run stopped on time where it used to be killed.
- Long calendar lists (from Jan 2 2027): "Calendar list compacted" lines, `chars_after`,
  and whether a question about notes or guests was followed by `get_event`.
- Integration tokens that expired (Calendar, Garmin, Todoist "disconnected"
  results in the journal) - the person may not know.
- Cache use per model call (from Nov 15 2026; `message_costs.turn_timing` `calls`,
  one entry per call: `input`, `cached`, `output`, `ms`, `prefix`, `gap_s`,
  `same_user`): the cached share by `gap_s` bucket (<1 min, 1-5, 5-15, 15-60, >60
  min) - where Gemini's implicit cache stops paying; the share of first calls cached
  thanks to another user (`same_user` false) - what per-user tool sets would lose;
  first call vs later rounds. Decided Nov 23 2026: per-user tool sets yes, keeping
  the prefix warm no ([cost-tracking.md](features/cost-tracking.md#cache-levers-decided-nov-23-2026)).
  Since then first-call input per user should sit lower for users missing an
  integration; a falling cached share on first calls means the split costs more than
  the week's numbers said.
- Condensed memories (from Nov 15 2026; [memory-and-context.md](features/memory-and-context.md)):
  the share of chat turns with `turn_timing.memory_fetches` > 0 (they pay off while
  under ~1 in 4; an extra round costs ~$0.018), "Memory summaries written" per day,
  and memories still without a summary over 150 characters (should be ~0 after a
  pass).
- Memory end dates and undo (from Nov 17 2026; [memory-and-context.md](features/memory-and-context.md#end-dates-and-the-previous-text-nov-17-2026)):
  "Memory added via tool" / "Memory updated via tool" lines with a `valid_until`
  against all of them, "Memories expired" per night, and "Memory previous text
  restored" lines. Many restores mean writes lose details - read which writer
  (defrag, review, agent) changed those memories last.
- Document memory (from Nov 24 2026; [memory-and-context.md](features/memory-and-context.md#saved-documents-document-memory)):
  "Document saved" against "Document opened" lines per `user_id`, and
  `user_documents` rows (`deleted_at IS NULL`) saved over 30 days ago with
  `last_opened_at` NULL - a library nobody opens costs a list line every turn for
  nothing. "Document operation rejected" by `user_id`, `action` and `reason` (many cap or
  injection rejections are worth reading), "Documents expired" / "Documents purged"
  per night, and `SUM(size_bytes)` per user against the 200 MB
  `DOCUMENTS_MAX_TOTAL_BYTES`.
- Topic notes (from Dec 23 2026; [topic-notes.md](features/topic-notes.md)): "Note
  written" by `user_id` and `action` (many creates and no patch or decide means notes
  are piling up per chat instead of per topic), "Note opened" with `other_chat` true
  (a note that helped a later chat is the point of the feature), "Notes searched" with
  `results` 0, "Note operation rejected" by `reason`. "Note hint" lines: the share
  `shown`, how many of those were followed by "Note opened" in the same request, and
  "Note hint timed out". "Note reminder" lines against the chats that then have a "Note
  written" (many reminders and no update: the line does not work; it costs ~100 tokens a
  turn). `messages.topic_notes` with `created` per user and week, and how many of those
  notes the user deleted (`user_notes.deleted_at`): saving unasked must not be noise.
  "Note operation rejected" with "is close to this": how many became an update. Notes
  never opened 60 days on (`user_notes.last_opened_at`).
- Projects (from Nov 25 2026; [projects.md](features/projects.md)): projects per user
  and how many are shared (`projects`, `project_members`), chats per project
  (`conversations.project_id`), and the share of each user's new chats started in a
  project. "Project memory write" lines per project and `author`, "Project context"
  `chars` per turn (a growing section is a per-turn cost), "Project tool" by `op` and
  `result`. **Privacy:** read a sample of shared projects' memories
  (`user_memories` with `project_id` of a project with 2+ members) for personal facts
  that leaked (health, relationships, money) - any is a finding. Jana's copywriting
  chats: compare the length of the first user message in her client chats before and
  after projects (re-explaining should drop).
- Flex memory defrag (from Nov 17 2026; [cost-tracking.md](features/cost-tracking.md#flex-tier-nov-17-2026)):
  `side_costs` `memory_defrag` rows by `service_tier` ('flex' or NULL = fell back
  to standard) and "Flex call fell back" by `reason` - mostly fallbacks means Flex
  saves nothing. The memory review runs on standard since Dec 11 2026: its
  "Memory review pass" `model_ms` should now be seconds, not minutes.
- Side costs (from Nov 15 2026; [cost-tracking.md](features/cost-tracking.md)):
  `side_costs` per `feature` and `model` per week (sum of `cost_usd`, count) next to
  the chat turns' total; the nightly `memory_defrag` on Carbon from Dec 1 2026 (its
  price rises). `ai_assist` cost per call should sit well under its pre-Nov 16
  2026 level (low thinking since then); the two reviews run at high on purpose
  (cost-tracking.md, "Thinking level").
- Lost turns (from Nov 27 2026; [cost-tracking.md](features/cost-tracking.md#side-calls-side_costs-from-nov-15-2026)):
  `side_costs` `lost_turn` rows per week (count, `cost_usd`) and the "Turn lost
  its usage" lines - billed calls of turns that crashed or timed out. More than a
  few a week means failures are costing real money; find which error ends them.
  The same for scheduled runs (from Jan 2 2027): `message_costs` rows whose
  `message_id` starts `unfinished:` (paused for an approval, or failed).
- Sends at once (from Jan 2 2027; [chat-and-streaming.md](features/chat-and-streaming.md#chat-turn-lifecycle)):
  "Send waited for another send's turn to start" lines. Expected near zero (2 pairs
  within 3 s in 60 days); `claimed` false means a start took over 5 s: find what was slow.
- Web reading (from Nov 15 2026; [agent-tools.md](features/agent-tools.md#tool-security)):
  the share of research page fetches that fail ("research completed"
  `fetch_failures` against `fetched_ok`; baseline 27%, 937 of 3,475 in the 30 days to
  Nov 15 2026), and "Page read via fallback" per week by `status` and `host` with the
  summed `cost_usd` (Exa extract spend; the fallback stops at 90% of Exa's quota).
  Hosts that keep failing there are candidates for their own reader.
- Rouvy (from Nov 15 2026; [rouvy.md](features/rouvy.md)): "Rouvy request via browser"
  count, `status` and median `elapsed_ms` (the in-page fetch Cloudflare lets
  through), against "Rouvy request met the Cloudflare challenge" and "Rouvy browser
  request failed" - any of those two means the user saw "Rouvy is blocking".

## 3. Cost and speed

- **Eval spend** (from Dec 9 2026), against the app's own spend (~$200 a
  month): `cost_usd` summed over the window from `evals/history.jsonl` (`at`
  is the run time), with the three biggest runs and what they ran.
- Spend per day and per feature against the previous period (admin page
  "Spend"); any day past `SPEND_WARNING_DAILY_USD`; the share of spend in
  deleted chats.
- Model mix: a cheaper model doing well enough is a saving to propose.
- Tool-result budget (from Dec 9 2026; [agent-graph.md](architecture/agent-graph.md)):
  "Aged oversized tool result" / "Aged multimodal tool result" lines by `tool`
  against the 7 days before (Dec 2-9: research 42, web_search 33, garmin_connect 26,
  search_conversations 24, search_memory 12, retrieve_file 9 multimodal), and input
  tokens per turn in `message_costs` - fewer cuts with a clear rise in input tokens
  means `AGENT_TOOL_RESULTS_BUDGET_CHARS` is too high; answers that still say a
  result was cut or partial mean it is too low. Compare turns of one model with the
  same number of tool rounds (baseline in agent-graph.md, Dec 16 2026).
- Garmin sessions (from Dec 9 2026; [garmin.md](features/garmin.md)): `POST
  /auth/garmin/connect` requests per user, "Failed to create Garmin client from
  tokens" and "Garmin token invalid" - all near 0 (0 in Dec 10-16 2026); more means
  a refresh is not being saved again. Many "Garmin refresh not saved: token changed"
  means sessions are fighting.
- Todoist `add_tasks` / `list_completed` (from Nov 19 2026; [todoist.md](features/todoist.md#task-actions)):
  "todoist called" lines by `action`, `add_tasks` `task_count`, and turns that
  still chained 3+ `add_task` calls - a multi-task request should be one call.
- Garmin `get_trend` (from Nov 19 2026; [garmin.md](features/garmin.md#trends-nov-19-2026)):
  "garmin_connect called" lines by `action`/`metric`; sports turns that still
  chain 3+ single-day reads should be rare.
- Garmin ride blocks (from Dec 21 2026; [garmin.md](features/garmin.md#ride-blocks-dec-21-2026)):
  "Garmin activity blocks" lines by `mode` (auto / segments), with `blocks`,
  `chars` and `elapsed_ms`. Expected: a few calls a week from cycling chats, 2-4k
  `chars`, well under the Garmin timeout. Many `segments` calls right after an
  `auto` one for the same ride mean the detection misses blocks (check
  `BLOCK_MIN_STEP_W`); `blocks` near 40 means variable rides are being cut too finely.
- Browser `press` / `select` / `download` (from Nov 19 2026; [agent-tools.md](features/agent-tools.md#keys-dropdowns-and-downloads-nov-19-2026)):
  "Browser downloaded a file" lines and sizes, and "Browser action failed" by
  action - a new action failing more than click/type is a selector or timing gap.
- Weather tool (from Nov 19 2026; [location.md](features/location.md#weather)):
  "Weather fetched" lines per week by `location_kind`, `get_weather` errors in
  `message_costs.tool_errors`, and weather turns that still ran `web_search`
  (both in `tools_used`) - a weather turn should need one round.
- Gemini 4 Neon (from Nov 19 2026, admin-only, `medium` thinking): cost per
  turn and output tokens (thinking included) in `message_costs` per model,
  Neon against Hydrogen and Carbon. Turns that cost about as much as Carbon's
  mean the thinking level needs another look; a clear saving on equal answers
  makes the case for opening it to the family.
- Gemini 4 Helium as Fast (from Dec 18 2026; [model-providers.md](features/model-providers.md#fast-on-gemini-4-helium-dec-18-2026)):
  cost per turn, output tokens and p50 / p90 `duration_ms` in `message_costs`
  per model and gate level (`json_extract(turn_timing, '$.thinking')`),
  Helium against Hydrogen's last four weeks. Smoke evals had Helium ~12%
  dearer, all of it on `high` turns: if production agrees, cap those turns
  at `medium` on Helium. Fallbacks, stops and thumbs down should not rise.
- Implicit cache hit rate (from Nov 2026, Gemini 4 has no explicit cache):
  `SUM(cached_input_tokens) / SUM(input_tokens)` in `message_costs` per model.
  Chats send the static prompt + tools as a stable prefix
  (`_static_prefix_profile` in `agent.py`), so a falling ratio means something
  volatile moved into that prefix.
- Response time: median and 95th percentile (admin page "Replies"); a
  slower p95 usually means a tool or the model provider, so name which.
- Where reply time goes (from Nov 15 2026; `message_costs.turn_timing`, JSON): median
  and p90 of `json_extract(turn_timing, '$.first_token_ms')` for streamed turns, and of
  `gate_ms`, `lookup_ms` (when `gate_lookup`), `model_ms` and `model_calls`, split by
  `thinking`; the gate's early start saves `gate_call_ms - gate_ms` (from Nov 16 2026:
  median and the share of turns where it saves over 0.3 s); `finish_reason` other than `stop`/`tool_call` (`length`, `content_filter`, `refusal`; the normalized reason on both providers since Dec 9 2026, `STOP` in older lines) is a finding - those replies also carry a "cut this reply off" note and log `Reply cut short by the provider`. Also count `Content-filtered message recorded` (a blocked message; later turns send a placeholder), "Briefing prefetched" with `errors` > 0 (a briefing source that could not be read) and `Memory review pass failed` (a pass retried; a chat failing every pass is a finding).
  `max_silence_ms` (from Nov 15 2026; streamed turns only): the longest stretch inside a
  model call with no chunk - it includes the model's thinking before its first thought
  summary, so judge outliers against `thinking`; silences far beyond the healthy turns'
  p99 are stalls. The title and streaming-off items in TODO.md are judged against these.
- Title calls (from Nov 15 2026; "Conversation title generated" journal lines): median
  and p90 `elapsed_ms` (a new chat's `done` waits for it; Flash-Lite took ~0.6 s) and
  the share with `ok` false.
- Backup sizes: the nightly `Backup compressed` journal lines for chatbot.db
  (`plain_size_bytes`, `compressed_size_bytes`, `ratio`; 283 -> 160 MB, 0.57 on
  Nov 17 2026) and `Backup completed` for files.db (kept plain: it compressed
  to 0.97). The lines reach the journal only since Nov 17 2026 (the script did
  not set up logging). A ratio creeping towards 1, or sizes growing much faster
  than usage, is a finding; a `Backup compression failed` line means that
  night's copy stayed uncompressed. At most 3 copies per database, within 24 h.
- Web-search quotas (admin page "Web search"): a provider exhausted early in
  the period, or search falling back to the free provider. From Dec 9 2026: a
  `Last search provider running low` line should come before any `Web search
  degraded`; the share of `web_search called` lines with `freshness` or `czech`
  set (near 0 freshness: the model ignores the parameter).
- Memory end dates (from Dec 9 2026): the share of memories added that period
  with a `valid_until` (`user_memories`, `Memory review applied` lines) - it was 0.
- Turn budgets (from Nov 2026): the `Turn budget stop` journal lines and
  `message_costs.stopped_by` - the share of turns stopped and by which limit
  (cost, time, rounds, loop), and p90 turn cost and time. A limit that stops
  good turns, or one that never fires, is a value to retune in `src/config.py`.
  `context_cost_usd` on those lines (from Dec 17 2026) is what reading the
  conversation cost; it does not count against the limit.
  "Scheduled item over budget" lines (`item_id`, `kind`, `budget_usd`): any
  means a job or light item spent `UNATTENDED_DAILY_BUDGET_USD` (or its own
  budget) in a day - read what it ran before raising anything.
  "Scheduled item stopped after failures" lines by `error`: the same error on
  several items is a tool or integration to fix, not the items.
  "Turn final answer retried without tools" counts final rounds that only asked
  for tools (since Nov 11 2026 they get one retry on a model with no tools); a
  stopped reply that still ends in "I stopped before finishing" means the retry
  came back empty too - look at which job or chat it was.

- Model providers (from Dec 2026; [model-providers.md](features/model-providers.md)):
  compare Gemini and OpenAI over the same kind of window (the switch flips
  everyone, so compare periods; note the flip time from the `Model provider
  switched` line). `message_costs.model` is the model that ran, so the
  provider is `CASE WHEN model LIKE 'gpt-%' THEN 'openai' ELSE 'gemini' END`:
  - cost per turn and turns: `SELECT <provider>, COUNT(*), AVG(cost_usd),
    SUM(cost_usd) FROM message_costs WHERE created_at >= ? GROUP BY 1`
    (side calls: the same on `side_costs`, by `feature`);
  - p50 / p90 `duration_ms` and `json_extract(turn_timing, '$.first_token_ms')`;
  - cached-input share `SUM(cached_input_tokens) * 1.0 / SUM(input_tokens)`;
  - stops (`stopped_by`), tool errors (`tool_errors` non-empty), and
    fallbacks (`messages.model_fallback` set) as shares of turns;
  - retries: `Transient error, retrying` journal lines per day;
    regenerations: `Regenerate replaced the reply` lines per turn (the client
    stopped truncating for them on Nov 19 2026);
  - grounding: the share of `Grounding check` lines with unsupported claims,
    and `Grounding check failed` lines (unchecked answers), by `provider` (from
    Dec 16 2026).
  The `Chat turn completed and saved` journal lines carry `model` and
  `provider` for joining journal-only numbers. A provider clearly dearer or
  slower for no better answers (and no complaints when the family is asked) is
  the finding; the re-measure dates are in TODO.md.

- Thinking levels (from Nov 13 2026): the "Chat turn completed and saved"
  journal lines' `thinking` (low / medium / high; absent = the model's own, a
  failed gate or no gate) - the split per day, and cost and `duration_ms` per
  level by joining `message_id` to `message_costs`. A level that takes most
  turns is a prompt to retune the gate prompt. Since Nov 26 2026 `high` is a
  verdict only (those turns run at the model's own, `medium` on Hydrogen):
  `high` turns still far dearer or slower than `medium` ones mean the deep
  level was set again, or Carbon chats dominate them. Baseline (Hydrogen chat turns Nov 27 - Dec 9 2026, deep level unset): `high` 82 turns at $0.115 against `medium` 194 at $0.080, from 2.46 tool rounds against 1.35 and a lookup on 49% against 24% - on turns without tools the two match (output p50 1,886 / 2,030 tokens, $0.055 / $0.056). Compare tool-free turns: a gap there means a deeper level.

## 4. Answer quality

- Answer feedback (from Dec 9 2026; [chat-and-streaming.md](features/chat-and-streaming.md#answer-feedback-dec-9-2026)):
  `message_feedback` rows (or `Answer feedback` lines with `action` set) per
  answered chat turn over the window (rows in chats now anonymous left out -
  join `conversations`, `anonymous_mode = 0`), by `model` (so provider) and `reason`,
  interactive turns and `job_run` apart, next to Regenerate per turn
  (`Regenerate replaced the reply` lines). Read the `other` notes in the database
  for causes; quote at most a line of any in the report. Near zero downs
  means unused, not perfect - ask the family before reading it as quality.
- App-sent messages (from Dec 16 2026; [action messages](features/deep-research-data.md#action-messages)):
  `messages.action` by `type` over the window, and `continue` per reply with
  `stopped_by` or a stop reason set. Many continues per cut-off reply means
  the turn budget is too tight; none means people don't see the button.
- Grounding verdict mix: the `Grounding check` journal lines
  (`verdict_counts`) or the `grounding` column on messages - the share of
  answers with unsupported claims, against the last review. "Contradicted
  claims checked again" lines (from Dec 17 2026): `confirmed` of `claims`, and
  `failed`; read the confirmed ones - a false one left means the prompt needs work.
- Deep research: runs, cost per run, runs stopped early (`research` column).
  Gap pass (from Nov 17 2026): "Deep research gap pass" lines against runs - how
  often it fires, its `reasons`, and `pages_after - pages_before` (near zero:
  the retries find nothing new, so drop it); "... skipped" lines mean the
  estimate leaves no room. "Deep research item reused" lines: retries that
  skipped the subagents an interrupted run had finished.
- Questions (step 5): "Question asked" lines per day against chat turns, and
  `question` cards by state and `resolved_by` - a card on many replies means
  it is being used as suggestion chips.
- Chat deletes (step 4): `chat_change` cards by state and `resolved_by`, and
  the "Chat change applied" lines' `failed` - do people approve them, and do
  stored calls fail (the item gone meanwhile)?
- Deep-research offers: the `deep_research` cards by state (started /
  declined / expired / superseded) and `resolved_by` (button vs typed) from
  `proposals`, and the "Deep research started" lines' edits - do people start
  what is offered, and does the next-message expiry close offers they wanted?
  The "Deep research reopened" lines by `reason`: many `retry` means runs
  are killed (deploys mid-run); many `regenerate` means reports disappoint.
- Artifact use (proactive wording from Nov 20 2026;
  [artifacts.md](features/artifacts.md#usage-and-the-proactive-wording-nov-20-2026)):
  new `artifacts` rows per week against chat user turns (2 in 649 on
  Nov 13-20, 12 in 432 on Nov 21-27) and per user, and replies over 1,500 characters that read as a
  comparison, a how-to or a buy list but carry no artifact. Also the other
  way: artifacts on a short answer, an opinion, or text meant to be copied.
- Drafts (Dec 17 2026): assistant messages containing "```draft" per week, and
  whether each held a text to send (an answer or a list in one is misuse);
  replies that delivered a post or email without one (the block gives it Copy draft).
- Texts from the user's material (Dec 17 2026): read ten first drafts against what they were
  given and count details that were not there, not just complaints; and user messages that ask
  whether something was in the source.
- "Is this right?" (Dec 17 2026): read five replies to a pupil checking their own
  working - the first wrong step only, or the whole solution again? And five
  requests for parts to build something: is a ready-made option named early?
- Saved workouts (Dec 17 2026): the "Garmin workout saved" lines - share with
  `stored_as_sent` false and what differed, `no_rest_after` above 0, and
  "Garmin workout saved but not read back".
- Artifact checklists: artifacts whose `state` has a non-empty `checklist`
  against all checklist artifacts, and the "Artifact read" lines with
  `checklist_items > 0` - do people tick items, and does the agent read them
  when asked what is left?
- Startup speed (Nov 16 2026): `client_boot_timings` - median and p90
  `ready_ms` by `standalone` x `viewport` (home-screen app vs tab, mobile vs
  desktop) over `hidden = 0` rows (a load backgrounded mid-start is flagged
  `hidden` and reports minutes), and which stage (`auth_ms` -> `data_ms` -> `route_ms`) grew.
  From Nov 30 2026 also `list_ms` (the chat list first drawn - on a phone,
  into the closed drawer) by `list_cached` (from the device copy) x device:
  baseline before the change, the list arrived with `data` at 567 / 946 ms
  (p50 / p90, home-screen app on mobile) and `data - auth` was 338 / 500 ms;
  after it (Dec 1-13 2026) `list_ms` was 190 / 315, `data - auth` 63 / 117
  and `ready_ms` 565 / 1,198, with 99-100% of lists from the device copy.
  A falling cached share means the device copy is being refused (token, user
  or version) more often than expected.
- Agent files (Nov 16 2026): "office text extracted" lines - any `error`
  (a real document that could not be read is a bug), the `truncated` share
  and `ms`; "Failed to prepare media for Gemini" with an `audio/` type; and
  "conversation file: found" by `role` (assistant = the agent reopened its
  own output).
- Agent safety (Nov 16 2026): "kv write refused" lines (any from a scheduled
  agent or a coach is a bug - it should write only its own namespace),
  `work_bytes` on the "Code execution" lines against the 256 MB `/work` cap,
  and "Sandbox kill exec failed" (a fork bomb forced `docker kill`).
- Past-chat search: the "Conversation search via tool" lines - the share with
  `results` 0 (no keyword hit; 11 of 12 before the Nov 16 2026 fallback), the
  `mode` mix (`any` = the fallback found what strict matching missed) and the
  median `ms`.
- When a change to the agent is pending or quality looks worse: `make eval`
  (costs money - report the cost; the Nov 18 2026 suite is estimated at
  ~$5-6 on Hydrogen, so run the affected cases with `--only` first).
- Eval suite health (from `evals/history.jsonl`, Nov 18 2026): the cost of
  the last full run and its `live_web_usd` share (canned web should keep it
  small - a rising share means a case went live or a live case grew), the
  `web` canned/live counts (13 live on purpose), the `gate_low` count (20+ is
  what a Lite-model comparison needs), and `chat_*` cases that flip between
  runs (rerun with `--repeat 2` before calling one a regression).

## 5. Code health (monthly)

Every baseline only shrinks. Report each count and its change:

| Baseline | Count with |
|---|---|
| ruff `# noqa` | `grep -rn "# noqa: [A-Z0-9, ]*$" src \| wc -l` |
| ESLint suppressions | the `count`s in `web/eslint-suppressions.json` |
| import cycles | entries in `web/tests/unit/import-cycles.baseline.json` |
| module-level state (no baseline; review the marks) | `grep -rn "UI-local (F2)" web/src \| wc -l` - does each still hold? |
| import-linter | `ignore_imports` in `pyproject.toml` |
| test hygiene | the constants in `tests/unit/test_test_hygiene.py` |

Also: coverage against the floors (`make test-cov`, vitest thresholds), the
longest functions and most-fixed files (`git log --since=30.days` churn
against fix commits), and CI - run time and any reruns
(`gh run list --workflow Tests`).

## 6. Dependencies and parked work (monthly)

- `make audit`; open Dependabot PRs older than a week and why they're stuck.
- **Security** (weekly for open alerts): open Dependabot security alerts and
  their age (`gh api "repos/{owner}/{repo}/dependabot/alerts?state=open"`) -
  any older than a week is a finding with its fix; security PRs open over a
  week.
- **Provider changes** (monthly; weekly while a provider trial runs):
  - the models each configured provider offers now against `Config.MODELS`
    and the OpenAI slots - Gemini's `shared_genai_client().models.list()`, and
    the Foundry deployment's `OpenAI(base_url=<endpoint>/openai/v1/).models.list()`
    (a catalog of ~500: look at the families we use). New models in those
    families, and ones a provider marks deprecated;
  - the providers' price and deprecation pages by web search, against the
    pricing table and `MODEL_PRICING_CHANGES`;
  - a finding is a model we use with a shutdown date, a price change missing
    from the table, or a new model worth comparing - propose the
    `make eval-ab` run with its estimated cost; don't run it. Print model
    names only, never a key or the endpoint.
- The **Parked** section of `TODO.md`: has any trigger fired (a price change,
  a new model, a library release)? A fired trigger moves the item up.
- `TODO.md` items with a "re-measure" or "review" date that has passed.
- [docs/conventions.md](conventions.md) rules marked "planned": still
  planned, or done and not marked?
- The [README](../README.md), the project's front page: does "What makes it
  different" and the feature list still match what shipped this month? A
  feature worth a line that is missing, one that was removed, a number that
  went stale (the test count). `tests/unit/test_readme.py` checks only the
  model names and the screenshots.

## Report template

```
# Review YYYY-MM-DD (weekly|monthly), window <from> - <to>

## Findings
1. <finding, with the number and the trend> - <proposed action>
...

## Numbers
<the counts above, this time vs. last time>

## No action
<things checked and fine, one line each>
```
