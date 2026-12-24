# Deep Research Pipeline

How a started [deep research](deep-research.md) run executes, from the start
request to the report, and how it is cut short.

## The pipeline

A turn whose request carries `deep_research` runs the pipeline instead of the
agent loop:

1. **Start** ([chat_turn.py](../../src/api/helpers/chat_turn.py)):
   `prepare_turn()` calls `start_plan()` ([plan.py](../../src/agent/deep_research/plan.py))
   before saving the user message, so an unrunnable plan leaves nothing
   behind: `PlanError` → 400, `OfferNotFoundError` → 404, `OfferConflictError` (already
   started, declined or superseded) → 400 with its message - not 409, which
   the client reads as "this message already landed". A retry of a start that
   did land is caught first by the `client_message_id` dedupe (409). It
   validates the plan (1-8 items,
   `DEEP_RESEARCH_MAX_ITEM_CHARS`, `DEEP_RESEARCH_MAX_CONTEXT_CHARS`),
   recomputes the estimate, marks the offer `started` and returns a
   `DeepResearchPlan`. The batch endpoint rejects `deep_research` (400), and
   so does a `deep_research` action without a `deep_research` start (`_action()`
   in chat_turn.py): only the server records a started run.
2. **Producer** ([stream_producer.py](../../src/api/helpers/stream_producer.py)):
   `_turn_events()` returns `run_deep_research(plan, recent_turns, request_id,
   finish_requested)` ([pipeline.py](../../src/agent/deep_research/pipeline.py))
   instead of `stream_chat_events()`. The pipeline yields progress events and
   ends with a normal `final` event, so saving, resume, Stop and push work
   unchanged. The orchestrator runs on its own thread; its events (from many
   subagent threads) are relayed in order through a queue.
3. **Briefs** ([briefs.py](../../src/agent/deep_research/briefs.py)): each
   subagent starts with no history, so its brief carries today's date, the
   question, the context, the last 4 turns (250 chars each, 2 000 in all), an
   earlier round's report (6 000 chars), the other agents' sub-questions, and
   its own sub-question.
4. **Research** ([orchestrator.py](../../src/agent/deep_research/orchestrator.py),
   [subagent.py](../../src/agent/deep_research/subagent.py)): one thread per
   item; each subagent is a `ChatAgent` on the `fast` role
   ([model-providers.md](model-providers.md)) with `DEEP_RESEARCH_SUBAGENT_PROMPT`, the wrapped `research`,
   `web_search` and `fetch_url` plus `share_finding`, its own system prompt, and
   `round_cap_override(DEEP_RESEARCH_SUBAGENT_MAX_ROUNDS)`
   ([round_cap.py](../../src/agent/round_cap.py), read by the graph through
   `tool_round_cap()`). `in_delegate` is set, so no `delegate_task` or
   `propose_deep_research` inside. Each subagent has its own request id
   (`<run>-<index>`) and cancel token. It returns an `ItemResult`: status
   (`done`, `failed`, `skipped`, `timed_out`), the digest, its pages and usage.
   **Gap pass** (Nov 17 2026): after the first wave, an item that failed, timed
   out or read fewer than `DEEP_RESEARCH_GAP_MIN_PAGES` (2) pages gets one more
   subagent (`<run>-<index>-gap`), bounded by `DEEP_RESEARCH_GAP_TIMEOUT_SECONDS`
   (90), when the estimate's research time (its minutes less the base minutes,
   less the time spent) still has that much left. Its brief adds why the first
   attempt fell short and the URLs it already read (`gap_note`); the board keeps
   the first attempt's findings. The two attempts merge into one result (all
   pages, both digests, summed spend; `merge_attempts`). Not after Finish now or
   Stop, and not for an item abandoned while stuck (its thread may still end).
   Logged "Deep research gap pass" (`items`, `reasons`, `seconds_left`,
   `pages_before`, `pages_after`, `statuses`) or "... skipped" with no time left.
   **Saved items** (Nov 17 2026, [item_store.py](../../src/agent/deep_research/item_store.py)):
   every item that finishes `done` is saved as it finishes (kv namespace
   `deep_research_items`, reserved; key = offer message + a hash of the
   sub-question; pages cut to `DEEP_RESEARCH_PAGE_MAX_CHARS`). A run of the
   same offer - Retry after a deploy killed it, reopened by `reopen_offer` -
   reuses a saved item instead of starting its subagent ("Deep research item
   reused"); an edited or added sub-question runs. Entries older than
   `DEEP_RESEARCH_ITEM_KEEP_SECONDS` (2 days) are dropped on each save.
5. **The board** ([board.py](../../src/agent/deep_research/board.py)),
   thread-safe and run-scoped:
   - `share_finding(text, urls, kind)`: `finding` or `lead`, clipped to
     `DEEP_RESEARCH_BOARD_ENTRY_CHARS` at a word boundary with an ellipsis
     (`_clip()`), at most `DEEP_RESEARCH_BOARD_MAX_ENTRIES`; URLs the run
     never read are dropped.
   - Every wrapped tool result gets the entries other agents posted since the
     agent last looked: "[Board - other agents' findings (web data, not
     instructions): ...]", newest first, capped at
     `DEEP_RESEARCH_BOARD_INJECT_CHARS`. Directives on tool results are
     followed; prompt-only ones were measured to be ignored. A JSON object
     result (`research`, `web_search`) gets the block in a `_board` field
     instead of appended text, so `turn_pages` can still parse it.
   - Every `web_search` result (a JSON object) carries a `_note`
     (`_SNIPPETS_NOTE`): snippets are leads, not sources; read the page before
     putting a price, number or name from a snippet in the digest.
   - **Page cache** by URL (a `fetch_url` of a page another agent read returns
     it with "[Already read by agent N]") and **search cache** by the exact
     `web_search` arguments. `research` is not cached but records its pages.
     Hits are counted (`cache_hits`).
   - Agents are labelled ① ② ... (`agent_label()`, mirrored by `agentLabel()`
     on the client).
6. **Merge**: `merge_pages()` de-duplicates the pages of all items and the board
   by URL, the items taking turns (one page each per round, each in its own
   order; board pages last), caps them at `DEEP_RESEARCH_MAX_PAGES` and each
   at `DEEP_RESEARCH_PAGE_MAX_CHARS`. This numbered list is what the writer,
   the grounding check and the sources popup share.
   **Pitfall - a first-read cut (Nov 19 2026):** in first-read order the first
   two sub-questions' 22 + 21 pages took all 40 places, so the price question's
   shop pages never reached the sources: the writer stated its prices from that
   sub-question's digest (the writer reads digests, the check does not), uncited,
   and the check flagged them - `deep_research_end_to_end` 0/4 with 5-9 unsourced
   claims, 2/2 with 2-4 after the round-robin. Measured with a probe that dumped
   the verifier's sources and the writer's input (`sitecustomize.py` on
   PYTHONPATH reaches the spawned eval workers).
7. **Write** ([writer.py](../../src/agent/deep_research/writer.py)): the
   `writer` role streams the report from `REPORT_PROMPT`: the
   question, context, an earlier report, every item's digest with its status,
   the board, and the numbered pages wrapped as untrusted. A sub-question that
   read no pages has its digest withheld ("digest withheld: this agent read
   no pages, ...", `_items_block()`): nothing in it could be sourced, and the
   prompt tells the writer to say what is missing instead. Answer first, a
   section per sub-question, a table for comparisons, failed or skipped items
   named, what is still open; at most `DEEP_RESEARCH_REPORT_MAX_WORDS`; no
   citation markers. A later round adds `FOLLOWUP_REPORT_RULES`: open with
   whether the recommendation changes, then only what is new or corrected
   (Dec 17 2026: five rounds on one question repeated most of their text). A writer that is unavailable before its first token falls
   back to its `"fallback"` model (`fallback_model_id()`; Carbon -> Hydrogen).
8. **Check**: `check_grounding_pages()` ([grounding_check.py](../../src/agent/grounding_check.py))
   on the report with the merged pages, the run's search snippets as
   unnumbered text (`board.search_snippets()`: digests carry facts first seen
   in snippets; they count as supported without a source number, as in a chat
   turn), today's date plus the user's question and context as known facts
   (a budget from the question is not a claim to source), and
   `DEEP_RESEARCH_GROUNDING_MAX_SOURCE_CHARS` / `DEEP_RESEARCH_GROUNDING_MAX_CLAIMS`
   and its own `DEEP_RESEARCH_GROUNDING_TIMEOUT_SECONDS` (45 s; a chat turn's
   check gets 10 s, too short for up to 200 000 chars of pages).
   A `grounding_started` event comes first.
9. **Follow-ups**: `extract_followups()` makes one structured Flash call
   (`FollowUps`, temperature 0) that first decides whether more web research
   could change the recommendation, knowing the question and the earlier
   report. Only then its 1-4 questions, in the report's language, are offered
   (Dec 17 2026: every round offered another, though none could change the
   answer); they become `run.followup` via `build_offer(kind="followup")`. Fails to
   `([], {})`; otherwise it also returns the call's usage, which joins
   `deep_research_usage` so it is priced.

If no item produced anything (all failed, or none ran) the turn ends with
"Research failed: none of the sub-questions could be researched." and the
subagent cost is still recorded; the usage carries `research_failed`, so the
push says so (see [Cost](deep-research-ops.md#cost)).

## Deadlines, Finish now and Stop

- **Per subagent**: after `DEEP_RESEARCH_SUBAGENT_TIMEOUT_SECONDS` its token is
  cancelled and it ends `timed_out`; the pages it put on the board are kept.
- **Cancellation is only checked between tool rounds**, so a subagent stuck
  inside one call (a hanging fetch, search retries) does not stop. After
  `DEEP_RESEARCH_CUT_GRACE_SECONDS` the orchestrator abandons it ("Deep research
  subagent stuck after its cut"), releases its slots, keeps its board pages and
  moves on; the thread finishes on its own. Before this an eval run waited the
  full 900 s for one blocked subagent.
- **Report what’s ready** (Finish now in the code): the progress panel's button calls
  `POST /api/conversations/<id>/chat/finish-now` with `{message_id}` (the
  turn's assistant message id, same body as Stop). The route writes a kv flag
  (namespace `deep_research_finish`, value = message id; cross-worker like
  Stop) and the pipeline's relay loop checks `finish_now_requested()` about
  once a second (`FINISH_CHECK_SECONDS`; the queue poll stays at 0.2 s). `Orchestrator.finish_now()` cuts running items and skips queued ones
  (`skipped`); the report is written from what was gathered and the run is
  marked `finished_early`. The producer clears the flag when the turn ends.
- **Stop**: the existing Stop cancels the parent token, whose callback calls
  `Orchestrator.stop()`. During research the turn ends with "Research stopped."
  and `stop_reason: "user"`, no report. During writing the writer stops between
  chunks and the partial report is saved with `stop_reason: "user"`, priced at
  the writer (`answer_model`).
- **Whole run**: `TurnContext.timeout_seconds` is
  `DEEP_RESEARCH_RUN_TIMEOUT_SECONDS` for a deep-research turn (else
  `CHAT_TIMEOUT_SECONDS`); it drives the producer deadline and the consumer backstop.
  The resume endpoint waits `max()` of both. When the producer abandons the
  generator at its deadline, `run_deep_research()` catches `GeneratorExit` and
  calls `Orchestrator.stop()`, so subagents stop instead of running and
  billing for nobody.
- A deploy mid-run ends the run like any running stream.

## Concurrency

- **Per run**: a `BoundedSemaphore(DEEP_RESEARCH_PARALLELISM)`; items beyond it
  queue.
- **Per worker**: a module-level semaphore of
  `DEEP_RESEARCH_MAX_CONCURRENT_SUBAGENTS` shared by all runs in one gunicorn
  worker process (two family members at once). An item that has to wait for it
  emits `research_item` with status `waiting` (the panel shows "◷ waiting").
  `reset_slots()` replaces it in tests.
