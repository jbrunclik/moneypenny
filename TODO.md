# Moneypenny - TODO

Open work only, at most two lines an item (A6). Finished work, measurements and longer notes live in the linked docs and in git (`git show c39df633:TODO.md` is the last long version). **Parked** items name what reopens them.

## Next up

Every item with a date, in date order (add a line here when an item gets one):

| Due | Item |
|---|---|
| Dec 27 | orjson: fixed release out? |
| ~Dec 30 | Grounding: weekly flagged share |
| Jan 1 2027 | Gemini model comparison: go without Helix? |
| ~Jan 2 | Helium as Fast: cost and time against Hydrogen |
| ~Jan 5 | Astra overload: fallbacks since Dec 22; Garmin `weight` trend; browser press / select / download |
| ~Jan 7 | Cost limit and research rounds; texts from the user's material; saved workouts, schoolwork and ready-made first |
| ~Jan 8 | Failed steps, PDF and artifact checks |
| ~Jan 9 | Review prompt; answer feedback use |
| ~Jan 10 | Upload timeouts: "The upload stopped moving" and "timed out before streaming started" in the browser errors |
| ~Jan 11 | Garmin ride blocks |
| **before Jan 12** | **Gemini cache writes**: size, price, opt out (re-measure ~Jan 19) |
| ~Jan 13 | App-sent messages; topic notes |
| ~Jan 14 | Planner time blocks and shared-event owners |
| ~Jan 16 | Flaky tests: drop the quiet ones |
| ~Jan 17 | Second look at contradicted claims |
| January review | Open loops: still 0, drop the feature |
| ~Jan 31 | Projects: does Jana use them? Deep research: drop its re-measures if unused |

## Work queue

In this order, unless a date above comes first.

### 1. Reliability

- [ ] **Say when the fact check did not run** - an unchecked answer looks like a clean one (67 of 221, Dec 3-17 2026). Re-measure since the Dec 17 move to Gemini, then store checked / failed / not applicable and show a quiet line.
- [ ] **Batch and streaming can save different text** - batch takes the last non-empty reply from the whole history (`content.py`), streaming skips text that comes with a tool call (`stream_events.py`). Derive both from this turn's messages.
- [ ] **Costs counted twice** - a memory review is on its message and in `side_costs`, and the admin overview adds both; a turn that fell back mid-way is priced as one model; an approval pause in a job records no cost.
- [ ] **Two sends at once can both start a turn** - the running-turn check, the question's commit and the placeholder insert are separate steps (`routes/chat.py`, `chat_turn.py`). Reserve the turn atomically.
- [ ] **Full sync can bring back a chat archived elsewhere** - it infers deletion from absence in an active-only snapshot, unlike the change log (`SyncManager.ts`).
- [ ] **Disconnected streams** - a timeout before the first token can be saved as a normal empty reply (`stream_consumer.py`); a missing placeholder gets a new id while the stream still names the old one (`chat_save.py`).
- [ ] **Deep research evidence** - the board keeps the first page per URL and ignores a later read's offset (`board.py`); a retried item is keyed by offer and question only, not the edited context or its age (`item_store.py`).
- [ ] **Smaller turn-path gaps** - deep research marks its offer started before the message is saved (`plan.py`); deferred steering expects one message (`turn_steering.py`); regenerating audio or video drops the file link; the save resolves the model slot again.

### 2. Cost and models

- [ ] **Gemini cache writes cost 1.25x input from Jan 12 2027** (reads stay at 0.05x; Batch, Gemini 3.x and Flash-Lite exempt). Before then:
  1. **Size it** from December's `message_costs`: uncached input by model and call site x 0.25 x the input rate.
  2. **Price it**: add `cache_write` (Hydrogen $1.875, Neon $3.75, Carbon $5.00 per 1M) to `MODEL_PRICING_CHANGES` dated Jan 12. Gemini reports no written-token count: check the SDK, else estimate uncached input above 4,096 tokens.
  3. **Opt out** (`cache_control` mode `off`) for one-shot side calls: title, freshness gate, grounding check, memory review, summaries, research steps. First check that our SDK can send it on `generateContent`.
  4. **~Jan 19**: cost per turn against December, recorded cost against the Google Cloud bill, and whether the side calls lost cache reads.
- [ ] **Gemini model comparison** (when Gemini 4 Helix ships; not out by Jan 1 2027: decide on another Lite model) - one paid session, ~$14-17, ask first ([routing spec](docs/superpowers/specs/2026-08-20-model-routing-design.md)):
  1. Helium against Helix on all cases, twice (~$8-10): Lite only for gate-`low` turns, only if its pass rate holds. The Helium side is also the suite's first full baseline.
  2. Neon against Helium on `chat_*` (~$5-6.50), and Neon at `low` thinking before opening it to the family (it costs nearly as much as Carbon a turn).
- [ ] **OpenAI leftovers** (Jiri's Astra sessions only) - set `prompt_cache_key` (tool rounds 67% cached against Gemini's 79-85%); try 0.55 for Gemini's memory search cut-off, since 0.5 let 61% of unrelated ones through.
- [ ] **A/B Neon against Carbon as the deep-research writer** - on a few saved boards: quality side by side, cost and time per report. Swap only if its reports read as well.

### 3. Answer quality (use-case reviews, Dec 2026)

- [ ] **Recurring writing** - set up one project with the style rules and one approved example, then compare its next ten texts with ten earlier ones. No code.
- [ ] **An open assumption stays open** - a prerequisite nobody confirmed must not turn into a fact in later summaries and briefs. Eval cases first.
- [ ] **Test by hand before building**: an independent second opinion on five decisions; where a reminder ends up; a draft that leaves the rest alone, on three real documents; a brief for an outsider with nothing personal in it.
- [ ] **"Where can I buy X" skips the product-research skill half the time** (`skill_product_where_to_buy` 2 of 4, Dec 17 2026) - answers still score 4-5: check whether prices carry their source without it.
- [ ] **Program self-tuning is rarely offered** (1 try in 69 messages, refused over the 40-character label limit) - put the limit in the tool's description, or cut the label.
- [ ] **Memory end dates are ignored** (0 of 85 writes, Dec 9-22 2026) - check how many new memories are temporary at all; if some are, make the field required.
- [ ] **Web search: `freshness` is ignored** (4 of 254 calls) - say in the description when to set it, or drop the parameter.
- [ ] **No safety settings or output cap** on any Gemini call - decide thresholds, add 2-3 age-appropriate evals.
- [ ] **Left from the September sweep** - answers from memory with no lookup get no grounding marks; invented places are marked but not stopped (`skill_trip_roadstop`); moving a topic to another chat without pasting it.

### 4. Code and tests

- [ ] **orjson advisories, no fix released** (PYSEC-2026-4403 to 4406 in 3.13.0) - only `langsmith` and `langgraph-sdk` pull it in. A fixed release: `make lock` and deploy. Until then the weekly audit stays red, not muted (Jiri, Dec 16 2026).
- [ ] **Drop the minimatch overrides** in `web/package.json` - the newest eslint, `@eslint/config-array` and typescript-eslint ask for 11 themselves (Dec 24 2026): update the three, remove the entries, re-run `npm audit`.
- [ ] **Local loop traps** - `make lint` starts the app with migrations against the local databases (`make openapi`); Vite empties the shared `static/assets`; `make setup` without uv uses the system `pip`.
- [ ] **Test gaps** - the E2E mock-schema check misses dictionary and regex dispatch; no test disconnects right after the first SSE event; the SSE union and the settings PATCH type are looser than what the code reads.
- [ ] **Flaky tests** (~Jan 16 2027, [e2e-reliability.md](docs/testing/e2e-reliability.md#open-flakes)) - read the flaky gate's lines in CI since Dec 16 and drop what stayed quiet:
  - Quarantined: the two PDF chunk-reload specs on WebKit. Seen once each: "Finish now ends the research early", "a message sent from another device" in a program chat, "a run whose reply was lost re-opens its offer" (suspect: `mergeOnce`).
  - `test_consumed_steering_is_not_flagged` (three times in December, under load) - likely the steering commits before the stream's placeholder. Confirm, then fix.
  - The visual job has no flaky gate: fix the new-program modal and the wide table (4 retries in 103 runs each), then add `flaky-gate.ts` there.
  - The iPad conversation baseline (Mac only) moves ~6px in some runs: find what sets the column's width late.
- [ ] **Evals** - cases and fakes for image generation, file retrieval, places and routes; trap cases with decoys and "no tool needed"; a small human-labelled set to check the judge when its model changes.
- [ ] **Per-tool latency and status** in a table or nightly rollup - the journal forgets.

### 5. UI

- [ ] **Steadier streaming** - finished blocks of a reply stay in the DOM while it streams, instead of being drawn again with each update.
- [ ] **PDF zoom on phones** - the page has `user-scalable=no`; needs lazy page rendering first (100 pages at 3x are ~27 MB each).
- [ ] **White strip beside an artifact in dark Safari on a Mac** - only with scrollbars always shown.
- [ ] **iPhone session** on the current build - two more passing runs of the artifact scroll correction ([scroll-behavior.md](docs/ui/scroll-behavior.md#the-scroll-session)); explain `composer_gap` (Nov 11) and `anchor_drift: keyboard-open` (Nov 26).

## Dated checks

Measure, act on the result, then remove the line. How to measure each is in [regular-review.md](docs/regular-review.md).

- [ ] **Grounding** (~Dec 30, [measurements](docs/features/grounding.md#measurements)) - flagged share since Dec 16; `Grounding check failed` near 0. Still above 60%: design a revision pass. Also remembered price ranges in shopping answers, and textbook facts.
- [ ] **Helium as Fast** (~Jan 2, [model-providers.md](docs/features/model-providers.md#fast-on-gemini-4-helium-dec-18-2026)) - cost and p50/p90 per Fast turn by gate level against Hydrogen. Dearer: cap `high` turns at `medium` and eval (~$2-3, ask first).
- [ ] **Astra overload** (~Jan 5) - `messages.model_fallback` since Dec 22, and turns without usage. Log the provider's first 200 characters in the fallback line. Terra stays the backup for now.
- [ ] **Garmin `weight` trend** (~Jan 5, [garmin.md](docs/features/garmin.md#trends-nov-19-2026)) - the row shape was assumed: compare the first real one with Garmin Connect.
- [ ] **Browser press / select / download** (~Jan 5) - never used by Dec 5 2026. Still unused: drop this line.
- [ ] **Saved workouts, schoolwork, ready-made first; texts from the user's material** (~Jan 7; shipped Dec 17 2026).
- [ ] **Cost limit and research rounds** (~Jan 7) - turns stopped on `cost`, p90 cost by model, and how often a report still offers a follow-up (all 7 runs in December did).
- [ ] **Failed steps, PDF and artifact checks** (~Jan 8) - do failed code runs get retried in the same turn? Against 13 failures in 138 runs (Nov 18 - Dec 18 2026).
- [ ] **Review prompt** (~Jan 9) - reports against the cadence; ask Jiri whether the session-start line annoys.
- [ ] **Answer feedback** (~Jan 9) - who gave any, reasons, notes. Near zero: ask the family why before changing the UI.
- [ ] **Garmin ride blocks** (~Jan 11, [garmin.md](docs/features/garmin.md#ride-blocks-dec-21-2026)) - `segments` calls that keep following `auto` ones: retune `BLOCK_MIN_STEP_W`.
- [ ] **App-sent messages** (~Jan 13) - use of Continue and each quick action; ask Jiri whether hiding the prompt behind "Show prompt" is right.
- [ ] **Topic notes** (~Jan 13, [topic-notes.md](docs/features/topic-notes.md)) - opened from later chats? Move the 0.65 hint cut-off on the "Note hint" scores; read a sample of what the agent saved unasked.
- [ ] **Planner time blocks** (~Jan 14, [planner.md](docs/features/planner.md#time-blocks)) - proposed against reserved, refusals. Unused: ask the family why.
- [ ] **Contradicted claims, second look** (~Jan 17) - `confirmed` of `claims`, and read them. A correction inside the answer only if they are right.
- [ ] **Open loops** (January review) - 0 cards in 64 passes by Dec 22 2026. Still 0: drop the feature.
- [ ] **Projects** (~Jan 31) - Jana's project chats after Jiri's how-to; only Jiri used them by Dec 22 2026.
- [ ] **Deep research** (needs real runs, [measurements](docs/features/deep-research-ops.md#measurements)) - `not_found` per report, gap passes, reopen reasons; retune the estimates (~$0.10 a sub-question, 2.2-3.2 min); decide what offer recall is good.
- [ ] **What the fixes are caused by** (~Feb 24 2027) - count two months of `fix` commits again, against Oct 25 - Dec 24 2026 (of 305: 40 layout and scrolling, 35 stale state or two writers, 27 one behaviour built twice, 23 data cut silently, 20 half-done writes).
- [ ] **Search capacity** (when Brave next runs dry) - did `Brave Search monthly quota used up` appear, and the running-low push before the degraded one?

## Decide first (the maintainer's call)

- [ ] **Save lasting style rules directly, with Undo** ([memory-and-context.md](docs/features/memory-and-context.md#self-tuning)) - the instructions card goes unnoticed (3 of 3 wanted, 0 seen). A new rule applies at once and shows like a memory change; changing or removing one keeps the card.
- [ ] **Offer to save a lasting document on the upload itself** ([memory-and-context.md](docs/features/memory-and-context.md#re-measured-dec-13-2026)) - the prompt's "offer to save it" is ignored, so put the offer on the file's content. Changes what the family sees.
- [ ] **Family sharing** - what is shared, who may edit, how a recipient consents: household facts, "remind Jana at 5", shared lists.
- [ ] **Language and help** - a Czech UI (at least `lang` on messages), and a "what can you do" page (no chips).
- [ ] **School, transport, kids** - Bakaláři if used, Prague departures (Golemio), profiles with a kid mode.
- [ ] **Streaming off** - one person uses it for every turn (35% of turns) and sees nothing until the reply is done. Ask why first.

## Ideas

Design each before a plan; no order.

- [ ] **Chat** - "Ask about this" on a selection; a push offer when it matters; a voice conversation mode; sharing a chat by link.
- [ ] **Branching on message edit** - keep the old branch and add a `< 2/3 >` switcher. Touches storage, history, sync and search.
- [ ] **Video uploads** - multipart upload once base64 memory or >100 MB clips hurt; poster frames (needs ffmpeg).
- [ ] **Artifacts** - a side panel; images; chart components chosen from observed use; live state between two open devices.
- [ ] **Standing chats: goals, notices, routines** ([agents.md](docs/features/agents.md)) - a chat that carries a goal and checks in; jobs that speak only when something is worth it; "do this every Monday".
- [ ] **Notifications** - quiet hours, WhatsApp when no push arrived, Done / Snooze / Approve buttons, planner events, program nudges, budget alerts ([push-notifications.md](docs/features/push-notifications.md)).
- [ ] **Jobs and briefing** - a recurring reminder without a model call; "more / less" per briefing section; an evening review.
- [ ] **Gmail** - read-only triage via OAuth, as its own module: what needs a reply, invoices.
- [ ] **Other sources** - Oura; live traffic for car routes (HERE or TomTom behind `get_route`); YouTube links; writing to a shared spreadsheet (asked for repeatedly).
- [ ] **Planner and programs** - complete and quick-add tasks, open an event in Calendar, a health and recovery coach on Garmin data.
- [ ] **Projects follow-ups** ([spec](docs/superpowers/specs/2026-11-24-projects-design.md)) - shared chats; re-filing a moved chat's memories under the project; memory defrag; the memory note opens the project page.
- [ ] **User-authored skills** - per-user skills with an editor, on the `Skill` loader. First candidate: social copywriting (~8% of chats, half corrected). Needs trigger evals, a size cap and an injection scan.
- [ ] **Thorough turns** ([spec](docs/superpowers/specs/2026-10-25-thorough-turns-and-conversation-facts-design.md)) - a "work through this thoroughly?" offer (~$1, consent per turn); a later compaction threshold.
- [ ] **Browser accessibility snapshots** - stable element refs the model clicks by, instead of the CSS-selector summary (`browser_steps.py`).

## Parked (reopen on the trigger)

- **Deploy only a tested commit** (Jiri prefers speed) - *trigger:* a deploy breaks production in a way the CI would have caught.
- **TypeScript 7** - TS 7.1 is out (7.1.2, Dec 24 2026) but typescript-eslint is still 8.x. *Trigger:* its next major supports 7; then drop the Dependabot ignore.
- **Any OpenAI-compatible backend** ([model-providers.md](docs/features/model-providers.md#other-backends)) - *trigger:* wanting a third backend, or cutting Gemini off.
- **MCP client, deferred tool loading, tool schema diet** - own modules suit this project, and the tools sit in the cached prefix. *Trigger:* an integration not worth writing, dozens of tools, or declarations past ~20k tokens (`sizes.txt`).
- **Sandbox scripts that call tools** (built, off: [code-execution.md](docs/features/code-execution.md#scripts-that-call-tools-nov-17-2026-off-by-default)) - *trigger:* turns with 4+ single searches in a row that one `research` call could not batch.
- **Event and condition triggers for jobs** - *trigger:* someone wants a reaction sooner than the clock gives, such as a new Garmin activity.
- **Title after `done`** - *trigger:* "Conversation title generated" `elapsed_ms` stays well above a second.
- **First-call cache and sports-chat cost** ([cost-tracking.md](docs/features/cost-tracking.md#cache-levers-decided-nov-23-2026)) - *trigger:* a sports eval A/B runs anyway.
- **Resume a reply that failed mid-text** - *trigger:* more than a couple of "Model call failed after streaming text, not retried" lines a month.
- **Recover from a context overflow** - *trigger:* "exceeds the maximum number of tokens" in the journal.
- **Empty-reply recovery** - *trigger:* empty assistant messages that have a `message_costs` row.
- **Background results re-enter the chat** - *trigger:* a long turn is lost to a restart, or deep research runs weekly.
- **Verbatim user turns in compaction segments** - *trigger:* the fact-recall probe or real use shows details the user gave are lost.
- **A better grounding verifier** ([measurements](docs/features/grounding.md#measurements)) - *trigger:* a new Lite tier, a faster Flash, or users reporting wrong marks.
- **MSG_CONTEXT migration** - *trigger:* a google-genai major with per-message metadata the model reads.
