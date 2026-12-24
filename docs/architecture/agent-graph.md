# Agent Graph

The agent loop behind every turn - interactive chat (batch and streaming) and autonomous
agents alike - is a LangGraph state machine built in [graph.py](../../src/agent/graph.py),
driven by `ChatAgent` in [agent.py](../../src/agent/agent.py). What the loop is fed
(enriched, possibly compacted history) is covered in
[Conversation Context](conversation-context.md); how its events reach the browser in
[Chat and Streaming](../features/chat-and-streaming.md).

## Graph Flow

```
START -> chat -> should_continue -> "tools": tools -> check_tool_results -> chat (loop)
                                 -> "end": END
```

Without tools: `START -> chat -> END`. `should_continue` also routes to `END` when every
tool call in the model's reply is extract-only (`set_conversation_title`) **and** the reply
already has text - the args are read in post-processing, so executing them would only cost
an extra model round.

Multi-step planning is the model's own job (Gemini native thinking; see the
optional `thinking_level` key on `Config.MODELS` entries; regular chat turns
the freshness gate judges easy run lighter, see
[Current Facts](../features/freshness.md#thinking-level-per-turn)). The old
classifier + plan-node subsystem was removed in Aug 2026 after telemetry
showed a 1.9% fire rate at 1.6-2.4s added latency — git history has the
implementation if it's ever needed again.

Compiled graphs are cached per signature (model, tools, thinking, autonomous) in a
bounded LRU (`get_compiled_graph()`, `AGENT_GRAPH_CACHE_SIZE`).
The signature knows tool NAMES only: callers whose tools are per-run closures
(deep research subagents) pass `memoize_graph=False`, or a later run executes an
earlier run's tool instances.

## Chat Node and Transient-Error Retries

`chat_node` invokes the model through `with_retry(model.invoke, on_retry=_emit_retry_status)`
([retry.py](../../src/agent/retry.py)). Connection errors, timeouts and rate-limit / 503
responses (`is_transient_error()` walks the exception cause chain, since the Gemini SDK
wraps them) are retried with exponential backoff and jitter, configured by
`AGENT_MAX_RETRIES`, `AGENT_RETRY_BASE_DELAY_SECONDS` and `AGENT_RETRY_MAX_DELAY_SECONDS`.

**What counts as transient (Nov 15 2026).** The installed SDKs classify their own errors:
langchain-google-genai 4.x raises `langchain_core` `ModelError`s with `is_retryable`
(`GoogleAPIError` for 5xx, `GoogleRateLimitError` for 429; `GoogleInvalidRequestError` and
`GoogleContextOverflowError` are not retryable), google-genai raises `APIError` with a `code`,
and its network failures are `httpx2.TransportError`s - google-genai 3.x sends through `httpx2`
(pydantic's fork), whose exceptions are not `httpx`'s, so both are matched. The first exception in the cause chain
that classifies itself decides; message patterns are the fallback. Before Nov 15 the check
matched `google.api_core` classes nothing raises any more, so 500, 504 and network timeouts
were never retried.

**No retry after streamed text.** `_invoke_model` watches the call's tokens (`CancelOnToken.
streamed`); a call that fails after text reached the stream raises `PartialStreamError`, which
is neither retried nor sent to the fallback model: the retry streamed the reply again while
the failed attempt's text stayed on screen and in the saved reply, so it appeared twice. The
turn fails with its error and the partial text, and Retry answers it again. Only reply text
counts (`_has_text`): with streaming on, langchain-core hands the callback the chunk's content
blocks, so until Nov 27 2026 a thought-only chunk counted too - a 504 after five minutes of
thinking was neither retried nor sent to the backup model, and the reply came back empty. A
retry resends the turn's messages, so the tool results so far are reused; only the failed
call's own thoughts are lost.

**A model that is down falls back to the other tier.** A `503 UNAVAILABLE` ("high demand",
`is_model_unavailable()`) is not retried: on Aug 27 2026 Flash returned it for minutes
while Pro was up, and stacked retries (the SDK's own backoff, ~40 s, inside each of
`AGENT_MAX_RETRIES` attempts) kept turns on "Thinking" for ~3 minutes per call. The chat
model's SDK retries are capped at `AGENT_MODEL_SDK_MAX_RETRIES` (1), and `chat_node`
reruns the call on the model's `"fallback"` (`fallback_model_id()`, built by
`fallback_model_factory()` with the same tools) - and stays on it for the
rest of the turn (`AgentState.model_fallback`). The reply's `response_metadata` carries
`model_fallback`, so `usage_info["model_fallback"]` prices the turn at the model that
answered, and `usage_info["before_fallback"]` keeps the calls made before the switch at the
first model's price. A streamed turn takes both from the custom `model_fallback` event: the
chunks don't carry the node's `response_metadata` (until Dec 22 2026 streamed fallbacks were
saved and priced as the model that was down); the stream emits a `model_fallback` event and the batch response a
`model_fallback` field. A scheduled run (a briefing, a watcher, a standing job) stores it
on the turn it delivers too (`RunOutcome.model_fallback`, Dec 9 2026; before, those
fallbacks never reached `messages.model_fallback`).

Azure reports the same thing inside a stream it already accepted (200, then an error event:
"The system is currently experiencing high demand..."), which the SDK raises as a bare
`APIError` with no status. Until Dec 16 2026 it was neither retried nor sent to the fallback;
`is_model_unavailable()` now knows it by its words. After streamed text it still ends the turn
(above), and the user is told the provider is overloaded (`is_provider_overloaded()`).

**A model that is not answering falls back too** (Nov 26 2026). Carbon answered every
call for 20+ minutes with `504 DEADLINE_EXCEEDED` or nothing within
`GEMINI_REQUEST_TIMEOUT_SECONDS` (180 s); three retries per call ran each turn into its
10-minute stream limit and the user got no reply. With a fallback available, the turn's
own model gets **one** try at any `is_model_unresponsive()` error (503, 504, a read
timeout: `with_retry(give_up=...)`), then the call moves to the other tier; the fallback
itself keeps the usual retries, and a turn with no fallback retries a 504 as before.
"Model unavailable, falling back" logs the `reason` (`unavailable`, `deadline`,
`timeout`). A connection reset is still retried on the same model.

**The reply says so, for good.** `save_message_to_db` stores
`usage_info["model_fallback"]` on the reply (`messages.model_fallback`, migration 0106);
message lists, the live and the resumed `done` event carry it. The client shows an amber
callout above the reply's actions ([model-fallback-note.ts](../../web/src/components/messages/model-fallback-note.ts)):
"Advanced wasn't responding, so Fast answered instead." with **Retry** (a regenerate on
the chat's own model) on the latest finished reply - live as soon as the
`model_fallback` event arrives, after a reload, and on other devices. It replaced a toast
that was gone in seconds. Scheduled items (`item_runner.deliver`) don't store it yet.

Retries are **per model call**, not per turn: replaying a whole turn would re-execute
non-idempotent tools (Todoist/Calendar writes, WhatsApp sends). The job runner
(`item_runner.py`) therefore has no retry wrapper of its own.

**Retry status event.** The backoff can add up to ~70 s per call, which looked like a hang.
`_emit_retry_status` writes `{"type": "retry", "attempt", "max_retries"}` to LangGraph's
custom stream; `stream_chat_events()` streams with `stream_mode=["messages", "custom"]`
and forwards it as a `retry` SSE event, shown as "The model is busy - retrying (attempt N
of M)…" in the thinking indicator until the model makes progress (see
[Thinking Indicator](../features/thinking-and-sources.md)). Outside a streaming run there
is no writer and the call is a no-op. `retry` is deliberately **not** journaled for resume
- a momentary status a resumed client has no reason to replay.

Before each model call, tool results the model has already consumed are **aged**
(`age_consumed_tool_messages`) once the turn's tool results pass
`AGENT_TOOL_RESULTS_BUDGET_CHARS` (60,000; a file or image counts as 20,000): oldest
first, multimodal content (fetched PDFs/images, screenshots) becomes a stub and long
text is cut to `AGENT_AGED_TOOL_RESULT_MAX_CHARS` (2000) until the turn fits, since
every `ToolMessage` is otherwise re-sent on each loop iteration. Under the budget
nothing is cut (Dec 9 2026): aging every consumed result had cut a briefing's calendar
to three events after one memory round, and a task list, a stored program or the first
of two compared files the same way - in 7 days of the journal the cuts were mostly
`research` (median 34k chars), `web_search`, Garmin (up to 250k) and file/chat reads,
which the budget still trims. Each cut is logged once (`Aged oversized tool result`,
`Aged multimodal tool result`). A round that only
called extract-only tools (`set_conversation_title`, sent without answer text) does
not count as consuming: aging after it cut research to 2000 chars before the model
wrote a word, and the answer lost its sources (48 prod turns in 14 days, Oct 2026).
Only the list sent to the model gets aged copies; the turn's state keeps the full
results, because the source chips and the grounding check parse them after the turn
(aging in place left research JSON unparseable: 52 of 156 research turns in 30 days
lost their pages, Oct 2026). Reads the agent edits or answers from are never aged (`_KEPT_WHOLE`
in [tool_result_aging.py](../../src/agent/tool_result_aging.py), today Todoist
`get_task` and Google Calendar `list_events`): a 9.7k-char task description was cut to
2000 while the agent rewrote it, and it told the user it could not read descriptions
that long (Nov 15 2026); the daily briefing's 14k-char day listing was cut to its first
three events after a memory round, and the answer called the calendar "only partially
loaded" (Dec 9 2026). The
truncation marker says to call the tool again for the full result.

**Re-measured Dec 16 2026** (7 days each side of the Dec 9 change; the budget stays at
60,000). The small reads it was meant to spare are mostly left alone: Garmin 33 -> 9
cuts, `search_conversations` 24 -> 3, `search_memory` 12 -> 2, calendar 7 -> 0. The total
did not fall (203 -> 216) because `research` and `fetch_url` rose 51 -> 147: long
web turns still pass the budget. Input tokens per turn, same model and tool rounds, did not move for
Hydrogen up to 2 rounds (27.5k -> 28.4k, 60.6k -> 62.3k, 99.1k -> 100.7k) and were lower
on Neon at every count; Hydrogen rose at 3 rounds (155k -> 169k, 9 turns after) and at 4+
(225k -> 338k, 7 turns after) - too few to act on. Replies matching "partially loaded" /
"truncated" phrases: 1 of 482 before, 1 of 465 after (counted, not read). Most cuts (184 of
216) carried no request id, so how many turns were cut is unknown; they do since Dec 16 2026
([logging.md](../logging.md#request-ids)).

## Tool Node

`create_tool_node()` wraps LangGraph's `ToolNode`:

1. **Autonomous agents only**: calls the agent may not use are split out and answered
   with a permission-blocked `ToolMessage` (every `tool_call_id` needs a response or
   Gemini rejects the next turn); `request_approval` runs **after** its batch siblings
   so their results are not lost when it pauses the run
   (see [Agent Tools](../features/agent-tools.md)).
2. Runs the tool calls and logs a `Tool round completed` line with tool
   names, outcomes, result sizes and `elapsed_ms`.
3. `_capture_and_strip_tool_messages` stores each result's `_full_result` (generated
   images, code output files) server-side under the request id and strips it, so the
   model sees ~50 tokens of metadata instead of base64 blobs.

## Self-Correction Node

After tool execution, `check_tool_results()` inspects `ToolMessage` results for errors before returning control to the LLM.

**How it works:**

1. Scans the latest batch of `ToolMessage` objects (stops at the preceding `AIMessage`)
2. Detects errors **structurally** in `tool_message_error()` ([tool_round_check.py](../../src/agent/tool_round_check.py)): `status == "error"` (set by the ToolNode exception handler and the permission-blocked path) or a JSON object with a truthy `"error"` key (the envelope every tool returns on failure, built by `tool_error()` in [tools/errors.py](../../src/agent/tools/errors.py); a plain `"Error: ..."` string reads as success, and `tests/unit/test_tool_errors.py` rejects one). It deliberately **never** substring-matches content - matching `"Error:"`/`"failed"` false-positived on legitimate results, e.g. a fetched page that describes a failure. Tools mark permanent failures (integration not configured, invalid action) with `"retriable": false` (`tool_error(..., retriable=False)`), which skips pointless retries. Outcomes that are failures without an exception carry the envelope too (Dec 2026; before, they counted as successes in retries, the repeat blocker and the error counts): a code run with a nonzero exit (`"error": "Exit code N: <end of stderr>"` beside `success: false`), a memory or document batch of which nothing was applied, an unknown skill
3. On a retriable error with retries remaining: increments `tool_retries`, injects guidance telling the LLM to try a different approach
4. On error after max retries: injects guidance not to call that tool again, to finish the rest of the request with the other tools and to say what it could not get. A round of only non-retriable errors (not connected) says the tool cannot work right now, spends no retry and gives the same finish-the-rest instruction (Dec 9 2026: "failed after multiple retries" on the first failure left a sequential model answering without the other lookups). Retry guidance allows one repeat of a call that failed for a temporary reason (timeout, rate limit, server error)
   - Guidance is a `HumanMessage` wrapped in `[SYSTEM GUIDANCE]` markers: a mid-conversation `SystemMessage` is merged into the leading systemInstruction, which changes the request prefix and loses the implicit cache hit
5. On success: resets `tool_retries` to 0
6. Always routes back to the `chat` node - the LLM decides the next step

The same node also counts tool rounds (see [Tool Round Economics](#tool-round-economics))
and injects **mid-run steering**: a follow-up the user sent while the turn was running
(`POST /api/conversations/<id>/chat/interject`, stored cross-worker in `kv_store` by
[interjection.py](../../src/agent/interjection.py)) is popped here and injected as
guidance before the next round. It is checked first, so a round-cap or nudge early return
can never swallow it. Steering that arrives after the last round (while the answer writes,
or into a tool-less reply) is never read: the turn's end pops it
(`final_results["unanswered_steering"]` in the stream producer, the batch route after its
save), `defer_unanswered_steering` in [turn_steering.py](../../src/api/helpers/turn_steering.py)
moves the steering message after the reply, and the `done` event / batch response names it
(`unanswered_steering_id`, not after Stop). The client mirrors the move and starts a
`regenerate` re-run that answers it (`answerUnreadSteering` in
[steering.ts](../../web/src/core/steering.ts), only in the conversation on screen). The E2E
mock reads steering only with `/test/set-consume-steering`.

The `ToolNode` is created with `handle_tool_errors=_handle_tool_errors` (a callable, **not** `True`) so ordinary tool exceptions become `ToolMessage` errors rather than crashes, while control-flow exceptions still propagate.

> **Pitfall — never pass `handle_tool_errors=True`.** With `True`, LangGraph's `ToolNode` catches *every* `Exception` subclass and converts it into an error `ToolMessage` (`status="error"`). That silently swallows control-flow exceptions too: `ApprovalRequestedException` (raised by the autonomous-agent approval flow) never reached the executor, so runs *completed* instead of pausing in `waiting_approval`, and self-correction told the model to retry — producing duplicate approval records. The fix is the `_handle_tool_errors(e)` callable in [tool_node.py](../../src/agent/tool_node.py): it re-raises `ApprovalRequestedException` and returns the default error-template string for everything else. (LangGraph's own `interrupt()` uses `GraphBubbleUp`, which the framework exempts — the native alternative.)
>
> **Lesson:** when an exception must cross a framework boundary (`ToolNode`, `executor.map`, `graph.stream`), write the regression test through a **real compiled graph**, not a mocked node — tests that mocked `execute_agent` never exercised this propagation boundary, and the `except` in the streaming layer was dead code until the exception actually started arriving. Fixing propagation can also unmask latent bugs in the previously-dead catch paths.

**Configuration:**
- `AGENT_MAX_TOOL_RETRIES`: Max consecutive tool failures before giving up (default: `2`)

## Graph State (no checkpointer)

The chat graph is **stateless across requests**. Every invoke receives the full message list to send (built from the DB history, then compacted — see [Conversation Compaction](conversation-context.md#conversation-compaction)), so no LangGraph checkpointer is attached.

This is deliberate: `AgentState.messages` uses the `add_messages` reducer, which *appends* input messages to any existing thread state and dedups only by message `id`. Since freshly built history messages have no `id`, attaching a persistent checkpointer keyed by `conversation_id` made every follow-up turn **accumulate and duplicate** the entire history — for regular chat *and* autonomous agents (nothing in the code ever resumed a thread; agent approvals re-run `execute_agent` fresh from the DB). `compile_graph()` therefore just calls `graph.compile()`, and within-request multi-step state (the tool loop) is held in memory during the invoke.

## AgentState Fields

[graph_state.py](../../src/agent/graph_state.py) defines and comments them all. Every run has
`messages`, `tool_retries` (consecutive tool failures, reset to 0 on success) and `tool_rounds`
(tool-execution rounds this turn; a soft cap nudges the model to answer); the rest are the
model fallback, the turn's budget and the loop detector (below).

## Tool Round Economics

Every tool round re-invokes the model with the **entire accumulated conversation**, so wall-clock and cost scale with the number of *rounds*, not the number of tool calls. Five tool calls in one round are near-free relative to five calls across five rounds.

A Sep 2026 audit of 14 days of production logs found the agent doing exactly the wrong thing:

| Finding | Measurement |
|---|---|
| Rounds carrying exactly one tool call | 1,752 of 1,835 (95.5%) |
| `web_search` calls that were solo in their round | 858 of 864 (99%) |
| Turns issuing 2+ separate `web_search` rounds | 207 of 521 |
| Avoidable rounds from un-batched search alone | ~554 |
| `web_search` → `fetch_url` chains (what `research` exists to replace) | 65 |
| Consecutive `kv_store` rounds (get-then-set) | 57 |
| Tool round cap (`AGENT_MAX_TOOL_ROUNDS`) hit | 83 times |
| Turn wall-clock | p50 10s, p90 91s, max 610s |

**The key lesson: prompt-level batching guidance does not work.** Both the system prompt and the `web_search` docstring already told the model to batch queries and prefer `research`; it batched twice in 864 rounds. What works is putting the directive in the **tool result**, which the model reads far more reliably than standing instructions.

Mechanisms now in place:

- **`src/agent/tools/turn_usage.py`** — counts tool calls per turn, keyed by request id (the tool node runs calls on a thread pool, so a contextvar would not survive). Returns 0 without a request context, so evals and unit tests are unaffected.
- **Search escalation** (Sep 30 2026, replacing the Sep 6 `_efficiency` text nudges, which measurably did not move traffic) — from the 2nd single-query `web_search` in a turn, `web_search` runs the query as `research` (search + read the top `WEB_SEARCH_ESCALATE_MAX_SOURCES` pages, default 3) and returns research-shaped JSON with an `_escalated` note pointing at batched `queries=[...]`. It never refuses, so a dependent follow-up search still works. Counted per *call*: the first search and any batched call are unchanged. `fetch_url` still attaches a nudge toward `research` when a search already ran this turn.
- **Composite actions** — `garmin_connect(action="get_readiness_snapshot")` returns readiness + sleep + HRV + stats + training status + recent activities in one concurrent fetch, replacing five sequential calls. `kv_store(action="merge", ...)` deep-merges server-side, replacing get-then-set.
- **Browser batches** — `browser(actions=[...])` runs a known navigate/type/click sequence in one round, and page-changing actions return the page's interactive `elements` with selectors so the next step needs no screenshot/`extract` round (see [Agent Tools](../features/agent-tools.md#batches)). Unlike search escalation this is still steered by the prompt and docstring.
- **Concurrency inside tools** — batched `web_search` queries and Garmin's per-activity breakdowns fan out in a thread pool, so batching does not just trade LLM round-trips for provider round-trips. Garmin sub-fetches run under `copy_context()` because the helpers read conversation contextvars.
- **Session caching** — `garmin.login()` re-fetches profile + settings on every call (two extra HTTP round trips). `src/services/garmin_session.py` caches the client per user, fingerprinting the stored token on each lookup so a reconnect invalidates every worker immediately; tokens are written back only when garth actually rotates them.
- **Per-round timing** — `Tool round completed` logs tool names, outcomes, result sizes and `elapsed_ms`. Before this, tool latency could only be inferred by diffing timestamps of surrounding LLM calls.

Re-run the audit from the production host's application logs (14+ days), filtering for `LLM requested tool calls` (tool names + count per round) and `Tool round completed` (per-round latency); treat rounds of one request id as one turn.

**Follow-up audit (Sep 29 2026, 30 days).** 173 distinct turns hit the cap - 3.3% of 5,291 turns; after the Sep 6 nudges it settled at 2-5 a day (one 34-turn spike on Sep 26). Inside capped turns 98% of rounds still carried a single tool call, `web_search` dominant (499 calls, then `fetch_url` 83, `browser` 62). Count distinct capped turns by the FIRST cap line (`"tool_rounds": 6`) - the cap message repeats on every later round, so raw line counts overstate it (271 lines for 173 turns).

**Follow-up audit (Sep 30 2026).** Production before the Sep 6 nudges (Aug 26-Sep 6, 12 days) vs after (Sep 7-30, 24 days): single-call rounds 95.6% -> 96.0%; `web_search` turns with 2+ separate search rounds 67% -> 63%; average rounds per tool-using turn 2.68 -> 2.68; cap hits 2.9% -> 3.1% of turns; search -> fetch chains 5.5 -> 4.8 a day. Only the structural change moved: `kv_store` get-then-set pairs 5.2 -> 3.1 a day once `merge` shipped. The text nudges did not change behaviour, hence search escalation. Evals (2 runs after vs 6 before): tool rounds on the 32 tool-using cases -4%; `cz_batched_lookups` 2-6 rounds (avg 4.3, often over its cap of 3) -> 3, 3; `web_lookup_cited` -> 1, 1; `cz_local_lookup` -> 1, 1; the new `dependent_followup_search` case passes; about +6% cost per case from the extra page reads. Re-measure in production after ~14 days with the same method: rounds ≤90 s apart count as one turn, rounds from `LLM requested tool calls` lines, distinct cap hits from `Tool round cap reached` with `tool_rounds == max_rounds`.

**Re-measure after the escalation (Oct 13 2026).** The journal only reaches back to Oct 3, so periods were compared from `message_costs` (one row per turn: `tool_rounds`, `tool_call_count`, `tools_used`, `duration_ms`, `cost_usd`; agent and planner conversations excluded) - nudges (Sep 7-29, 4,024 turns) vs escalation (Oct 1-10, 1,915 turns): rounds per tool-using turn 2.65 -> 2.03; rounds per search turn 3.14 -> 2.24; cap hits (`tool_rounds >= 6`) 3.2% -> 1.4% of turns; cost per search turn $0.061 -> $0.054 despite the page reads; but tool-turn latency p50 15 -> 18 s and p90 31 -> 42 s (each escalated search reads pages). Calls per round stayed 1.04 - the model still does not batch. From the logs (Oct 3-10, same 90 s turn grouping per worker pid): search turns with 2+ separate search rounds 60% (63% before), 29% with 3+; the 2nd search comes straight after the 1st (207 of 221). A sample of 3+ round turns were sequential hunts for one hard-to-find fact (a domain's sale price, an office holder's current post, a gadget's specs), each query reformulating the last - so a 3rd search is not rejected, and with cap hits at 1.4% `AGENT_MAX_TOOL_ROUNDS` stays 6. Since Oct 11 the freshness gate's prefetched research lowers both further (2+ search rounds 42%, small sample).

## Turn Budgets

Since Nov 9 2026 a turn stops on what it costs and how long it runs, not on a round count (the 6-round cap and the round-4 soft nudge went after an eval A/B: judge 4.50 -> 4.67, cost +22%). `check_tool_results` decides after every tool round ([turn_budget.py](../../src/agent/turn_budget.py), wired in [tool_round_check.py](../../src/agent/tool_round_check.py)):

| Limit | Setting (default) | `stopped_by` |
|---|---|---|
| Running cost of the turn: its model calls (priced by the answering model in `chat_node`), the freshness gate's call (`initial_state(messages, spent_usd)`, since Nov 17 2026) and `delegate_task` subagents (`tool_spend_usd`, added after each tool round; images are left out). Not counted: what the first call paid to read the conversation (`turn_context_cost_usd`, `work_cost_usd()`) | `TURN_COST_LIMIT_USD` (0.40; 0.15 until Nov 18 2026, when Hydrogen turns hit it on 7-10% of chat turns and sports chats stopped before their Garmin and KV writes) | `cost` |
| Wall clock since the turn started | `TURN_TIME_BUDGET_SECONDS` (240) | `time` |
| Round backstop against runaways (a run can override it, e.g. deep-research subagents: `round_cap_override`) | `TURN_MAX_TOOL_ROUNDS` (20) | `rounds` |
| The same failing call keeps coming back | `TURN_LOOP_BLOCK_AFTER` (2) + 2 | `loop` |

Measured Nov 23 2026 (`message_costs`, chat turns): before Nov 9 the round cap stopped 2.4% (p90 $0.070, 32.5 s); Nov 9-18 at $0.15, 4.3% stopped, nearly all on `cost`; since the $0.40 cap (Nov 18) none of 426 chat turns or 20 job runs stopped (p90 $0.114, 36 s; 2.27 rounds per tool-using turn). The cap stays as a runaway guard.

**Reading the conversation is not counted** (since Dec 17 2026). The limit is one number for every model, and a 38-40k-token chat on Astra ($10 per million input) paid $0.39 before its first tool call: two product questions stopped after one round with no lookup, and Continue hit the limit again. Such a turn may now cost about twice the limit. Later rounds read the same text from the cache, and that does count.

The wrap-up notice rides on the last tool result once either budget passes `TURN_WRAP_UP_FRACTION` (0.8) - time or cost (cost since Nov 17 2026), so a cost stop is announced a round ahead like a time stop.

State keys (`AgentState`): `turn_started_at`, `turn_time_budget_s`, `turn_cost_usd`, `turn_context_cost_usd`, `failed_calls`, `recent_rounds`, `seen_results`, `final_answer` (the stop reason), `stop_facts`, `wrap_up_noticed`, `batching_hinted`, `ab_warned`; `initial_state()` seeds them for both invokes.

- **Notes on results, never in them** - the wrap-up notice, the batching hint and the unchanged note sit in the ToolMessage's `additional_kwargs` (`with_note`); `chat_node` appends them to the copy it sends (`model_view`, after aging). The stored result stays parseable for source chips, artifacts and grounding.
- **Wrap-up notice** - once, at `TURN_WRAP_UP_FRACTION` (0.8) of the cost or time budget, appended to the latest tool *result* (the model reads results, not standing guidance). It asks the model to say which parts of the request it could not cover (Dec 9 2026: a briefing cut short dropped sections silently).
- **Batching hint** - once, after round `TURN_BATCHING_HINT_ROUND` (3; 0 = off), also on the result: independent lookups can share one round. No pressure to finish - without it the budgets let the canary `cz_batched_lookups` drift from 6-7 to 10-12 rounds.
- **The final call** - a stop sets `final_answer` and adds `FINAL_GUIDANCE`; the next `chat_node` call is the normal call with the tools still bound (a tools-less call ignored the turn's results), so `final_reply()` drops any tool calls it still makes (logged "Turn final answer dropped tool calls"). The guidance (`final_guidance(stop_facts)`) names the limit in plain words (`stop_facts`: e.g. "the $0.40 cost limit for one reply, after 10 tool rounds in 54 s ($0.402 spent)", kept in the state) and asks for the answer, one sentence on why it stopped and what used the budget, and what Continue would do and do differently. **A final call that only asks for tools** (no text) gets one retry on a model with no tools at all (logged "Turn final answer retried without tools"): the tools stay bound, so "tools are off" was only an instruction, and on Nov 11 2026 the Daily Briefing's final round asked for one more calendar read and the user got an empty reply. The retry sends the turn as plain text (`final_prompt`: the request, each tool result cut to 8,000 characters, 60,000 in all) - the earlier tools-less attempt passed the raw tool calls and results, which such a model can't read. With no system prompt of its own, its system message restates the untrusted-content rule, and the request and every tool result sit in blocks fenced with a random per-run code (`<<<tool-result <code> name>>>`), so a result can't pose as the user (security review). Its cost is added to the turn's (`turn_cost_usd`), and the answer carries both calls' tokens (`add_usage`) - a batch turn's saved cost sums its final messages, and the replaced tools-only reply was billed too (dropped from `message_costs` until Nov 23 2026). Retries of a failed call (`with_retry`, the fallback model) add nothing: a call that raised returned no usage. An empty reply after that gets `fallback_line(stop_facts)` ("I stopped before finishing: I reached <the limit>..."; `FALLBACK_LINE` without facts). `should_continue` ends the turn on `final_answer`. An interjection still reaches the model alongside the stop. Streaming saves the streamed chunks, not `final_reply`'s result, so the `turn_stop` event also lists the dropped call ids (their `tool_start` gets a `tool_end`, and they leave `result_messages`) and the fallback line for an empty reply, which the processor streams as a token.
- **Recursion limit** - each round is 3 graph steps, so `get_graph_config()` raises `AGENT_RECURSION_LIMIT` (a floor) to 3 x the backstop + 3: the backstop always fires first and a long turn answers instead of raising `GraphRecursionError`.
- **Pricing** - `chat_node` gets the turn's `model_name` from the graph (the Gemini client has no attribute for it) and prices each call with it, or with the fallback that answered.
- **Loop detector** ([tool_loops.py](../../src/agent/tool_loops.py)) - a call is its tool name + canonical args (`call_signature`). After `TURN_LOOP_BLOCK_AFTER` failures the same call gets a blocking error instead of running; a successful write resets the counts. Rounds alternating A-B-A-B get one warning. A byte-identical repeat result of `TURN_DUPLICATE_RESULT_MIN_CHARS` (2000)+ chars gets an "unchanged" note but keeps its content - the earlier copy was already aged to 2000 chars, and the model may have refetched to read past the cut.

Logs: "Turn budget stop" (reason, tool_rounds, elapsed_s, cost_usd, context_cost_usd), "Turn wrap-up notice", "Turn batching hint", "Tool loop blocked", "Tool loop A-B-A-B warning". The reason travels as `response_metadata["turn_stop"]` (batch) or a custom `turn_stop` stream event into `usage_info["stopped_by"]` and the `message_costs.stopped_by` column (migration 0084 backfilled `rounds` for old capped turns). The regular review checks the mix ([regular-review.md](../regular-review.md)).

## Stopped-Early Replies

A turn a budget stopped answered once with what it had, so the reply may be partial. It is flagged `stopped_early` - `bool(stopped_by)`; for loaded messages `get_stopped_early_message_ids()` in [db/models/cost.py](../../src/db/models/cost.py), one query per page - on the stream `done` event, the batch response and loaded message lists (`serialize_messages_for_response()`). The UI shows "Stopped before finishing - this answer may be incomplete." with a **Continue** button on the latest reply, which dispatches the existing `message:continue` re-run ([messages/stopped-early.ts](../../web/src/components/messages/stopped-early.ts)).

## Stop Checkpoints

Pressing Stop ends the turn server-side ([cancellation.py](../../src/agent/cancellation.py); flow in [Chat and Streaming](../features/chat-and-streaming.md#stop-streaming)). The turn's `CancelToken` is looked up by request id, and these checkpoints read it:

| Checkpoint | Effect |
|---|---|
| Token loop in `ChatAgent.stream_chat_events` | Stops consuming model output; the text so far becomes the reply and the `final` event carries `stop_reason: "user"` |
| Start of `chat_node`, each retry attempt, and every streamed token of the model call (`CancelOnToken` callback) | No further model call; a running one is aborted mid-stream |
| Start of `check_tool_results` | The round that just finished is the last one |
| `execute_code` (cancel callback) | Kills the running user program in the session container - every process except PID 1 (`docker-init`), its oldest child (the keep-alive command) and the killer, so children and orphans of user code die too; the exec runs on its own daemon thread, never the stop poller. A Stop before the run starts raises `TurnCancelled` (re-raised past the tool's broad `except`) |
| Browser batches (`run_batch`) | No further steps |

The per-token check matters: LangGraph runs nodes on a background executor, and closing the graph stream **waits** for the running node - without aborting inside the node thread, a Stop would block until the model finished (every token billed). `chat_node` merges `CancelOnToken` into its *inherited* callback manager (`_with_cancel_callback`); replacing the callbacks instead drops LangGraph's streaming handler and the model stops streaming. Remaining latency: time to the first token, and a retry backoff already sleeping.

A checkpoint raises `TurnCancelled`. Like `ApprovalRequestedException` it is control flow: `_handle_tool_errors` re-raises it (an error ToolMessage would let the turn continue), and `delegate_task` re-raises it past its broad exception handler, so a subagent's checkpoint ends the parent turn. `stream_chat_events` catches it and finishes the turn normally with the partial text. Autonomous runs and batch mode have no registered token, so every checkpoint is a no-op there. Tools without a checkpoint (search, fetch, integrations) run to completion - bounded by `TOOL_TIMEOUT_SECONDS` - and the next checkpoint ends the turn.

## Key Files

- [graph.py](../../src/agent/graph.py) - graph construction and `should_continue` routing; [graph_state.py](../../src/agent/graph_state.py) - `AgentState`
- [chat_node.py](../../src/agent/chat_node.py) - `chat_node` (retries, Stop, model fallback); [chat_model.py](../../src/agent/chat_model.py) - `create_chat_model`, fallback tier; [tool_result_aging.py](../../src/agent/tool_result_aging.py) - shrinking consumed results
- [tool_node.py](../../src/agent/tool_node.py) - tool node (permissions, approval ordering, result stripping); [tool_round_check.py](../../src/agent/tool_round_check.py) - `check_tool_results`
- [graph_cache.py](../../src/agent/graph_cache.py) - `get_compiled_graph`, the compiled-graph LRU
- [agent.py](../../src/agent/agent.py) - `ChatAgent`, `stream_chat_events()`, `chat_batch()`
- [retry.py](../../src/agent/retry.py) - `with_retry`, `is_transient_error`
- [interjection.py](../../src/agent/interjection.py) - mid-run steering carrier
- [tools/turn_usage.py](../../src/agent/tools/turn_usage.py) - per-turn tool-call counts behind search escalation and the fetch nudge
- [turn_budget.py](../../src/agent/turn_budget.py) - limits, the stop and the final reply; [tool_loops.py](../../src/agent/tool_loops.py) - the loop detector
- [messages/stopped-early.ts](../../web/src/components/messages/stopped-early.ts) - stopped-early note + Continue
- [config.py](../../src/config.py) - `AGENT_MAX_TOOL_RETRIES`, `TURN_*` (turn budgets), `AGENT_AGED_TOOL_RESULT_MAX_CHARS`, `AGENT_TOOL_RESULTS_BUDGET_CHARS`, `AGENT_MAX_RETRIES`, `AGENT_MODEL_SDK_MAX_RETRIES`, `AGENT_RETRY_*`, `WEB_SEARCH_ESCALATE_MAX_SOURCES`

## Testing

- [test_graph.py](../../tests/unit/test_graph.py) - self-correction, routing, graph structure; [test_tool_round_check.py](../../tests/unit/test_tool_round_check.py) - every `check_tool_results` branch with its exact guidance; [test_turn_budget.py](../../tests/unit/test_turn_budget.py), [test_tool_loops.py](../../tests/unit/test_tool_loops.py) - budgets, the final call and the loop detector; [test_stopped_by.py](../../tests/integration/test_stopped_by.py) - the reason end to end
- [test_retry.py](../../tests/unit/test_retry.py), [test_retry_status.py](../../tests/unit/test_retry_status.py) - backoff and the `retry` event; `web/tests/unit/streaming-retry-status.test.ts` for the UI line
- [test_tool_efficiency.py](../../tests/unit/test_tool_efficiency.py) - fetch nudge, per-call search counting and composite actions
- [test_search_escalation.py](../../tests/unit/test_search_escalation.py) - repeat single-query `web_search` runs as `research`
- [test_stopped_early.py](../../tests/unit/test_stopped_early.py), `web/tests/unit/stopped-early.test.ts` - stopped-early flag and note
- [test_routes_interject.py](../../tests/integration/test_routes_interject.py) - mid-run steering

## See Also

- [Conversation Context](conversation-context.md) - history enrichment and compaction
- [Chat and Streaming](../features/chat-and-streaming.md) - turn setup, SSE pipeline, resume
- [Agent Tools](../features/agent-tools.md) - tool binding, permissions, adding a tool
- [Standing Chats and Jobs](../features/agents.md) - scheduled runs of the same graph
