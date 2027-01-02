# Chat and Streaming

How a chat turn runs end to end: request setup shared by batch and streaming, the SSE pipeline and its recovery paths (placeholder, resume, outbox), and the frontend send / re-run flows. The agent loop itself is in [Agent Graph](../architecture/agent-graph.md), what it sees of the past in [Conversation Context](../architecture/conversation-context.md), and the thinking trace and source chips in [Thinking Indicator and Source Chips](thinking-and-sources.md).

## Model API Integration

### Models
A chat runs on a slot (Fast, Balanced, Advanced; `DEFAULT_SLOT` picks the default)
that the active provider serves with one of its models ([model-providers.md](model-providers.md)).
`Config.MODELS` sets per-model options: `thinking_level` for native reasoning (on
OpenAI it maps to `reasoning.effort`); the freshness gate lowers it per
turn for easy regular-chat turns ([Current Facts](freshness.md#thinking-level-per-turn)).

### Response Format
Gemini may return content in various formats:
- String: `"response text"`
- List: `[{'type': 'text', 'text': '...', 'extras': {...}}]`
- Dict: `{'type': 'text', 'text': '...'}`

Use `extract_text_content()` in [content.py](../../src/agent/content.py) to normalize.

### Parameters
- `thinking_level`: Controls reasoning (minimal/low/medium/high)
- Temperature: Keep at 1.0 (Gemini 3 default)

## Chat Turn Lifecycle

Chat endpoints ([routes/chat.py](../../src/api/routes/chat.py), all under `/api`):

| Endpoint | Purpose |
|----------|---------|
| `POST /conversations/<id>/chat/batch` | One request, one complete reply |
| `POST /conversations/<id>/chat/stream` | Same turn over SSE |
| `POST /conversations/<id>/chat/stop` | Stop the running turn and keep what it wrote ([Stop Streaming](#stop-streaming)) |
| `POST /conversations/<id>/chat/finish-now` | Cut a running [deep research](deep-research-pipeline.md#deadlines-finish-now-and-stop) run and write the report now (`{message_id}`, kv flag like Stop) |
| `POST /conversations/<id>/chat/interject` | Mid-run steering: guidance for the turn that is running (see [Agent Graph](../architecture/agent-graph.md#self-correction-node)) |
| `GET /conversations/<id>/chat/stream/<message_id>/resume?after_seq=N` | Replay + tail an in-flight stream ([Resumable Streams](#resumable-streams)) |

Both chat modes share one turn setup in [chat_turn.py](../../src/api/helpers/chat_turn.py).
They used to carry separate copies that drifted (batch built agent goals without
the stock briefing prompt, never cleared contextvars when the turn raised, and the
streaming producer re-set a hand-picked subset of them):

1. **`prepare_turn(user, data, conv_id)`** → `PreparedTurn`: loads the conversation,
   ORs the persisted and requested anonymous-mode flags, validates files, dedupes
   `client_message_id` (409 on a repeat), saves the user message (or, for a re-run,
   resolves the anchor message - no new row), clears any stale interjection, and builds
   the enriched history.
2. **`build_turn_context(user, turn, request_id)`** → `TurnContext`: planner dashboard,
   the standing-chat context of an agent or program chat (`load_standing_context()`), the
   conversation facts, and the compacted history
   ([Conversation Context](../architecture/conversation-context.md)).
3. **`TurnContext.apply()` / `clear()`** own **every** per-turn contextvar (request id,
   message files, conversation, location, planner dashboard, the standing chat's kv
   namespace). Contextvars do not cross threads, so the streaming producer calls
   `apply()` again in its own thread. A new contextvar a tool reads must be added to
   both methods - see [Agent Tools](agent-tools.md#three-layers-decide-tool-availability).
4. `create_agent()` + `agent_call_kwargs()` build the `ChatAgent` and its arguments.

**One send at a time starts a turn** (Jan 2 2027, `_start_turn()` in
[chat.py](../../src/api/routes/chat.py)): the check for a running turn,
`prepare_turn()` and `mark_turn_in_flight()` (the reply's empty placeholder, which
makes the turn visible to that check) run under a claim per conversation in `kv_store`
([turn_start.py](../../src/api/helpers/turn_start.py), namespace `turn_start`), so it
holds across workers. Two sends at once both found nothing running and started parallel
turns; the second now waits for the first one's placeholder and steers that turn. The
claim ends before the context is built (the slow part). A send waits at most 5 s and
then goes ahead unclaimed; a dead worker's claim expires after 30 s. A wait logs "Send
waited for another send's turn to start" with `waited_ms` and `claimed`.

**Batch** (`chat_batch`): `apply()` → `ChatAgent.chat_batch()` → `save_message_to_db()`
([chat_save.py](../../src/api/helpers/chat_save.py), filling that placeholder) →
`build_chat_response()` → `clear()` in `finally`, which deletes the placeholder of a
turn that saved nothing. Before Oct 2026 a batch turn left no trace while it ran:
during a ~170 s stall each new send from the phone started a parallel turn, and the
stale reply - inserted at the end - landed after all of them. The placeholder makes
the turn steerable, lets other devices follow it, and keeps the reply under its
question. The page that sent it does not follow it as another device's turn
(`followRemoteStream` skips a conversation with an `inflight-batch-turns` entry;
`resumeInflightBatchIfAny` waits for that reply).
Re-opening the chat mid-turn reloads its history, and once the server has saved the
reply that history already shows it: `renderBatchReply`
([batch-send.ts](../../web/src/core/batch-send.ts)) skips a reply already on screen
(Dec 2026: it was appended twice with the same `data-message-id`; the store's
`appendMessage` already replaced by id). Test: `batch-reply-already-shown.test.ts`.

Once the reply is stored, nothing that follows can undo it: cost, title, cards, facts
and the memory review each run in `_follow_up()`, which logs a failure ("Reply saved,
but a follow-up step failed") and goes on, and `delete_empty_message()` only deletes a
placeholder that is still empty. A save that fails before that returns None: no "your
answer is ready" push, and the tool results go back for the cleanup thread's retry.

**Streaming** (`chat_stream`): `create_stream_generator(user, turn, ctx)` returns the SSE
generator. The work is split three ways:

| Module | Role |
|--------|------|
| [stream_producer.py](../../src/api/helpers/stream_producer.py) | `stream_events()` runs the agent in a background thread (`turn.apply()`, then `stream_chat_events()`), journals and queues events; `cleanup_and_save()` saves the turn when the client-facing generator could not |
| [chat_streaming.py](../../src/api/helpers/chat_streaming.py) | The client-facing generator: `StreamContext`, the `user_message_saved` event, the unused placeholder's removal |
| [stream_consumer.py](../../src/api/helpers/stream_consumer.py) | `relay_events()`: queue relay with keepalives, timeout and error handling |
| [stream_finalize.py](../../src/api/helpers/stream_finalize.py) | `finalize_stream()` saves the turn and sends `done` |

Both paths put `stopped_early` on the reply when a turn budget stopped the turn
(the reason rides a custom `turn_stop` stream event or the reply's
`response_metadata["turn_stop"]` into `usage_info["stopped_by"]`;
[Stopped-Early Replies](../architecture/agent-graph.md#stopped-early-replies)).

**Turn timing (Nov 15 2026).** Every turn records where its time went in
`usage_info["timing"]`, saved as `message_costs.turn_timing` (JSON): `first_token_ms`
(streamed turns: from the agent taking the turn, before the prompt is built, to the
first reply text sent), `gate_ms` and `lookup_ms` (the freshness gate and its prefetch),
`model_ms` / `model_calls` / `finish_reason` (every chat-node model call, timed in
`_invoke_model` through the graph config's `configurable["model_timing"]`, so a
delegate's or subagent's own calls are not counted), `gate_lookup` and `thinking`.
`TurnClock` in [turn_usage.py](../../src/agent/turn_usage.py) builds it.

**Grounding.** Both paths run the post-answer [grounding check](grounding.md) on
web-tool turns before saving. Streaming emits a `grounding_started` event between
the last token and `done` while the verifier runs (the client shows the footer's
"checking" state); the text is never changed. The verdicts ride
`usage_info["grounding"]` into `save_message_to_db`, are stored in
`messages.annotations` / `messages.grounding`, and come back as `annotations` and
`grounding` on `MessageResponse` (loaded messages), `ChatBatchResponse` and the
stream `done` event (schemas in [schemas/chat.py](../../src/api/schemas/chat.py);
all three are filled by `add_grounding()` in [api/utils.py](../../src/api/utils.py)).
Both are omitted on unchecked messages, and a check that failed has `grounding`
only (`checked: false`); in the generated client types unset
optional fields may be `null`. Later turns see the unsourced and contradicted
claims as the `grounding` key of that message's `MSG_CONTEXT`
([Conversation Context](../architecture/conversation-context.md)); the history text
stays clean.

**Deep research.** A request with `deep_research` (an offer's final plan) runs
the [deep research](deep-research-pipeline.md) pipeline as the turn: `prepare_turn()`
starts the plan before saving the user message, and the producer runs
`run_deep_research()` instead of `stream_chat_events()`, with
`TurnContext.timeout_seconds` = `DEEP_RESEARCH_RUN_TIMEOUT_SECONDS`. It is
**stream-only**: the batch endpoint rejects it with 400 and the client sends it
over the stream even with streaming off. The run emits `research_plan`,
`research_item`, `research_finding`, `research_sources` and `research_writing`
(listed in `FORWARDED_EVENT_TYPES` in stream_consumer.py and journaled) before
its report tokens. Assistant messages carry `research` (`{offer}` or `{run}`,
`add_research()`) on loaded messages, the batch response and `done`; user
messages the app sent for the user (Look it up, Start, Continue, a quick action...) carry `action`
(`ChatRequest.action`, `add_action()` on loaded messages) and render as action
rows.

**Artifacts.** A successful `create_artifact` / `update_artifact` result yields
an `artifact {id, version, title}` event (forwarded and journaled) that places
the [artifact](artifacts.md) frame mid-stream. Assistant messages carry
`artifacts: [{id, version, title}]` (`add_artifacts()`) on loaded messages, the
batch response, the live `done` and the resume `done`.


## Streaming Architecture

### Stop Streaming

Clicking the stop button ends the turn **on the server** within about a second, keeps the text produced so far, and bills no further work.

**How it works:**

1. **Button transformation**: When streaming starts for the current conversation, the send button transforms to a stop button (red square icon with `.btn-stop` class)
2. **Stop request**: once `user_message_saved` has arrived (the server has the turn), Stop sends `POST /api/conversations/<id>/chat/stop` with `{message_id}` (the turn's assistant message id) and **keeps reading the stream** (`requestServerStop()` in [stream-session.ts](../../web/src/core/stream-session.ts), registered on the live stream and on the reload-resume reader via `setStopHandler()`). Before that ack (Nov 14 2026) Stop names the turn by the sent message instead - `{client_message_id}` - and keeps reading too: the route stops the turn if it is already running, and otherwise leaves a pending Stop (namespace `cancel_pending`, expiring after `PENDING_STOP_TTL_SECONDS`, 60 s) that the turn adopts when it saves its placeholder (`adopt_pending_stop`). Before, Stop aborted the reader as a failed send while the server kept generating. While files still upload the server can't have the turn, so Stop cancels the upload at once and leaves no pending Stop. A send the server never confirmed shows Not sent with Retry / Discard after a Stop (until Dec 27 2026 it stayed "sending" for good). A re-run (regenerate/continue) sends no message id and still aborts.
3. **Cross-worker signal**: the route writes a kv flag (namespace `cancel`, key = conversation id, **value = the turn's message id**) - it may land on a different gunicorn worker than the one running the turn. The producer thread owns a `CancelToken` registered by request id; a poller thread checks every `CANCEL_POLL_INTERVAL_SECONDS` (0.5) whether the flag names *this* turn and cancels the token ([cancellation.py](../../src/agent/cancellation.py)). The value scoping means a Stop sent after a turn ended never matches the next one, and an older turn still running server-side (its client aborted before the ack) neither reacts to nor clears the current turn's Stop; each turn clears only its own flag at the end. A Stop that lands after its turn ended (or a Finish now, or a pending Stop never adopted) has no turn left to clear it: every turn's end sweeps the user's `cancel`, `cancel_pending` and `deep_research_finish` rows older than `STALE_FLAG_MAX_AGE_SECONDS` (a day, far above any turn; `sweep_stale_flags`, logged as "Stale stop flags swept"), and a hard-deleted chat takes its flags with it (trigger, migration 0102). On cancel the producer emits a `stopping` event at once - no events flow while a tool runs, and the client's grace timer must not cut off the done that follows at the next checkpoint. The event is journaled (recorded from the poller thread; `StreamJournal` is locked), so a reader resumed after a reload gets it too
4. **Checkpoints** end the turn - the token stream, `chat_node`, `check_tool_results`, `execute_code`, browser batches; see [Agent Graph - Stop Checkpoints](../architecture/agent-graph.md#stop-checkpoints)
5. **Save**: the `final` event carries `stop_reason: "user"`; the normal save path stores the partial reply (or "Stopped before answering." when nothing streamed yet) with `messages.stop_reason` in the same write. Cost covers the tokens actually used. The placeholder text stays in model history (the model should know the turn was cut off) but is not title material: first-turn title generation sees only the user's message. Files from a tool that finished after Stop (e.g. an image) are attached to the stopped reply - intended: the work was done and paid for. No "Your answer is ready" push for a stopped reply - the user was there
6. **UI**: once Stop is accepted, the conversation's `activeRequests` entry gets `stopping: true`: the button stays a Stop button but disabled and still, labelled "Stopping…", and sending is blocked with a toast (steering a turn that is ending would save a message nobody answers) until the done event clears the entry. The `done` event (and the resume endpoint's done, and loaded message lists) carries `stop_reason: "user"`; the reply shows the stopped-early note labelled "Stopped." with **Continue** (the existing `rerun_mode: "continue"`). A "Response stopped." toast confirms
7. **Fallback**: if neither `stopping` nor `done` arrives within `STOP_DONE_GRACE_MS` (5 s, [config.ts](../../web/src/config.ts)) the reader is aborted (live and reload-resume readers alike); the partial bubble stays (marked incomplete) and sync later loads the saved message
8. **Batch turns** (streaming off, Dec 21 2026): Stop shows for a batch turn that sent a message (`stoppable` on its `activeRequests` entry; a rerun sends none) and posts `{client_message_id}`. The batch route registers the turn's cancel token, adopts a Stop pressed before it started and polls the flag (`watch_batch_stop` in [stream_producer.py](../../src/api/helpers/stream_producer.py)); a stopped turn saves "Stopped before answering." with `stop_reason: "user"`, which the batch response carries. Without a token stream the model's answer arrives whole, so Stop lands at the turn's next checkpoint (before another model call or tool round): it ends a long tool loop, not a single slow answer.

**Key files:**
- [store.ts](../../web/src/state/store.ts) - `streamingConversationId` state
- [api/chat.ts](../../web/src/api/chat.ts) - Abort handling
- [MessageInput.ts](../../web/src/components/MessageInput.ts) - Button transformation
- [active-requests.ts](../../web/src/core/active-requests.ts) - Abort flow (per-request AbortControllers, `swapAbortController`)

**Race conditions handled:**

| Condition | Handling |
|-----------|----------|
| Stop clicked while done event processing | Done event clears streaming state; stop button disappears before click possible |
| User switches conversations during streaming | Stop button only shows for current streaming conversation |
| Rapid stop/send clicks | Button state controlled by store subscription; mode check in click handler |
| Stream naturally completes | `setStreamingConversation(null)` in finally block reverts button |
| Multiple conversations streaming in background | Only `streamingConversationId === currentConversation.id` shows stop button |

### Streaming Graceful Degradation

The streaming implementation handles server restarts gracefully:
- LangGraph uses a `ThreadPoolExecutor` internally for graph execution
- During server restart, the executor shuts down while streaming may still be in progress
- This raises `RuntimeError: cannot schedule new futures after shutdown`
- The `stream_chat_events()` method catches this specific error and continues with accumulated content
- The final event is still yielded with whatever content was accumulated before the interruption
- This allows partial responses to be saved to the database even during restarts

### Stream Recovery with Placeholder Message Pattern

When streaming responses, the connection can drop mid-stream (network issues, proxy timeouts, client disconnects). To handle this gracefully, we use a **placeholder message pattern** with pre-generated IDs:

**How it works:**

1. **Save placeholder to DB**: `mark_turn_in_flight()` saves an empty assistant message as the turn starts, so `GET /api/messages/{id}` returns 200 from the start
2. **Its ID is the reply's**: `StreamContext.expected_assistant_msg_id` (a new UUID if the placeholder could not be saved)
3. **Send ID early**: The ID is included in the `user_message_saved` SSE event, sent at the very start of streaming
4. **Frontend stores ID**: The frontend captures this ID in `StreamingState.expectedAssistantMessageId`
5. **Update placeholder on completion**: When streaming finishes, `save_message_to_db()` calls `db.update_message_content()` to fill in the placeholder with final content
6. **Clean up on failure**: If an error occurs with no content, the placeholder is deleted via `db.delete_empty_message()`
7. **Recovery on failure**: If the stream ends without a `done` event, the frontend can fetch the specific message by its known ID — and since the placeholder exists, the fetch succeeds immediately

**Why pre-generated IDs + placeholders?**

Without a known ID, the frontend would have to fetch "recent messages" and guess which one is the response - creating race conditions if:
- Another message arrives (from another tab/device)
- The user quickly sends another message
- Multiple streams complete around the same time

Without placeholders, the frontend would get 404s until the message is saved at stream end, requiring multiple retries. With placeholders, the message exists in DB from the start — recovery shifts from "find the message" to "wait for content to arrive."

**Recovery flow (missing done event):**

```
Stream starts → placeholder saved to DB → user_message_saved event (includes ID)
     ↓
[Connection drops during thinking/tokens]
     ↓
Stream ends without done event
     ↓
Frontend detects missing done event
     ↓
Phase 1: GET /api/messages/{id} → 200 (placeholder found instantly)
     ↓
Phase 2: Message empty? Poll for content (~120s, covers long tool chains)
     ↓
Content arrives: Display recovered message
Content never arrives: Show "Response may be incomplete" warning
```

### Content Recovery in Done Event

Even when the stream completes successfully, token events can be lost during transmission (network hiccups, iOS Safari connection issues, proxy buffering). To handle this, the `done` event includes the full message content:

```json
{
  "type": "done",
  "id": "message-uuid",
  "created_at": "2024-01-24T12:00:00.000Z",
  "content": "The full message content...",
  ...
}
```

**Recovery flow (missing tokens):**

```
Stream starts → thinking events arrive → [tokens lost] → done event arrives
     ↓
Frontend receives done event but has no accumulated content
     ↓
Frontend detects: event.content exists but state.fullContent is empty
     ↓
Frontend renders content from done event instead
     ↓
Message displays correctly despite lost token events
```

This belt-and-suspenders approach ensures the message content is always available, even if individual token events were lost during streaming.

**Key files:**
- [chat_streaming.py](../../src/api/helpers/chat_streaming.py) - `StreamContext.expected_assistant_msg_id`, `_yield_user_message_saved()`, placeholder lifecycle
- [stream_finalize.py](../../src/api/helpers/stream_finalize.py) - `finalize_stream()` fills the placeholder and builds `done`
- [message.py](../../src/db/models/message.py) - `update_message_content()`, `delete_empty_message()`
- [stream-recovery.ts](../../web/src/core/stream-recovery.ts) - Two-phase `fetchMessageWithRetry()` (Phase 1: find, Phase 2: content poll)
- [stream-resume.ts](../../web/src/core/stream-resume.ts) - `handleMissingDoneEvent()`; [stream-session.ts](../../web/src/core/stream-session.ts) - `StreamingState.expectedAssistantMessageId`
- [conversation_messages.py](../../src/api/routes/conversation_messages.py) - `GET /api/messages/<message_id>` endpoint, placeholder filtering

**Other uses for pre-generated IDs:**
- **Idempotent saves**: The cleanup thread and main generator both use the same ID, preventing duplicates. The cleanup thread waits for the producer at least `STREAM_CLEANUP_THREAD_TIMEOUT_SECONDS` (600) or the turn's own deadline plus `CLEANUP_GRACE_SECONDS` (120), whichever is longer: a fixed 600 s abandoned a deep-research run (900 s) - or a chat turn near its own 600 s - and its reply was lost when the client had gone (Dec 18 2026, codebase review)
- **Reliable done event**: `finalize_stream` fetches by known ID instead of "last message"
- **Audit trails**: Message lifecycle can be tracked from stream start to completion

### Generator vs Cleanup Thread Synchronization

The streaming architecture has two paths that can save the assistant message:
1. **Generator path**: The main streaming generator calls `finalize_stream()` ([stream_finalize.py](../../src/api/helpers/stream_finalize.py)) when complete
2. **Cleanup thread path**: `cleanup_and_save()` ([stream_producer.py](../../src/api/helpers/stream_producer.py)) waits for the producer thread and saves if needed

This dual-path design ensures messages are saved even if the client disconnects, but creates a race
condition where both paths might try to save the same message simultaneously.

**Synchronization mechanism:**

```python
# In StreamContext
save_lock = threading.Lock()           # Atomic check-then-save
generator_done_event = threading.Event() # Signal from generator to cleanup
final_results["saved"] = False         # Track if message was saved
```

**Why generator has priority:**
- Generator can send the `done` SSE event to the client with the saved message
- Cleanup thread can only save, not notify the client
- If generator saves first, client gets proper confirmation

**Flow:**

```
Generator thread                    Cleanup thread
     |                                    |
     |  (streaming tokens...)             |
     |                                    | wait for stream thread
     |  acquire save_lock                 |
     |  save message                      |
     |  set saved=True                    |
     |  release save_lock                 |
     |  set generator_done_event    -->   | event received
     |  send done event to client         | return (no save needed)
     |                                    |
```

**Timeout fallback:**
If the generator hangs or crashes, the cleanup thread has a timeout
(`STREAM_CLEANUP_WAIT_DELAY_SECONDS`) after which it will acquire the lock and save if `saved=False`.

**A turn cut off after the client left** (Dec 16 2026): the producer keeps the streamed text itself
(`keep_partial()`: the text plus a marker saying why it stopped - an error, the timeout, or
`STREAM_OVERLOADED_MARKER` when the provider ran out of capacity), so the cleanup thread saves it when
no generator is left. Before, only the live connection's generator kept partials: two answers Azure
cut off after the browser had moved to the resume endpoint were lost, and the app waited two minutes
on an empty reply. A turn that failed before any text has its placeholder deleted by the cleanup
thread (`StreamContext.discard_placeholder()`), so a resumed reader gets RESUME_FAILED at once.

**Key files:** [chat_streaming.py](../../src/api/helpers/chat_streaming.py) (`StreamContext`), [stream_producer.py](../../src/api/helpers/stream_producer.py) (`cleanup_and_save()`, `keep_partial()`)

### Streaming Data Flow (components that change together)

The producer/consumer pipeline (see [Chat Turn Lifecycle](#chat-turn-lifecycle)) has several parts that are tightly coupled — changing the shape of streamed events or the accumulated state means updating **all** of them in lockstep, or the stream silently loses data:

```
stream_events()        → event_queue → relay_events() → relay_event() → finalize_stream()   → save_message_to_db()
(stream_producer.py)                   (stream_consumer.py)              (stream_finalize.py)   (chat_save.py)
```

1. `StreamContext` class ([chat_streaming.py](../../src/api/helpers/chat_streaming.py)) — holds the accumulated state (content, thinking, IDs, journal) for the stream
2. `stream_events()` ([stream_producer.py](../../src/api/helpers/stream_producer.py)) — the producer thread: `turn.apply()`, runs `stream_chat_events()`, journals and pushes events onto `event_queue`
3. `relay_event()` ([stream_consumer.py](../../src/api/helpers/stream_consumer.py)) — translates each queued event into the client-facing SSE payload
4. `finalize_stream()` ([stream_finalize.py](../../src/api/helpers/stream_finalize.py)) — final processing / `done` event after the queue drains
5. `StreamContext.start_threads()` — starts the producer and the `cleanup_and_save()` thread
6. `save_message_to_db()` in [chat_save.py](../../src/api/helpers/chat_save.py) — persists the assistant message (`result_messages: list[Any]` of LangChain `BaseMessage` objects)
7. All mock return values in the integration tests (they stub these return types)

### Resumable Streams

Generation always survived a client disconnect (the producer thread plus the cleanup-thread save complete the turn regardless). Resumable streams add the ability for a reconnecting client to **replay what it missed** and keep tailing the same in-flight turn.

**Stream journal.** The producer journals every client-facing SSE event to the `stream_journal` table (migration [0035_add_stream_journal.py](../../migrations/0035_add_stream_journal.py)) via `StreamJournal` in [stream_resume.py](../../src/api/helpers/stream_resume.py), keyed by assistant `message_id` with a monotonic `seq`. Writes are batch-flushed (by count or interval) and old rows are TTL-swept at journal start. Journaling is **best-effort** — a journal failure logs a warning and never breaks the live stream.

**Why DB-backed?** A resume request may land on a **different gunicorn worker** than the one still generating, so an in-memory buffer would be invisible to it. Persisting to SQLite makes the journal cross-worker.

**Resume endpoint.** `GET /api/conversations/<conv_id>/chat/stream/<message_id>/resume?after_seq=N` (`chat_stream_resume` in [routes/chat.py](../../src/api/routes/chat.py), generator `stream_resume_events` in [stream_resume.py](../../src/api/helpers/stream_resume.py)). It replays journaled rows with `seq > after_seq`, then tails the journal until the producer's `stream_end` marker, then waits briefly for the saved message and synthesizes a `done` event from it. If the placeholder is gone (failed turn) or the stream stalls with no terminal marker, it emits `{"type": "error", "code": "RESUME_FAILED"}`.

**A turn whose worker died** (a restart mid-turn) leaves its empty placeholder and an unterminated journal. On RESUME_FAILED the client drops the bubble and offers **Retry** at once, in a note under the question (`offerReplyRetry` in [stream-resume.ts](../../web/src/core/stream-resume.ts); no poll recovery - nothing was saved, on every path since Dec 16 2026, `dropDeadTurn`; another device's turn is just dropped). The next turn in the conversation deletes the dead placeholder first (`discard_dead_placeholders` in [turn_steering.py](../../src/api/helpers/turn_steering.py), called from `prepare_turn`), so the retry's regenerate finds the chat ending on the user's message and the empty row never enters history. A chat opened after the resume window (no live turn to follow) gets `lost_reply: true` on `GET /conversations/<id>` (`has_lost_reply`), and the open offers the same Retry (`offerLostReplyRetry`). Dead means its worker process is gone, older than the longest a turn runs, or a journal stalled past `STREAM_RESUME_STALL_SECONDS` without `stream_end` - a batch turn journals nothing, so without an owner only its age counts (it may run up to `CHAT_TIMEOUT_SECONDS`).

**The turn's worker** ([turn_owner.py](../../src/api/helpers/turn_owner.py), Nov 14 2026): a turn records its worker's pid in `kv_store` (namespace `turn_owner`, the system user) when it saves its placeholder, stream or batch; a pid that no longer exists - every worker runs on one host - proves the turn dead at once. `running_turn_id`, `_is_dead_placeholder` and the resume loop (checked every 3 s of silence) consult it before the stall window; the records are swept with the journal. Before it, a worker killed by a native crash left a turn that steering, resume and Retry treated as live for up to 180 s: a follow-up sent ~100 s after the crash was saved as steering for the dead turn and never answered. `/chat/interject` now answers 409 (`details.reason: "turn_not_running"`) when the conversation's placeholder belongs to a dead turn; the client says the reply stopped and keeps the text, and the next send - the resume has failed by then - starts a new turn. A conversation with no placeholder yet (a turn still starting) is steered as before.

**What a lost turn already did** ([lost_actions.py](../../src/api/helpers/lost_actions.py)). A turn can die after a write: a deploy gives running turns `GUNICORN_GRACEFUL_TIMEOUT_SECONDS` (120 s; gunicorn's own 30 s default killed tool turns, p90 ~42 s), and a model can fail after a tool round and before any text. Retry used to answer the question again with no record of the write, so a Todoist task or calendar event could be created twice. Whenever an empty reply is discarded - dead (`discard_dead_placeholders`) or failed (the stream's placeholder cleanup) - its journal's `tool_start`/`tool_end` events for `SIDE_EFFECT_TOOLS` are kept in `kv_store` (namespace `lost_actions`, per conversation, keyed by reply id because two cleanup paths may discard the same reply). The conversation's next turn pops them and its agent text ends with a `[SYSTEM GUIDANCE]` note: these actions already ran (finished, or cut off mid-call), check the current state before repeating any, tell the user what was done. Only the agent sees the note - the saved message and the title use the user's text. A batch turn journals nothing, so it leaves no record; a new tool that writes must join `SIDE_EFFECT_TOOLS`.

**Client reconnect.** `tryResumeStream` in [stream-resume.ts](../../web/src/core/stream-resume.ts) tracks `state.lastSeq` from each `event.seq` and reconnects with `after_seq=lastSeq`. This is what makes mobile network handoffs (wifi ↔ cellular, backgrounding) recover live progress instead of only polling for the final message.

**Invariants (violating these re-introduces fixed bugs):**

- **Any NEW SSE event type must be added to `JOURNALED_EVENT_TYPES`** in [stream_resume.py](../../src/api/helpers/stream_resume.py), or it will not be journaled and therefore won't replay on resume. (Current set: `token`, `thinking`, `tool_start`, `tool_detail`, `tool_end`, `timeout`, `stopping`, `grounding_started`, the `research_*` events and `artifact`.) A forwarded agent event must also be in `FORWARDED_EVENT_TYPES` in [stream_consumer.py](../../src/api/helpers/stream_consumer.py), or the consumer drops it live. The one deliberate exception is `retry`: a momentary status that a resumed client has no reason to replay. The `done`/`final` result is intentionally **not** journaled — it isn't reliably JSON-serializable and is instead rebuilt from the saved message.
- **A finished reply is built and shown in one place** (Dec 2026: a reconnected reply lost its proposal cards, note changes and Continue, because `done`, resume, batch and recovery each listed the fields themselves). A new field on a reply goes into `_reply_fields()` in [utils.py](../../src/api/utils.py), which the batch response, the live and the resumed `done` and `GET /api/messages/<id>` share; what it adds under the text goes into `decorateReply()` ([decorate-reply.ts](../../web/src/components/messages/decorate-reply.ts)), which a load, a live end and a recovery all call.
- **A 404 from the resume endpoint must fall back to poll-based recovery immediately, with no retries.** A 404 means there is no journal for this message (expired, or a server build without the endpoint — e.g. the E2E mock server). The instant fallback in `tryResumeStream` is what keeps the existing E2E suite green.
- The client-side resume invariants (ordering vs. the active-request restore in `switchToConversation`, clearing `inflight-streams` only on terminal outcome, `swapAbortController`, removing the empty placeholder row by `data-message-id`) are tightly coupled — see the resume flow in [stream-resume.ts](../../web/src/core/stream-resume.ts) (entries persisted by [inflight-streams.ts](../../web/src/core/inflight-streams.ts)) / [conversation-switch.ts](../../web/src/core/conversation-switch.ts).

### Reliable Sends (Outbox)

A message send used to be pure optimism: a DOM-only bubble, no store entry, nothing surfaced on failure — a send that died with the connection looked delivered and vanished on reload. The send pipeline (Aug 2026) makes delivery explicit:

**Idempotent sends.** The client generates the user message UUID (`crypto.randomUUID()`) and sends it as `client_message_id` in both chat POSTs. The server uses it as the message row ID (`db.add_message(message_id=...)` — no migration needed) and `_dedupe_client_message_id` in [chat_turn.py](../../src/api/helpers/chat_turn.py) returns **409 CONFLICT** with the message id when it already exists in the conversation (validation error if it exists elsewhere). Retries therefore can never duplicate a message; a 409 on retry means "it actually landed" and triggers a refetch-reconcile instead of an error.

**Send outbox** ([core/outbox.ts](../../web/src/core/outbox.ts)). Every outgoing message is written to the Zustand store (`status: 'pending'`) and persisted to localStorage before any network I/O. Delivery is confirmed by the **first SSE event** (streaming) or the response (batch) → entry dropped, status cleared. On failure the entry flips to `failed`. Reconciliation (`reconcileOutboxWithServer`, called at every conversation-load site in [conversation.ts](../../web/src/core/conversation.ts) and [conversation-deeplink.ts](../../web/src/core/conversation-deeplink.ts)) compares outbox entries against server messages: confirmed → dropped, in-flight in this session → rendered pending, in flight in another live tab (the store is shared; entries carry `ownerTab`, live tabs beat a heartbeat) → left alone, otherwise → rendered failed with retry/discard.

**Failure UX.** Failed bubbles stay in place with inline "Not sent — Retry / Discard" actions ([components/messages/send-state.ts](../../web/src/components/messages/send-state.ts), dispatching `outbox:retry`/`outbox:discard` CustomEvents handled in [rerun.ts](../../web/src/core/rerun.ts)). Transient failures (network error, connect timeout) get **one silent auto-retry** after `SEND_AUTO_RETRY_DELAY_MS` before surfacing. Attachments over `OUTBOX_PERSIST_MAX_FILE_CHARS` aren't persisted to localStorage (`filesDropped`); every unsent message's attachments are also kept in IndexedDB ([core/outbox-files.ts](../../web/src/core/outbox-files.ts)), so a manual retry after a reload restores them (`restoreOutboxEntry`) and only warns and sends text when IndexedDB has nothing. They are deleted when the server confirms the send or the user discards it.

**Resend on reconnect** ([core/outbox-resend.ts](../../web/src/core/outbox-resend.ts), Nov 16 2026). The offline toast's promise ("kept and retried") is kept: failed entries of the **open** conversation, younger than `OUTBOX_RESEND_MAX_AGE_MS` (a day; an older request waits for the user's Retry), go again oldest first and one at a time `OUTBOX_RESEND_DELAY_MS` (1 s) after the `online` event, the page becoming visible, or the conversation opening (`conversation:opened`, dispatched by `switchToConversation` - an event, not an import, which closed a cycle) - never while a reply runs there, never an entry another live tab owns, one pass at a time. A repeat whose original already landed gets 409 (`client_message_id`), read as delivered, so nothing is sent twice. `resendOutboxEntry` (Retry and the automatic resend alike) holds a per-message Web Lock (`outbox-send:<id>`, `ifAvailable`; an in-page set where `navigator.locks` is missing): a Retry tapped while large attachments still load from IndexedDB, or a second tab's resend at the same moment, does nothing instead of a second POST (the server's duplicate check reads before it inserts). "Resent N message(s)" toasts when something went.

**One redraw per frame** (Nov 16 2026). `handleToken` keeps accumulating the text per token but draws through `scheduleStreamingUpdate` - one `requestAnimationFrame` per bubble, latest text wins; `updateStreamingMessage` (final text, recovery) and `finalizeStreamingMessage` drop a pending frame, and a bubble no longer in the DOM is not drawn into. Rendered KaTeX formulas are cached in `utils/markdown.ts`, and KaTeX itself loads on the first formula ([Message Content](ui-messages.md#math-katex)).

**Opening a chat, on every screen** ([conversation-switch.ts](../../web/src/core/conversation-switch.ts)). A plain chat, a program chat (Sports, Language) and the planner each draw their own page around the chat, but open it the same three steps: `cleanupPreviousConversation` before showing it (the previous chat's pending draft, stream context and listeners), `reconcileOutboxWithServer` on the loaded messages, and `completeChatOpen` once the history is rendered (its draft, the turn still running in it - `streaming_message_id` / `lost_reply` from the open response, `LiveTurnFields` on the server - the older-messages scroll listener, and the `conversation:opened` event that resends failed sends). A program chat loads like a plain one too: its endpoint returns the newest page (`MESSAGES_DEFAULT_PAGE_SIZE`) with `message_pagination` (`message_pagination_fields`), stored with `setMessages`, so older messages page in on scroll - coach chats reached 230-360 messages (200-440 KB) by Dec 2026 and loaded whole on every open. A screen's own leave saves its draft first (`flushComposerDraft`). Until Dec 2026 the program and planner pages had open paths of their own: a reply being written showed nothing, a failed send vanished on reload, and drafts leaked between chats. E2E: [chat-screens.spec.ts](../../web/tests/e2e/chat-screens.spec.ts).

**Batch turns across a reload** ([core/batch-resume.ts](../../web/src/core/batch-resume.ts)). The batch endpoint saves the user message before the agent runs and finishes the turn after the client is gone, so a page that died mid-turn (iPhone PWA suspended or reloaded) reloads to the message with no reply — and users resent it (Oct 2026 prod logs). `sendBatchMessage` persists `{messageId, ts}` per conversation under `inflight-batch-turns` before the request; `switchToConversation` calls `resumeInflightBatchIfAny`, which shows the spinner and polls with `waitForReplyTo` ([core/reply-wait.ts](../../web/src/core/reply-wait.ts), shared with the 409 path) until the reply lands. The entry is cleared on a response or an HTTP error, but **kept on a network error or timeout**: a reload rejects the in-flight fetch *before* unload, so clearing in `finally` erased it every time. Every poll re-renders, and `renderMessages` clears `#messages` spinner included — `waitForReplyTo` puts the spinner back while no reply follows the message.

**Invariants:**

- The double-send guard (`getActiveRequest`) must run **before** the optimistic render in `sendMessage` — a bubble with no request behind it is exactly the original bug.
- The initial streaming POST has a **30s connect timeout even with an external AbortController** (`API_CHAT_CONNECT_TIMEOUT_MS` in [api/chat.ts](../../web/src/api/chat.ts)); passing a controller used to disable all timeouts. With files it starts after the upload ([Upload timeouts](file-handling.md#upload-timeouts)).
- `markSendFailed` no-ops once the outbox entry is confirmed — a mid-stream failure after delivery must not flag the *user* message as unsent (that path belongs to stream recovery above).
- Image `data-pending` (lightbox gating) keys off `message.status`, not ID shape — there are no `temp-` message IDs anymore (conversations still use `temp-` IDs).

### Auto-Scroll

Scroll behavior during and after a turn (follow threshold, streaming pause, end-of-turn repositioning, mobile keyboard) is documented in [Scroll Behavior](../ui/scroll-behavior.md).

## Force Tools System

The `forceTools` state in Zustand allows forcing specific tools to be used. Currently only `web_search` is exposed via UI, but the system supports any tool name. The force tools instruction is added to the system prompt when tools are specified.

- Frontend: `store.forceTools: string[]` with `toggleForceTool(tool)` and `clearForceTools()`
- Backend: `force_tools` parameter on the `chat/batch` and `chat/stream` endpoints
- Agent: `get_force_tools_prompt()` in [prompts.py](../../src/agent/prompts.py)

## Conversation and Message Patterns

### Answer feedback (Dec 9 2026)

A thumbs-down next to Copy on a reply a model wrote; the reason is picked in
the action sheet ("Wrong or made up", "Didn't do what I asked", "Too long",
"Other..." with an optional note of up to `FEEDBACK_NOTE_MAX_CHARS` = 300
characters). A given thumb is filled and offers "Change reason" / "Remove
feedback". Recording only: the agent never sees it; the regular review reads
it ([regular-review.md](../regular-review.md#4-answer-quality)).

- Storage: `message_feedback` (migration 0110), one row per (message, user) so
  shared chats can add more raters later; `model` and `job_run` are copied
  from the reply's `message_costs` row. No foreign key: the row outlives a
  deleted or regenerated reply (its signal is the point) and goes with the
  conversation (a trigger). Insert/update/delete bump the sync change log, so
  another device repaints the thumb (`patchFeedback` in `remote-merge.ts`).
- Ratable: an assistant reply with a cost row, in the user's own conversation,
  not anonymous - anything else is a 404 (`PUT` / `DELETE
  /api/messages/<id>/feedback`). The What's new chat and anonymous chats show
  no thumb.
- Payloads carry `feedback: {reason, note} | null`, the viewer's own only.
- Log line `Answer feedback`: `user_id`, `message_id`, `action`
  (set / changed / removed), `reason`, `model`, `job_run`, `has_note` - never
  the note text (it is read in the database).

### Conversation Titles

Titles are set two ways, both resolved by `resolve_title_update()` in
[conversation_title.py](../../src/api/helpers/conversation_title.py) (called by
chat_save.py from both the stream save pipeline and the batch endpoint):

1. **First exchange (auto-generation)**: while the title is still `DEFAULT_CONVERSATION_TITLE`,
   `generate_title()` in [title.py](../../src/agent/title.py) creates one with a cheap Flash-Lite
   call (single leading emoji + space, 3-6 words, user's language). This path always takes
   precedence over the agent tool on the same turn.
2. **Agent-driven retitle**: the agent sees the current title in its per-request dynamic
   context (`CONVERSATION_TITLE_CONTEXT_PROMPT` in [prompt_texts/core.py](../../src/agent/prompt_texts/core.py))
   and calls the extract-only `set_conversation_title` tool
   ([tools/metadata.py](../../src/agent/tools/metadata.py)) when the conversation's scope has
   clearly widened or narrowed. The arg is read post-hoc by `extract_conversation_title()` in
   [content.py](../../src/agent/content.py) (last call wins, cleaned and clamped like
   `generate_title`), applied to the DB, and delivered to the UI via the existing `title`
   field on the `done` event / batch response — no new SSE event type, no frontend changes.

Rules: program conversations (sports / language / planner) are never retitled (agent chats can be) and get no
title context in their prompt; retitling to the identical title is a no-op; a title failure
never aborts the message save. Manual renames are not protected — the agent may retitle a
manually renamed conversation on a later scope change.

### Lazy Conversation Creation

Conversations are created locally with `temp-` prefixed ID and only persisted to DB on first message. This prevents empty conversations from polluting the database.

**Key files:**
- [conversation.ts](../../web/src/core/conversation.ts) - `createConversation()`; `isTempConversation()` lives in [utils/conversation-id.ts](../../web/src/utils/conversation-id.ts)
- [messaging.ts](../../web/src/core/messaging.ts) - `persistTempConversation()` creates the real conversation on first send

### User Message ID Handling

The client generates the user message ID (`crypto.randomUUID()`, sent as `client_message_id`) and the server stores the row under it, so a normal send's ID is final from the start. The server still echoes the ID - `user_message_saved` SSE event (streaming) or `user_message_id` (batch) - and `updateUserMessageId()` swaps it into the DOM: a no-op for normal sends, needed for re-runs, whose `rerun-*` anchor maps to an existing message.

Images in a message that is not yet confirmed (`message.status` pending) carry `data-pending="true"` and show `cursor: wait`.

### Concurrent Request Handling

The app supports multiple active requests across different conversations simultaneously. Requests continue processing in the background even when users switch conversations.

**Key implementation:**
- Active requests tracked per conversation in the store's `activeRequests` map (UI snapshot); the AbortControllers live in [active-requests.ts](../../web/src/core/active-requests.ts)
- Requests only update UI if their conversation is still current
- Server-side: cleanup threads ensure messages are saved even if client disconnects
- **A finished stream must not tear down a newer turn's state.** `handleStreamDone` releases the request early, so a follow-up (or an autostarted deep research) can start in the same conversation while the old stream still fetches its cost. `cleanupStreamingRequest()` in [stream-session.ts](../../web/src/core/stream-session.ts) always untracks its own request and counts its messages for the sync, but when `hasTrackedRequestFor(convId)` ([active-requests.ts](../../web/src/core/active-requests.ts)) says another request for the conversation is still in flight it leaves the shared per-conversation state alone (streaming context, the store's active request, upload progress, the sync's streaming mark). Before this the old cleanup cleared the new turn's state and the sync showed "New messages available" mid-run. Test: [stream-cleanup-superseded.test.ts](../../web/tests/unit/stream-cleanup-superseded.test.ts) The batch path's `finally` applies the same guard ([batch-send-superseded.test.ts](../../web/tests/unit/batch-send-superseded.test.ts)).
- **A turn ending in another conversation leaves the visible stream alone.** The live streaming UI context is one global; `cleanupStreamingContext(convId)` only tears it down when it belongs to `convId`, and the recovery paths clear the global streaming flag only when it is theirs. A background stream finishing used to null the visible reply's context (its thinking, tools and autoscroll stopped). Test: [stream-cleanup-other-conversation.test.ts](../../web/tests/unit/stream-cleanup-other-conversation.test.ts)
- **A stalled read throws, it doesn't emit `error`.** [sse.ts](../../web/src/api/sse.ts) used to turn the 60s read timeout into a synthetic `error` event, which removed the reply bubble before the journal resume ran - the resumed reply filled a detached element and stayed invisible until reload (or kept a false "incomplete" mark). Now the timeout propagates and the resume/recovery path decides the bubble's fate.
- **Steering waits for the turn it steers.** A message sent while this device's stream is not yet acknowledged (still connecting or uploading) waits for `user_message_saved` (`whenTurnAcked` in [steering.ts](../../web/src/core/steering.ts), at most `STEER_ACK_WAIT_MS`) before going to `/chat/interject`; if that send ends without one it goes out as an ordinary send. Before (Nov 14 2026), it steered at once and could be saved before the message it followed.
- **One send at a time while preparing.** `sendMessage` reads the composer, then awaits conversation creation / unarchive / history load before clearing it; a second Enter in that window sent the same text again (a duplicate, or a second conversation). A module flag ignores re-entry until the composer is consumed (or the interject returns). Test: [double-send.test.ts](../../web/tests/unit/double-send.test.ts)
- **A leftover incomplete bubble is replaced by the saved reply.** A stop whose `done` never came, or a recovery that gave up with partial text, leaves a `.message-incomplete` bubble with the reply's id that is not in the store; the in-place merge ([remote-merge.ts](../../web/src/core/remote-merge.ts)) drops it when the server has that message with content, so the saved version renders in its place. Test: [remote-merge-incomplete.test.ts](../../web/tests/unit/remote-merge-incomplete.test.ts)
- **A model failure before any text fails fast, with Retry.** The server no longer saves an empty reply after the producer reported an error (`finalize_stream` is skipped unless partial text made the turn "ready"), and waits for the failed producer thread before deleting the placeholder - the chat used to end on an empty assistant row and Regenerate was refused (400). The client skips the network-drop resume/recovery when the server reported the error and nothing streamed (`state.serverError`) and toasts the error with **Retry** (a `regenerate` re-run via the `message:retry-reply` event). E2E: `failNextStream()` makes the mock's next stream fail the real route's way. Tests: [stream-server-error.spec.ts](../../web/tests/e2e/chat/stream-server-error.spec.ts), `TestStreamModelErrorLeavesNoPlaceholder`.
- **The auto-retry stays in its conversation.** After the 2s wait it dispatches only if the user is still in that conversation; otherwise the send is left failed (Retry on return) - it rendered its streaming bubble into the conversation on screen. Test: [auto-retry-switch.test.ts](../../web/tests/unit/auto-retry-switch.test.ts)
- **Edit-and-resend leaves the composer alone** (it is sent with `sendUiMessage`, not by writing into the composer - that overwrote the draft and took its attachments). A message with attachments is edited in place instead (Nov 17 2026): `POST /api/messages/<id>/edit` deletes everything after it and changes its text (`edit_user_message`), its files stay in the blob store, and the client regenerates the reply (`submitAttachmentEdit` in rerun.ts) - resending sent only the text and the truncation deleted the files. Test: [message-edit.test.ts](../../web/tests/unit/message-edit.test.ts). A regenerate (Retry, Regenerate, or this edit) sends the answered message's attachments again, loaded from the blob store (`_stored_turn_files` in chat_turn.py): until Nov 27 2026 it sent none, and the model said nothing was attached.
- **An edit is never half done** (Dec 18 2026, codebase review): the in-place edit deletes the replies and changes the text in one commit (`edit_user_message` - a failed update once left the replies gone under the old text); the resend goes into the chat the edit was made in (`sendUiMessage`'s `target`), not whichever chat is open once the truncation returns; and an in-place edit whose re-run never started offers Retry (`message:retry-reply`), as a lost regenerate does - before, the chat ended on the question with nothing to retry it.
- **Text typed while a conversation loads belongs to it.** `selectConversation` calls `beginDraftForLoadingConversation` before the fetch: the outgoing draft is saved, the target's draft is shown, and the debounced save writes to the loading conversation instead of the one still current. The switch-in restore keeps what was typed, and the Send button is re-evaluated once `isLoading` clears. The text used to be saved to the previous conversation and wiped on switch-in, with Send left disabled. Test: [composer-draft.spec.ts](../../web/tests/e2e/chat/composer-draft.spec.ts)

### Seamless Conversation Switching

When switching away from a conversation with an active request and back, the UI state is seamlessly restored.

**State management:**
- `activeRequests` Map in store tracks content and thinking state per conversation
- The streaming context in [messages/streaming-context.ts](../../web/src/components/messages/streaming-context.ts) (`getStreamingMessageElement`) tracks DOM elements for continued updates
- The in-session store is authoritative for messages: every completion path (done event, journal resume, poll recovery, batch reply) `appendMessage`s the finished assistant reply, and `appendMessage` is idempotent by id because one reply can complete via more than one path
- Streaming context includes `conversationId` to determine whether to clean up

### Conversation Selection Race Condition

A module-level `pendingConversationId` variable in [conversation.ts](../../web/src/core/conversation.ts) tracks which conversation the user most recently clicked. When an API call completes, we check if it matches - if not, the user navigated elsewhere and we cancel the operation.

## Frontend Send, Re-run and Retry

The send path is split by responsibility in `web/src/core/`:

| Module | Role |
|--------|------|
| [messaging.ts](../../web/src/core/messaging.ts) | `sendMessage()` from the composer: double-send guard, temp-conversation persistence, optimistic user bubble + outbox entry, then `dispatchSend()`; while a reply in that conversation is still running, routes the text (no attachments) to [steering.ts](../../web/src/core/steering.ts) (interject) instead. Owns dispatch-level failure handling (`handleSendFailure`: 409 reconcile, one silent auto-retry on transient errors, then `markSendFailed` + toast) |
| [stream-send.ts](../../web/src/core/stream-send.ts) / [batch-send.ts](../../web/src/core/batch-send.ts) | `sendStreamingMessage()` / `sendBatchMessage()`: one turn in each mode |
| [stream-session.ts](../../web/src/core/stream-session.ts), [stream-events.ts](../../web/src/core/stream-events.ts), [stream-done.ts](../../web/src/core/stream-done.ts) | Per-stream state, per-event handling, the terminal `done` event |
| [stream-resume.ts](../../web/src/core/stream-resume.ts), [stream-recovery.ts](../../web/src/core/stream-recovery.ts), [inflight-streams.ts](../../web/src/core/inflight-streams.ts) | Journal resume, poll recovery, reload-resume |
| [batch-resume.ts](../../web/src/core/batch-resume.ts), [inflight-batches.ts](../../web/src/core/inflight-batches.ts), [reply-wait.ts](../../web/src/core/reply-wait.ts) | Batch reload-resume (entries persisted by inflight-batches.ts), polling for a delivered message's reply |
| [send-delivery.ts](../../web/src/core/send-delivery.ts), [outbox.ts](../../web/src/core/outbox.ts) | Delivery state (`confirmDelivery`, `markSendFailed`, auto-retry claim) and the persisted outbox |
| [active-requests.ts](../../web/src/core/active-requests.ts) | AbortControllers per in-flight request (stop button, logout) |
| [rerun.ts](../../web/src/core/rerun.ts) | Actions on already-sent messages (below) |
| [response-scroll.ts](../../web/src/core/response-scroll.ts), [thinking-state.ts](../../web/src/core/thinking-state.ts) | After a reply: images in view, the batch reply's jump; per-stream thinking trace |

**Reading aids** ([reading.spec.ts](../../web/tests/e2e/reading.spec.ts)):

- A typed or pasted message over six lines is folded, with **Show full text** on the line of its
  buttons ([fold.ts](../../web/src/components/messages/fold.ts)). A guess from the text's length
  reserves the toggle's room; a `ResizeObserver` corrects it before the first paint.
- A table or code block wider than the message gets a button naming its next hidden column, or
  **Wrap lines** ([wide-blocks.ts](../../web/src/components/messages/wide-blocks.ts)). Both stand in
  the room of Copy, so showing them never changes a height.
- A table of steps with sentences in it (a session plan) becomes a list of titled rows where the
  table would squeeze its sentences into a strip
  ([table-plan.ts](../../web/src/utils/table-plan.ts); see Wide Tables in
  [components.md](../ui/components.md)).
- A text to send or post elsewhere comes in a ```` ```draft ```` block (the rule is in
  [core.py](../../src/agent/prompt_texts/core.py)): plain text with **Copy draft**, shown exactly as
  it is copied (no markdown is rendered in it, so nothing hidden can be pasted). The latest reply's has the accent line, earlier versions a quiet one.
- **"Is this right?" from a pupil gets the first wrong step, not the solution** (Dec 17 2026,
  `prompt_texts/core.py`): `school_check_first_wrong_step` 0 of 4 before, 4 of 4 after on Gemini, 3 of
  3 on OpenAI. Asking for the solution still gets it (`school_full_solution_when_asked`), and an adult's
  own sum is corrected at once (`check_own_numbers_adult`). Parts for something to build: the
  `product-research` skill names a ready-made option early (`shopping_ready_made_first`, 0 of 4 -> 4 of
  4); its description has to mention parts, or the skill is not loaded.
- **A text written from the user's material adds no facts** (Dec 17 2026, same file): no numbers,
  names, reasons or colour the notes lack, a plan stays a plan, and a quote nobody gave is a marked
  gap. The fact check can't catch this: it compares claims with web pages, not with a brief. Before
  the rule 0 of 8 runs of the two `source_rewrite_*` evals passed on Gemini (an invented quote every
  time), after it 16 of 16. The wording also asks to reach the requested length, or texts came out dry
  and short, and allows hard cuts, or shortening turned timid.
- `#/conversations/<id>?message=<id>` opens a chat at one message (**Copy link** in the message's
  menu, [reply-link.ts](../../web/src/core/reply-link.ts)), by the same path as a search result.
- A chat that can't be opened says so in its place, with Retry or New chat
  ([unavailable-chat.ts](../../web/src/core/unavailable-chat.ts)).

Copy, feedback and sources are in the row under a message; everything else is named in the menu
behind its ⋯ ([actions.ts](../../web/src/components/messages/actions.ts)).

**Actions on sent messages** ([rerun.ts](../../web/src/core/rerun.ts)). Message components
dispatch document events; `initOutboxHandlers()` (called once from init) handles them.
All except retry/discard refuse to run while the conversation has an active request.

| Event | Action |
|-------|--------|
| `outbox:retry` | `retryFailedMessage()` re-dispatches the outbox entry through `dispatchSend()` (idempotent via `client_message_id`; a manual retry re-arms the auto-retry) |
| `outbox:discard` | Drops the outbox entry and the bubble |
| `message:regenerate` | Takes the last assistant reply off the screen and re-runs with `rerun_mode: "regenerate"` and `replaces_message_id`; the server deletes the reply when the turn starts |
| `message:continue` | Sends the continue instruction as an app-sent message with a `continue` [action](deep-research-data.md#action-messages), shown as a "Continued" row - also what the stopped-early note's **Continue** button dispatches |
| `message:edit` | Inline edit; saving truncates the conversation from that message (server first), then re-sends the edited text through the normal `sendMessage()` pipeline; a message with attachments is edited in place and its reply regenerated |

A re-run sends an empty message plus `rerun_mode` through the usual streaming or batch
path, with a `rerun-<timestamp>` anchor id in place of a user message id (no optimistic
bubble or outbox entry exists, so send-state updates are no-ops). Server side,
`_resolve_rerun()` in [chat_turn.py](../../src/api/helpers/chat_turn.py) inserts no user
message: it requires the conversation to end with a user message and re-answers it.

**Continue is a message (Dec 16 2026).** It was a re-run too, which saved two replies in a
row: nothing showed where the second came from, and Regenerate on it was refused (no
question before it; still so for replies continued before that day). It is now a normal
send, so it has the outbox, Retry and Discard. It leaves the reply's open proposal cards
open (`_proposal_note()`), as the re-run did.

**The latest-reply marker** (`updateLatestAssistantMarker()` in render.ts) shows Continue,
Regenerate and the fallback note's Retry only on the chat's last message. It moves as soon
as any message or streaming reply follows, not when the new reply finishes, and returns
when a failed send is discarded.

**Regenerate replaces on the server (Nov 19 2026).** The client used to delete the reply
(`DELETE /api/messages/<id>`) and then send the re-run: a re-run lost on the way (a network
drop before the first event) left the chat ending on the question, with only a toast - and
after a reload nothing offered a retry (`lost_reply` covers only a turn that died
mid-run). Now the re-run carries `replaces_message_id` and `_replace_last_reply()` deletes
it once the turn is accepted (only the conversation's last message, an assistant reply;
one already gone is fine, for a retry). A re-run that fails before that reloads the
conversation (the reply is back) and toasts **Retry**, which regenerates it again
(`recoverLostRegenerate` in [rerun.ts](../../web/src/core/rerun.ts)); a failure after the turn
started goes the existing way (dead placeholder, `offerReplyRetry`).

There is no draft store: an unsent message stays visible as a failed bubble with
Retry / Discard (see [Reliable Sends](#reliable-sends-outbox)).

**Testing:** [rerun.spec.ts](../../web/tests/e2e/chat/rerun.spec.ts) ("Chat - Regenerate /
Continue / Edit"), [send-failure.spec.ts](../../web/tests/e2e/chat/send-failure.spec.ts)
("Send Failure Handling", "Send Auto-Retry"), "Chat - Message Retry" in
[message-actions.spec.ts](../../web/tests/e2e/chat/message-actions.spec.ts),
[messaging-store.test.ts](../../web/tests/unit/messaging-store.test.ts),
[test_routes_chat_turn.py](../../tests/integration/test_routes_chat_turn.py).

## Key Files

- [routes/chat.py](../../src/api/routes/chat.py) - chat endpoints
- [chat_turn.py](../../src/api/helpers/chat_turn.py) - `prepare_turn()`, `build_turn_context()`, `TurnContext`
- [stream_producer.py](../../src/api/helpers/stream_producer.py), [chat_streaming.py](../../src/api/helpers/chat_streaming.py), [stream_finalize.py](../../src/api/helpers/stream_finalize.py) - streaming producer / consumer / finalize
- [chat_save.py](../../src/api/helpers/chat_save.py) - `save_message_to_db()`, title resolution
- [stream_resume.py](../../src/api/helpers/stream_resume.py) - stream journal and resume
- [agent.py](../../src/agent/agent.py) - `ChatAgent.chat_batch()`, `stream_chat_events()`
- [web/src/core/](../../web/src/core/) - send, stream, resume and re-run modules (table above)

## See Also

- [Agent Graph](../architecture/agent-graph.md) - the agent loop, retries, tool rounds
- [Conversation Context](../architecture/conversation-context.md) - history enrichment and compaction
- [Thinking Indicator and Source Chips](thinking-and-sources.md) - streamed trace and sources
- [Artifacts](artifacts.md) - the `artifact` event, `messages.artifacts`
- [Deep Research](deep-research.md) - the multi-minute research turn, Finish now, action messages
- [Streaming Metadata](../architecture/streaming-metadata.md) - MSG_CONTEXT stripping, client-side recovery
- [File Handling](file-handling.md) - uploads, thumbnails, video
- [Composer](ui-composer.md) - Input toolbar, message sending behavior
- [Frontend and E2E Testing](../testing/frontend.md) - chat E2E specs
