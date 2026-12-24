# Memory and Context

The app provides several features for personalizing LLM behavior: user context, user memory, custom instructions, and anonymous mode.

## User Context

The LLM system prompt can include user context to provide more personalized and contextually appropriate responses.

### Configuration

```bash
# .env
USER_LOCATION=Prague, Czech Republic  # Or "New York, USA", etc.
```

When `USER_LOCATION` is set, the LLM is instructed to:
- Use appropriate measurement units (metric vs imperial) based on local conventions
- Prefer local currency when discussing prices
- Recommend locally available retailers/services when relevant
- Consider local regulations, holidays, and cultural context
- Use appropriate date/time formats for the locale

### How It Works

1. **Location from config**: `USER_LOCATION` is read from environment/config (shared across all users of this deployment)
2. **User name from JWT**: The authenticated user's name is passed from the JWT token
3. **System prompt injection**: `get_user_context()` in prompts.py builds the context section
4. **Prompt integration**: `get_system_prompt()` includes the user context when building the system prompt

### Key Files

- [config.py](../../src/config.py) - `USER_LOCATION` configuration
- [prompts.py](../../src/agent/prompts.py) - `get_user_context()`, `get_system_prompt()` with `user_name` parameter
- [routes/chat.py](../../src/api/routes/chat.py) - Passes `user_name` from authenticated user to chat methods

---

## User Memory

The LLM can learn and remember facts about the user across conversations for personalization.

### Design Decisions

- **The tool performs the writes**: `manage_memory` writes during the turn and returns a
  result line per operation (new IDs, or a `REJECTED` line with the reason). It used to be
  a no-op stub whose args were replayed after the turn, which meant every rejection was
  logged server-side while the model was told it had succeeded. **Dev guardrail:** because it
  now has a real side effect whose result the model must read, `manage_memory` must never be
  added back to `EXTRACT_ONLY_TOOL_NAMES` in
  [`src/agent/tools/metadata.py`](../../src/agent/tools/metadata.py) — only true extract-only
  tools belong there (now only `set_conversation_title`; there is a regression test
  for this).
- **Delete only (for the user)**: users can view, delete and protect memories, but not edit
  their text (prevents fake memories)
- **Soft delete**: deletes are recoverable for `MEMORY_SOFT_DELETE_RETENTION_DAYS`
- **One limit**: `MEMORY_MAX_ENTRIES` is both what the LLM is told and what writes enforce
- **LLM deduplication**: the LLM sees existing memories and decides to patch or merge
- **Categories**: `preference`, `fact`, `context`, `goal`

### How It Works

1. **Instructions**: `MEMORY_SYSTEM_PROMPT` is static, so it lives in the cached prompt prefix
2. **Injection**: the current memory list is added to the per-request dynamic
   context, one line per memory: `- <short id> | <category> | <created>[, upd
   <updated>] | [protected |] <text>` (Nov 16 2026; it was indented JSON with full
   UUIDs, about twice the tokens - 1,379 -> 729 on a 12-memory bank). The short id
   is the UUID's first `MEMORY_SHORT_ID_CHARS` (8) characters; `manage_memory` and
   `search_memory` take it or the full id ([memory_ids.py](../../src/utils/memory_ids.py)),
   and refuse a prefix two memories share, naming both. Text is
   whitespace-folded onto its line. The format and size for a pinned example user
   are in `tests/fixtures/prompt_snapshots/dynamic-standard.txt` and `sizes.txt`
3. **Writes**: the model calls `manage_memory`, which validates the whole batch, writes it
   in one transaction, and reports the outcome so the model can correct course
4. **Management**: users view, delete and protect memories in the **Library**
   (`#/storage`, "Library" in the user menu), which also holds the saved documents and
   the app's own data (the K/V namespaces)

### Memory Operations

```python
manage_memory(operations=[
    {"action": "add", "content": "Prefers dark mode", "category": "preference"},
    {"action": "patch", "id": "<memory id>", "old_text": "dark mode", "new_text": "light mode"},
    {"action": "delete", "id": "<memory id>"},
])
```

**Span edits (Nov 2026).** `patch` replaces one exact span (`old_text`, which must match
once; `new_text: ""` removes it) and can set `category` alone. There is no whole-entry
rewrite: every forced rewrite of a long memory risked dropping details ("Lossy memory
writes"), the reason Hermes Agent removed its replace too. A miss returns the memory's
current text so the model can copy `old_text` from it; an `update` call is rejected with a
pointer to `patch`. Merging is `add` the merged entry + `delete` the old ones.

**All or nothing.** Every operation is validated against the batch's end state first
(so delete-one-add-one works on a full bank, and two patches of one memory chain), then
`Database.apply_memory_batch` writes them in one `BEGIN IMMEDIATE` transaction. A patch
lands only if the row still holds the text it was computed from, so a parallel edit is
never overwritten; any miss rolls the batch back. One rejection applies nothing:

```
Nothing was applied: fix the REJECTED operations and resubmit the whole batch.
not applied (add): valid, resubmit it with the fixes
REJECTED (patch): old_text not found in id=6f2c.... Its current text is: "..." - copy old_text from it exactly.
```

A successful batch reports `added id=... (7/200 used)`, `patched id=..., now: "..."` and
`deleted id=...`. The tool description and prompt also ask for facts, not commands
("Works night shifts, reads replies on the phone", not "Always answer briefly" - a
rule for replies goes to custom instructions, not memory).

### Bounds and Safety

Memories are injected into every non-anonymous request, so unbounded writes mean unbounded
cost - and because the operation list can be shaped by fetched web content, they are also a
prompt-injection persistence vector. The enforced bounds:

| Setting | Default | Purpose |
|---|---|---|
| `MEMORY_MAX_ENTRIES` | 200 | Bank size; also the number shown to the LLM |
| `MEMORY_MAX_ENTRY_CHARS` | 1000 | Per-entry size, checked on the patched result; oversized writes are rejected, not truncated. The rejection, and a successful patch that leaves an entry at 80%+ of the cap, tell the model to keep one topic per memory and `add` new facts (Oct 2026: at 500, 74 of 272 updates were rejected and catch-all rewrites dropped details) |
| `MEMORY_WARNING_THRESHOLD` | 80% of max | Point at which the LLM is told to consolidate |
| `MEMORY_MAX_OPS_PER_CALL` | 10 | Per-call write budget, bounding a mass rewrite; a longer batch is rejected whole (cutting it would apply half a merge) |
| `MEMORY_SOFT_DELETE_RETENTION_DAYS` | 7 | Recovery window for deleted memories |
| `MEMORY_INJECT_FULL_MAX` | 60 | Above this count, injection switches to tiered mode |
| `MEMORY_INJECT_RECENT_COUNT` | 15 | Recently-updated non-core entries injected in tiered mode |

### Tiered Injection + search_memory (Aug 2026)

At or below `MEMORY_INJECT_FULL_MAX` memories, every entry is injected each turn
(original behavior). Above it, only **core** entries (protected + `preference` +
`goal` + `fact` categories) plus the `MEMORY_INJECT_RECENT_COUNT` most recently
updated others (i.e. transient `context`) are injected. `fact` is core since Sep
2026: the memory guidance files family, birthdays and health there and says never
to lose them, so an old, never-updated fact must not age out. (Letting the model set
`protected` itself was rejected: protected entries are undeletable by the model,
which would let injected web content plant sticky memories.) The prompt states how many are hidden and instructs the
model to call the **`search_memory`** tool before claiming it doesn't know
something about the user. `search_memory` matches by substring AND by embedding
cosine similarity (`MEMORY_SEARCH_MIN_SIMILARITY` on Gemini's vectors; each embedding model has its own cut-off in `MIN_SIMILARITY_BY_EMBEDDING_MODEL`, 0.3 for OpenAI's, whose scores run lower - Dec 9 2026; `search_conversations` uses the same), returning ids so
patch/delete work on unlisted entries. It shows at most 10; more matches open with
"Found 10 of N matching memories (search with a narrower query for the rest)" (Dec 9
2026: 10 hits had read as every match). This bounds the per-turn token cost of
a bank approaching the 200-entry cap.

### Condensed memories (Nov 15 2026)

The memory list is re-sent every turn in the uncached per-turn context, and
memories run long (6-14k characters per user, 235-470 on average). A memory
longer than `MEMORY_SUMMARY_MAX_CHARS` (150) shows its `summary` there, with
`(condensed from N chars)`; `search_memory` with the entry's id returns the full text
(counted as a `memory_fetch`, `turn_timing.memory_fetches`), and the guidance
says to fetch it when a detail matters and always before patching such an
entry. Summaries are written by the `light` role ([model-providers.md](model-providers.md)) in the
every-minute scheduler pass ([memory_summaries.py](../../src/agent/memory_summaries.py),
`MEMORY_SUMMARIES_PER_PASS` a pass, a `memory_summary` side cost); a trigger
(migration 0094) clears a summary whenever the text changes, by any path, so
an edited memory shows whole until the next pass. A failed summary leaves the
memory whole. Evals: `condensed_memory_detail`, `condensed_memory_patch`.
[Spec](../superpowers/specs/2026-11-15-cost-telemetry-design.md).

Additional guards:

- **Injection scan** (Nov 2026, `src/utils/threat_patterns.py`): a memory, a program
  KV value or a conversation fact is injected into every later turn, so a write whose text
  reads as instructions to an AI is refused - instruction overrides ("ignore previous
  instructions", Czech variants), role hijacks, fake prompt markup, requests for the system
  prompt, "send ... to http" exfiltration - as is invisible or direction-changing Unicode
  (zero-width, bidi overrides, invisible fillers, tag characters; ZWJ, emoji variation selectors and the soft hyphen stay allowed but are stripped - with an NFKC fold - before matching, so they cannot split a keyword). KV values are scanned decoded (JSON escapes cannot hide the text), and KV and fact keys are scanned too. Anchored on attack
  vocabulary, not bossy English: "Always answer in Czech" saves. Memory and KV writes get a
  REJECTED/refused result naming the rule (never the text); facts, applied after the turn, are
  dropped with a `Conversation fact dropped` log. Both corpora live in
  `tests/unit/test_threat_patterns.py` - add a false positive there before loosening a pattern.
- **Protected memories** (`protected` column) cannot be deleted by the LLM or the defrag
  job - only by the user. This replaces the prompt-only "never delete family facts" rule.
- **Provenance** (`source_conversation_id`) records which conversation taught each memory.
- **Autonomous agent runs** only get `manage_memory` if it is in their `tool_permissions`
  (or they run unrestricted); the user's own turns in an agent's chat are ordinary chat turns
  and have it. An unattended agent that reads the web must not be able to
  persist attacker-controlled text into memory. Enforced both at tool binding and at call
  time via `check_autonomous_permission`.
- **Anonymous mode** does not bind the tool at all, so no write can be attempted.

### End dates and the previous text (Nov 17 2026)

- **`valid_until`** (a local date, the last day a memory holds): `manage_memory`
  takes it on `add` and `patch` (a patch may set or clear only the end date; `""`
  clears it; a past day or a non-date is rejected; protected memories get none).
  The memory list shows it (`created[, upd ...][, until YYYY-MM-DD]`), and from the
  next day the memory leaves the model's context and `search_memory`; the nightly
  defrag script soft-deletes it first (`expire_memories`, "Memories expired"), so it
  lands in Recently deleted. Restoring it drops the past end date. Defrag sees
  `UNTIL <date>` and is told not to merge such a memory into an undated one.
- **`previous_content`**: a trigger (`user_memories_keep_previous`, migration 0099)
  keeps the text a memory had before its last content change, whoever wrote it (the
  agent, defrag, the background review, instructions moves). `search_memory` by id
  shows it as "previous text"; the Library offers "Show previous version" in such a memory's menu
  with "Restore this version" (`POST /api/memories/<id>/restore-previous`). The two
  texts swap, so a restore can itself be undone. One level only.

Re-measured Nov 30 2026 (Nov 16-30): no write set an end date - 0 of 14
"Memory added via tool" and 29 "Memory updated via tool" lines, 0 of 130 live
memories - so "Memories expired" was 0 on all 13 nights. The prompt's one line
("Situations that hold for a while ... with valid_until") is ignored, and the
background review's prompt does not mention end dates at all (TODO.md). No
"Memory previous text restored" yet; 20 of the 31 memories changed since Nov 17
carry a previous text.

**Getting end dates set (Dec 9 2026).** None were: 0 of 130 live memories carried one on Nov 30. The background review's prompt now gives today's date and asks for `valid_until` on a temporary fact (a trip, an illness, "this week"), or a patch with only `valid_until` to end an existing one; its `Memory review applied` log line carries `valid_until`. A `manage_memory` add whose text names a time (`names_a_time`: a date, a month, "until", "this week", Czech too) and has no end date gets a hint in its result to patch one in. Recount the share of memories with an end date.

### Open loops (Dec 9 2026)

A promise the user makes in passing ("I have to call the plumber by Friday", "musím to odevzdat do pátku") comes back as a reminder card under the reply. The background review may return one `remind` operation, `{"action": "remind", "text": ..., "at": "YYYY-MM-DDTHH:MM"}` - only for the user's own promise with a time frame, at 09:00 local on the last day it allows ("this week" = Friday) unless the user named an hour; its prompt gives today's date and weekday. `src/agent/open_loops.py` checks it like the schedule tool's input (`parse_reminder`: a day and a time - a bare date would mean midnight - in the future and within 60 days, 1-200 characters, `find_injection`) and files the schedule tool's own reminder card (`scheduling.card_fields`, kind `schedule_item`, `request_id = 'memory-review'`) on the reply the review notes, so nothing is set without a yes ([proposals.md](proposals.md#a-card-the-memory-review-files-dec-9-2026)). The trigger files it only while that reply is still the chat's latest message (checked in the insert itself, `create_proposal_on_latest`), carries no schedule card of its own (the agent's, in any words or state), and the chat has no pending card or active item saying the same (`already_offered`); otherwise, or for a bad op, it logs `Open loop dropped` with a `reason` (`user wrote on`, `no reply`, `already offered`, `past`, `too far`, `bad time`, `no text`, `too long`, `injection`, `error`). A filed card logs `Open loop offered` with its `proposal_id` and `extra_reminders` (remind ops past the first, which are ignored); its `Proposal resolved` line carries the same `proposal_id`. A bad remind op (even one that raises) never blocks the memory ops. No extra model call: the review's own answer carries it. Evals: `memory_review_offers_reminder`, `memory_review_no_reminder_vague`, `memory_review_no_reminder_others` (the offer is graded as a `schedule` call).

### Episodic Recall (Conversation Search)

Memory holds a small set of curated facts. Everything else that was ever discussed is
reachable through search instead, which is what keeps the bank small:

- `search_conversations(query="", limit=10, after=None, before=None)` - search over the
  user's own history, excluding the current conversation (already in context). Keyword
  (FTS5) and semantic hits (embedding cosine over stored message vectors) are **fused by
  reciprocal rank** (`1/(60 + rank)` per list, Nov 16 2026) into one list, one line per
  conversation, each tagged `(words)`, `(meaning)` or `(words + meaning)` and naming its
  `message_id`. When every-word matching finds fewer than
  `CONVERSATION_SEARCH_FALLBACK_MIN_RESULTS` (3), an any-word query runs too, with words
  under 3 letters dropped and words of 6+ letters trimmed by 2 as a crude Czech ending
  trim ("olympiáda" -> `olympiá*`); its hits follow the strict ones. The current chat's
  hits are dropped inside `db.search`, before that threshold, so a long chat on the same
  topic cannot suppress the fallback. Before this, 11 of
  12 agent searches found nothing by keyword (Nov 13-16 journal). `after`/`before` are
  `YYYY-MM-DD`, both inclusive in the app's timezone, and bound both passes (the meaning
  pass ranks only that period's vectors, `get_message_embeddings`); a bad or
  reversed date is a retriable error. **No query** lists conversations by latest activity
  (date, title, first user message) - "what did we talk about yesterday". Scheduled
  agents' runs are not in the keyword index but their messages are embedded: they rank
  after the family's own chats and are labelled `(scheduled agent)`. The "Conversation
  search via tool" line carries `mode` (`all`/`any`/`list`), `results` (conversations
  with a keyword hit), `semantic` (meaning only), `fused` (both), `after`, `before`, `ms`.
  Agents' runs are sorted last before the list is cut to `limit`, in search and listing. The
  description says to search before asking the user to repeat something
- `read_conversation(conversation_id, max_messages, around_message_id=None)` - read the
  exchange behind a match; with a hit's `message_id` it returns a window centred on it
  (`get_messages_around`, as the UI's search jump) instead of the latest messages, which in
  a long chat may not include the match

Both are withheld in anonymous mode. Bounds: `CONVERSATION_SEARCH_MAX_RESULTS`,
`CONVERSATION_READ_MAX_MESSAGES`, `CONVERSATION_READ_MAX_CHARS_PER_MESSAGE`.

### Embeddings (Aug 2026)

Memories and messages are embedded at write time (`db.add_message` /
`update_message_content` hook and `manage_memory`) via fire-and-forget daemon
threads into the `embeddings` table (packed float32 blobs; brute-force cosine -
family scale needs no vector index). One vector per text **per embedding
model** (unique on kind, ref_id, model; migration 0109, Dec 2026): every provider
with credentials gets its vector written (`embedding_models_to_write`), and
search reads only the active provider's `embedding` role (gemini-embedding-001
or text-embedding-3-small, [model-providers.md](model-providers.md)), since
vectors from different models aren't comparable. Config: `EMBEDDINGS_ENABLED` (true), `EMBEDDING_DIM` (768),
`EMBEDDING_TIMEOUT_SECONDS` (10; the SDK default is no deadline, and one hung
call stalled a chat turn ~165 s inside `search_conversations`, Oct 2026 - past
it the search is keyword-only). Tests and the
E2E server run with `EMBEDDINGS_ENABLED=false` so no live API calls happen
outside production. Backfill for pre-existing rows, one model at a time
(`--model text-embedding-3-small` before switching to OpenAI; idempotent):
[scripts/backfill_embeddings.py](../../scripts/backfill_embeddings.py). See
[src/utils/embeddings.py](../../src/utils/embeddings.py) and
[src/db/models/embeddings.py](../../src/db/models/embeddings.py).

### Key Files

**Backend:**
- [migrations/0009_add_user_memories.py](../../migrations/0009_add_user_memories.py) - initial table
- [migrations/0046_add_memory_provenance_and_soft_delete.py](../../migrations/0046_add_memory_provenance_and_soft_delete.py) - protection, provenance, soft delete
- [tools/memory.py](../../src/agent/tools/memory.py) - the `manage_memory` tool (validation + writes + feedback)
- [tools/conversation_search.py](../../src/agent/tools/conversation_search.py) - `search_conversations`, `read_conversation`
- [models/memory.py](../../src/db/models/memory.py) - `Memory` CRUD, soft delete, purge, protection
- [prompt_texts/memory.py](../../src/agent/prompt_texts/memory.py) - `MEMORY_SYSTEM_PROMPT`; [prompt_memory.py](../../src/agent/prompt_memory.py) - `get_memory_instructions_prompt()` (static/cached), `get_user_memories_list_prompt()` (dynamic, tiered)
- [routes/memory.py](../../src/api/routes/memory.py) - list, delete, restore, protection endpoints
- [config.py](../../src/config.py) - the settings tabled above

**Frontend:**
- [LibraryPage.ts](../../web/src/components/LibraryPage.ts) - the Library's sections and the
  links to them in the top bar; [core/library.ts](../../web/src/core/library.ts) opens and loads
  it. Each part loads on its own: one that fails shows an error with Try again in its place
- [KnowledgeSection.ts](../../web/src/components/KnowledgeSection.ts) - what the memory and the
  document list share (a project's page shows the same two): rows with a More menu, Delete
  without a question but with Undo, "Recently deleted" folded under the list with Restore.
  [MemorySection.ts](../../web/src/components/MemorySection.ts) and
  [DocumentSection.ts](../../web/src/components/DocumentSection.ts) say what a row holds;
  [core/knowledge.ts](../../web/src/core/knowledge.ts) makes the API calls
- [AppDataSection.ts](../../web/src/components/AppDataSection.ts) - the K/V namespaces, loaded
  when opened; deleting there is final, so it asks first
- [api/memories.ts](../../web/src/api/memories.ts) - `memories.*` API methods
- [api.ts](../../web/src/types/api.ts) - `Memory`, `MemoriesResponse` types
- [tool_display.py](../../src/agent/tool_display.py) - memory writes appear in the tool trace
  ("remembered 2, updated 1") so the user sees them as they happen

### Testing

- **Tool behaviour**: [test_memory_tool.py](../../tests/unit/test_memory_tool.py) - asserts on
  what the *model* is told, since a rejection it cannot read is a bug
- **Conversation search**: [test_conversation_search_tool.py](../../tests/unit/test_conversation_search_tool.py)
- **DB layer**: [test_db_memories.py](../../tests/integration/test_db_memories.py) - soft delete,
  protection, provenance, timestamp conventions
- **Routes**: [test_routes_memory.py](../../tests/integration/test_routes_memory.py), [test_routes_kv_store.py](../../tests/integration/test_routes_kv_store.py)
- **Visual tests**: [popups.visual.ts](../../web/tests/visual/popups.visual.ts)

### Background Memory Review (Nov 2026)

The agent saves a memory only when it decides to call `manage_memory` mid-turn,
which misses facts mentioned in passing. Every `MEMORY_REVIEW_EVERY_TURNS` (6)
user turns of a chat, a cheap pass (the `standard` role, low thinking, at standard
price: it ran on Gemini's Flex tier Nov 17 - Dec 11 2026, but 60% of passes fell back after
waits of p90 33 s, saving ~$0.60 a month - [cost-tracking.md](cost-tracking.md#flex-tier-nov-17-2026))
rereads the turns since its last review and may add or patch up to `MEMORY_REVIEW_MAX_OPS`
(3) memories. Design: [spec](../superpowers/specs/2026-11-08-background-memory-review-design.md).

- **Running passes are capped**: a worker runs at most `MEMORY_REVIEW_MAX_RUNNING` (4) at once; a pass over the cap is
  skipped ("Memory review skipped: passes at the cap") and its turns are read
  by the chat's next pass, since the cursor did not move.
- **An unreadable reply fails the pass**: a reply that is not a JSON list
  raises `UnreadableReviewError` ("Memory review pass failed"), so the cursor
  stays and the next turn's pass reads the same messages (before Dec 9 2026 it
  read as "nothing to remember" and the cursor moved past them).
- **When**: `save_message_to_db` calls `note_turn`
  (`src/api/helpers/memory_review_trigger.py`). Per chat, kv namespace
  `memory_review` (reserved: the model cannot write it) keeps a turn counter
  (`<conv>:turns`, bumped atomically; a pass fires on each multiple) and,
  under a separate key, a cursor - the last message a pass reviewed. Separate
  because two workers write them: a turn touches only the counter, a pass only
  the cursor. A pass stops at its triggering reply, so a turn still in flight
  is left for the next one. A turn that called
  `manage_memory` resets the counter but not the cursor, so nothing said before
  it is skipped. One pass reads at most `MEMORY_REVIEW_MAX_TURNS` (12) user
  turns. Runs in every non-anonymous, non-planning chat, Sports and Language
  included; never in agent chats - their runs save the trigger (which can
  carry another agent's model-written text) as user messages. A regenerate
  deletes the cursor message: the next pass starts after its time
  (`cursor_at`). An add the bank already holds (normalized text) is skipped.
  `MEMORY_REVIEW_ENABLED` switches it off (and is off in tests).
- **The pass** (`src/agent/memory_review.py`): a daemon thread; a failure only
  logs and leaves the cursor, so the next pass retries. Conservative by design
  (people, places, schedules, stable preferences, decisions; never moods,
  one-offs, errors or "tool X is broken"). The prompt carries the current bank
  (to patch, not duplicate) and memories the user deleted within the retention
  window as "do not re-add". The conversation sits inside a random boundary tag
  as data; tool outputs are left out and facts must come from what the user
  said.
- **Writes**: adds and patches only, each applied on its own through the tool's
  guards (`apply_single_op` in `tools/memory.py`) - a rejected op is logged and
  dropped, the rest still apply. A full bank rejects adds; patches still apply.
- **The note**: the triggering reply (or, if the user regenerated it
  mid-pass, the reply that replaced it) gets `messages.memory_note` ("Memory
  updated: Ema - ballet on Tuesdays", two items then "and N more"), rendered by
  `messages/memory-note.ts`; a tap opens Memories. The update bumps the sync
  change log and the open chat's merge patches it in place
  (`patchMemoryNotes` in `core/remote-merge.ts`), no re-render.
- **Cost**: added to that reply's cost row (`add_message_cost_usd`), thinking
  tokens billed as output; about $0.0006 a pass in the evals, $0.014 in
  production (Nov 16-23 2026: 64 passes, $0.89, ~$3.80 a month).
- **Measured Nov 16-23 2026**: 64 passes wrote 14 times (9 patches, 5 adds);
  none of the written memories was deleted afterwards, so no sign of noise.
- **Logs**: "Memory review pass" (per pass: messages reviewed, applied, cost)
  and "Memory review applied" (per write: action, memory id, length - no text).
- **Evals**: `memory_review: true` cases call the pass directly on a seeded
  chat and grade its ops as one `manage_memory` call
  (`evals/cases/memory_review_*.yaml`). Each runs as its own fresh user: the
  pass reads the whole bank and the recently deleted memories, which parallel
  cases sharing one user would pollute.
- **Tests**: `test_memory_review.py`, `test_memory_single_op.py`,
  `test_memory_review_trigger.py`, `test_message_memory_note.py`,
  `web/tests/unit/memory-note-merge.test.ts`, `web/tests/e2e/memory-note.spec.ts`.

### Memory Defragmentation

A nightly systemd timer consolidates and cleans up user memories using an LLM.

**When it runs:**
- Nightly at 3:30 AM (with up to 30 min random delay)
- Only processes users with >= `MEMORY_DEFRAG_THRESHOLD` memories (default: 30)
- Uses the `writer` role for quality consolidation

**What it does:**
1. Purges soft-deleted memories past the retention window
2. Merges related memories and removes duplicates
3. Keeps newer information when memories contradict
4. Removes vague or stale memories
5. Leaves protected memories alone

**Guards** (the job is not a privileged path into the bank):
- The plan is requested as a **schema** (`DefragPlan`), not parsed out of prose - a run that
  silently no-ops because the model wrapped its JSON differently is invisible
- Proposed writes go through the same size and category validation as the tool
- A plan that would **grow** the bank (more adds than deletes) is refused - the likeliest
  failure mode is the model writing a consolidated memory and forgetting to delete the originals
- Deletes are soft, so a bad run is recoverable
- Memories created or updated within `MEMORY_DEFRAG_GRACE_DAYS` (default 14) are marked
  RECENT and are read-only to the job - no delete, no update. Before Oct 2026 it deleted a
  third of fresh tool writes within days (including explicit "remember this" requests),
  which users read as "it didn't save". The completion log lists deleted and updated IDs.
- Below the warning threshold the job stops asking for a percentage cut and only merges
  genuine duplicates

**Manual execution:**
```bash
make defrag-memories                                       # Run defragmentation
.venv/bin/python scripts/defragment_memories.py --dry-run  # Preview changes without applying
```

**Key files:**
- [defragment_memories.py](../../scripts/defragment_memories.py) - the job
- [moneypenny-memory-defrag.service](../../systemd/moneypenny-memory-defrag.service) / [.timer](../../systemd/moneypenny-memory-defrag.timer)
- Unit tests: [test_defragment_memories.py](../../tests/unit/test_defragment_memories.py)

---

## Saved Documents (document memory)

The agent keeps a per-user library of important documents (a contract, an equity
waterfall), lists them in every later chat with what each holds and when to use it, and
opens the original when a chat needs it (Nov 24 2026). Design:
[spec](../superpowers/specs/2026-11-24-document-memory-design.md).

### Design Decisions

- **Saved only on purpose**: on the user's request, or after the agent offers and gets a
  yes. Contracts and financials are sensitive; the background memory review never saves
  documents.
- **End dates and replacements are confirmed first**: a save that sets `valid_until` (the
  last day the document holds, a local date) or `replaces` an older version is announced
  ("it ends 2027-11-30, I'll clear it away after that") and waits for a yes. A save with
  neither goes through on the one "keep it".
- **No end date on auto-renewing contracts** (insurance, leases, subscriptions), and an
  **amendment or annex is its own document**, never a replacement of the original.
- **Saves only from files in the current conversation**: `file_id` is a
  `message_id:file_index` id, loaded through `load_conversation_file` and its ownership
  checks ([conversation_files.py](../../src/agent/tools/conversation_files.py)). A file
  past attachment retention is refused with "ask the user to send it again"; a document
  from an older chat is sent again.
- **A copy outside attachment retention**: the bytes are copied into the blob store under
  `doc/<id>` (`make_document_blob_key`), which the [file retention
  sweep](file-handling.md#file-retention) never touches. A purge deletes row and blob.
- **Expiry is date-based only**: the nightly sweep deletes what is past its end date, and a
  replacement retires the old version. No AI judges a document stale - deleting a
  contract by mistake costs far more than keeping one too long.
- **No expiry notification** (the user's choice): Recently deleted in the Library is the
  safety net.
- **One list, no search yet**: every live, unexpired document is listed each turn (the cap
  bounds it); no RAG or `search_documents` until libraries get big.

### Bounds

| Setting | Default | Purpose |
|---|---|---|
| `DOCUMENTS_MAX_ENTRIES` | 50 | Live documents per user; also the `n/50` in the list header. A save past it is rejected ("delete one, or save as a replacement"); a restore past it gets 409. A document past its end date no longer counts, even before the nightly sweep |
| `DOCUMENTS_MAX_TOTAL_BYTES` | 200 MB | Bytes of live, unexpired documents per user: a delete or a replacement frees its space at once (deleted bytes stay stored only for the recovery window). A restore past it gets 409 |
| `MAX_FILE_SIZE_BYTES` | 20 MB | Per saved document too, also for files the agent made itself |
| `DOCUMENTS_SOFT_DELETE_RETENTION_DAYS` | 30 | Recovery window for deleted, expired and replaced documents (longer than memories' 7: a wrongly expired contract should stay recoverable) |
| `DOCUMENT_TITLE_MAX_CHARS` / `DOCUMENT_SUMMARY_MAX_CHARS` / `DOCUMENT_USE_FOR_MAX_CHARS` | 80 / 300 / 200 | The fields listed every turn; overlong ones are rejected, not truncated |
| `DOCUMENTS_MAX_OPS_PER_CALL` | 5 | Operations per `manage_documents` call; a longer batch is rejected whole |

The tool has no per-file cap of its own: an upload is already bounded by
`MAX_FILE_SIZE_BYTES`, and files the agent made in the conversation can be saved too.

### Tools

[tools/documents.py](../../src/agent/tools/documents.py):

- **`manage_documents(operations)`** writes during the turn, like `manage_memory`:
  `save` (`file_id`, `title`, `summary`, `use_for`, optional `valid_until` and `replaces`),
  `update` (any of the text fields or `valid_until`; `""` removes the end date, a past
  date is rejected) and `delete` (soft). Ids are the 8-character short ids or full ones
  ([memory_ids.py](../../src/utils/memory_ids.py)). The batch is validated against its end
  state, so caps hold after a replace or delete in the same call, and one `REJECTED` line
  applies nothing. Success lines: `SAVED <id> "<title>"`, `UPDATED <id>`, `DELETED <id>`.
  A `replaces` is soft-deleted in the same `BEGIN IMMEDIATE` transaction as the insert,
  which also re-checks both caps (`DocumentMixin.add_document`, `DocumentLimits`), so two
  saves at once cannot both pass a check made before either wrote.
- **`open_document(id)`** returns the original through `build_file_content` in
  [file_retrieval.py](../../src/agent/tools/file_retrieval.py), the builder `retrieve_file`
  uses: PDFs and images as-is (the Gemini Files API above `GEMINI_INLINE_FILE_MAX_BYTES`,
  URI cached as `doc:<id>`), Office files as text, text truncated. It only opens live,
  unexpired documents and sets `last_opened_at`. Its result names the document's code
  id: `execute_code(files=['doc:<id>'])` loads a saved document like an attachment
  (`load_saved_document`), so the agent can compute on a waterfall spreadsheet.

The message's file listing tells the model to pass an attachment's id to
`manage_documents` as `file_id` ([message_content.py](../../src/agent/message_content.py)).

### Prompt

`DOCUMENTS_SYSTEM_PROMPT` ([prompt_texts/documents.py](../../src/agent/prompt_texts/documents.py))
sits in the cached static prefix of every non-anonymous profile, next to the memory
instructions. The list is dynamic, added wherever the memory list is, one line per live,
unexpired document ([prompt_documents.py](../../src/agent/prompt_documents.py)):

```
## Saved documents (2/50)
- 3f9a1c2e | Flat lease | lease.pdf, saved 2026-11-24, until 2027-11-30 | <summary> | Use for: <use_for>
```

A user without documents gets no section at all, so it costs nothing. An expired document
leaves the list the day after its end date, before the sweep runs (`Document.expired`).
Snapshots: `tests/fixtures/prompt_snapshots/`.

### Guards

- **Injection scan**: `find_injection` ([threat_patterns.py](../../src/utils/threat_patterns.py))
  on title, summary and use_for, which reach every later turn. The file name (an
  upload's, not model-written) is folded onto the line, capped at 80 characters and
  shown as "(file name hidden)" on a scan hit.
- **Anonymous mode**: both tools unbound (`_ANONYMOUS_EXCLUDED_TOOLS`), no list.
- **Autonomous runs**: neither tool is in `ALWAYS_SAFE_TOOLS`; the list and
  `open_document` go together. A job shown the list (granted `manage_memory`, or all
  tools) can open the documents: `manage_memory` brings `open_document`
  (`GRANT_COMPANIONS` in [permissions.py](../../src/agent/permissions.py), at binding and
  at call time), and an all-tools job gets both tools, like `manage_memory`. Any other run
  needs an explicit grant, re-checked at call time (`check_autonomous_permission`): an
  unattended run reading the web must not plant documents.
  A run's tool summary (`_ACTING_TOOLS` in `standing_create.py`) reads "can change your
  saved documents".
- **Not extract-only**: like `manage_memory`, it has a real side effect whose result the
  model must read; never add it to `EXTRACT_ONLY_TOOL_NAMES`.
- `manage_documents` is in `SIDE_EFFECT_TOOLS` ([lost_actions.py](../../src/api/helpers/lost_actions.py))
  and the loop detector's write set (`_WRITES` in `tool_loops.py`). Both tools' outputs
  stay out of the persisted tool digest (`tool_outputs.py`).

### Nightly sweep

`sweep_documents()` in [defragment_memories.py](../../scripts/defragment_memories.py) runs
after the memory expiry and purge, for all users, before any LLM work (skipped with
`--dry-run`):

1. `expire_documents(today)` soft-deletes documents whose `valid_until` is before today -
   "Documents expired" with the count.
2. `purge_deleted_documents(DOCUMENTS_SOFT_DELETE_RETENTION_DAYS)` deletes rows and blobs -
   "Documents purged".

Restoring an expired document drops its past end date, or the next sweep would delete it again.

### Library and API

The Library shows a **Documents** section between the memories and the app data
([DocumentSection.ts](../../web/src/components/DocumentSection.ts)): title, "Keep until" /
"Expired" or when it was saved, and the size, with Download in the row. The title opens its
details (what it holds, what it is used for, the file name). Uploading or editing there is
not supported: saving goes through chat, where the agent writes the summary.

[routes/documents.py](../../src/api/routes/documents.py) (schemas in
[schemas/documents.py](../../src/api/schemas/documents.py)):

- `GET /api/documents` - live and recently deleted documents, `limit`, `bytes_used`, `bytes_limit`
- `GET /api/documents/<id>/file` - download as an attachment (live or recently deleted); a Czech file name rides in `filename*=` (UTF-8) with an ASCII `filename=` fallback, since the server writes headers as latin-1
- `DELETE /api/documents/<id>` - soft delete
- `POST /api/documents/<id>/restore` - 409 when the library is full (either cap)

### Instrumentation

- "Document saved" (`user_id`, `document_id`, `mime_type`, `size`, `has_end_date`,
  `replaced_id`), "Document opened" (`user_id`, `document_id`, `conversation_id`),
  "Document operation rejected" (`user_id`, `action`, `reason`; every rejected save,
  update, delete or batch), "Documents expired" / "Documents purged"
  (counts). Titles and summaries are never logged.
- `user_documents.last_opened_at`: whether saved documents are ever used.

### Re-measured Dec 13 2026

Nov 24 - Dec 13 (journal and `user_documents`, aggregates only):

- **Used by one user**: 2 PDFs saved (Nov 25 and 27, ~0.8 MB each, no end
  date); nobody else saved anything.
- **Reopened in later chats**: 13 "Document opened" lines, 12 of them in a
  later chat than the one the document was saved from; both documents were
  opened (last Dec 6 and Dec 9). The list costs that user ~1.1k characters
  a turn.
- **Rejections**: 2, both a summary over 300 characters (710, 487); the
  agent shortened it and saved. No expiry or purge yet.
- **The save offer does not happen**: 17 PDFs were uploaded (user1 12,
  user2 5), and the agent's reply to each of the 10 PDF uploads checked
  never mentions saving or the library. The prompt's "offer to save it" line
  is ignored, as prompt-level directives were before; see TODO.
- The check in [regular-review.md](../regular-review.md#2-agents-and-integrations).

### Evals

`evals/cases/documents_*.yaml`: save a fixed-term contract after a yes with its end date,
an auto-renewing one with none, offer without saving, replace a new version, keep an
amendment separate, and open a seeded waterfall to answer an exit question. Cases seed
libraries with the `documents:` field, and every document case runs as its own fresh
user ([evals.md](../testing/evals.md#case-format)).

### Key Files

- [migrations/0103_user_documents.py](../../migrations/0103_user_documents.py) - the `user_documents` table
- [models/documents.py](../../src/db/models/documents.py) - `DocumentMixin`: add (with replace), update, soft delete, restore, usage, expire, purge
- [tools/documents.py](../../src/agent/tools/documents.py) - `manage_documents`, `open_document`
- [prompt_documents.py](../../src/agent/prompt_documents.py), [prompt_texts/documents.py](../../src/agent/prompt_texts/documents.py) - list and instructions
- [routes/documents.py](../../src/api/routes/documents.py), [api/documents.ts](../../web/src/api/documents.ts), [DocumentSection.ts](../../web/src/components/DocumentSection.ts)

### Testing

- [test_documents_tool.py](../../tests/unit/test_documents_tool.py) - batches, caps, rejections, what the model is told
- [test_prompt_documents.py](../../tests/unit/test_prompt_documents.py) - the list line and its omission
- [test_db_documents.py](../../tests/integration/test_db_documents.py), [test_routes_documents.py](../../tests/integration/test_routes_documents.py)
- [test_defragment_memories.py](../../tests/unit/test_defragment_memories.py) - `sweep_documents`
- [library-page.test.ts](../../web/tests/component/library-page.test.ts), [documents.spec.ts](../../web/tests/e2e/documents.spec.ts), [library.visual.ts](../../web/tests/visual/library.visual.ts)

---

## Project scope (Nov 2026)

Memories and saved documents can belong to a project instead of the user: the same
rows with a `project_id`, and `user_id` as the author. Personal lists, counts, the Data
page, defrag and the instructions review filter `project_id IS NULL`; a project chat's
tools reach personal rows plus the chat's project. See [projects.md](projects.md).

## Custom Instructions

Users can customize LLM behavior via a free-text custom instructions field in the settings popup.

### How It Works

1. **Storage**: Custom instructions are stored in the `users.custom_instructions` column (up to `CUSTOM_INSTRUCTIONS_MAX_CHARS`, 8000 characters since Nov 11 2026)
2. **UI**: Settings popup accessible via gear icon button in sidebar (next to memories and logout)
3. **Injection**: Instructions are appended to the system prompt via `CUSTOM_INSTRUCTIONS_PROMPT` constant
4. **Immediate effect**: Changes apply to new messages immediately (no restart needed)

### Example Use Cases

- "Respond in Czech"
- "Be concise, use bullet points"
- "Explain things like I'm a beginner"
- "Always provide code examples in Python"

### API Endpoints

- `GET /api/users/me/settings` - Returns `{ custom_instructions: string }`
- `PATCH /api/users/me/settings` - Updates settings, body: `{ custom_instructions: string | null }`

### Key Files

**Backend:**
- [migrations/0010_add_custom_instructions.py](../../migrations/0010_add_custom_instructions.py) - Database migration
- [models/](../../src/db/models/) - `User.custom_instructions` field, `update_user_custom_instructions()` method
- [prompt_texts/core.py](../../src/agent/prompt_texts/core.py) - `CUSTOM_INSTRUCTIONS_PROMPT` constant; [prompts.py](../../src/agent/prompts.py) - `get_system_prompt()` with `custom_instructions` parameter
- [schemas/settings.py](../../src/api/schemas/settings.py) - `UpdateSettingsRequest` schema (`CUSTOM_INSTRUCTIONS_MAX_CHARS`)
- [routes/settings.py](../../src/api/routes/settings.py) - Settings endpoints
- [routes/chat.py](../../src/api/routes/chat.py) - Passes `custom_instructions` to agent

**Frontend:**
- [settings/instructions.ts](../../web/src/components/settings/instructions.ts) - Custom instructions: saved with its button (or when Settings close), a character count near the limit
- [Sidebar.ts](../../web/src/components/Sidebar.ts) - Gear icon button in user actions
- [api/settings.ts](../../web/src/api/settings.ts) - `settings.get()`, `settings.update()` API methods
- [api.ts](../../web/src/types/api.ts) - `UserSettings` type
- [icons.ts](../../web/src/utils/icons.ts) - `SETTINGS_ICON`
- [settings.css](../../web/src/styles/components/settings.css) - Styles

### Self-tuning

Since Nov 11 2026 the assistant keeps the instructions up to date itself, and
the user only says yes or no ([spec](../superpowers/specs/2026-11-11-instructions-self-tuning-design.md)).
It follows [program self-tuning](ui-composer.md#self-tuning) for the coaches.

- **The line between instructions and memory.** A lasting rule about the form
  of the replies (format, length, tone, language) belongs in the instructions;
  a fact about the user belongs in memory - also when phrased as a rule ("I'm
  vegetarian, never suggest meat" saves the fact). The memory prompt and the
  background memory review no longer save form rules as memories; in a coach
  chat they go to `propose_setup_change`, in an anonymous chat they hold for
  that chat only.
- **In the moment.** In an ordinary non-anonymous chat, `propose_instruction_change`
  files a `custom_instructions` card: the passage before/after, "Applies to:
  every chat" (instructions reach the coaches and agents too), and the dated
  turns it rests on. Its result tells the model not to save the rule as a
  memory as well. An ignored card may come back once, at least
  `SETUP_REOFFER_AFTER_DAYS` later, counted per user; a card still pending in
  another chat counts as ignored (a card expires only when its own chat goes
  on), and offering it again expires that one.
- **Review.** Settings → AI Instructions → **Review**: one structured call
  (the `standard` role) over the instructions, the memory bank, the
  declined list and the last `INSTRUCTIONS_REVIEW_MESSAGES` user messages in
  ordinary chats, each next to the reply it answered. At most
  `INSTRUCTIONS_REVIEW_MAX_SUGGESTIONS`, shown with the Quick actions Review's
  cards (`QuickActionsReview.ts`, generic over what apply returns). Pressing
  Review saves unsaved typing first; an accepted change lands in the textarea.
- **The change model** (`src/services/instructions_tuning.py`): one passage edit
  (append / replace / remove) and/or one memory write; a move is both, applied
  all or nothing in one transaction (`apply_instructions_change`). A replace or
  remove applies while its passage is in the text exactly once (gone: "no
  longer applies"; twice: refused), so edits elsewhere in the text never stale
  a suggestion. Memory halves carry the content they were suggested against;
  a changed memory is a collision, answered 409 with the suggestion rebuilt
  (the Review shows it in place). Protected memories are never touched; a new
  memory only as the other half of moving a passage out.
- **Evidence.** New wording and a removed rule need a dated turn on a day the
  user wrote ("YYYY-MM-DD: ..."); clean-up may cite the items themselves
  ("Memory: ..." / "Instructions: ..."), but must name what it acts on: a move
  or a changed memory quotes that memory, a removed duplicate also what it
  duplicates. A quote shorter than 12 characters must be the whole item. Declines live in KV namespace `instructions_tuning`
  (reserved), key `declined`; a declined suggestion needs a newer dated turn.
- **Edits stay local and don't duplicate.** A removal closes only the gap it
  left (the rest of the text stays as written); a rule already in the
  instructions or a fact already remembered is not suggested or applied again;
  a delete re-checks the memory's content inside the transaction; memories
  changed here keep their search embeddings in step, like `manage_memory`.
  A suggestion that can never apply (400) closes in the list instead of
  offering Accept again. A protected memory may be quoted as what a duplicate
  duplicates; it is never a target.
- **Safety.** Proposed text passes `find_injection` (it reaches every system
  prompt); the review fences the turns with a random boundary as data.
- **Cost.** The tool's declaration adds ~1.7 KB (~430 tokens) to every ordinary
  chat request; a Review is one flash call.
- **Logs** (counts in the [regular review](../regular-review.md)):
  "Instructions suggestion resolved" (source card / review, outcome, target
  instructions / memory / move), "Instructions change refused" (reason),
  "Instructions change proposed", "Instructions changed" (target, length),
  "Instructions review" (returned, suggestions, turns, memories, output_tokens,
  cost_usd, duration_ms); "Instructions review unreadable" when the model's
  answer could not be parsed - shown as a retryable error (502), never as
  "nothing to change" (both Reviews; Nov 11 2026 a parse failure was
  indistinguishable from an empty answer).
- **A dropped connection** (iOS drops a backgrounded PWA's requests - Nov 11
  2026 the server answered while the phone had given up): both Reviews' clients
  retry the read once (`retryDropped`, api/setup-review.ts) before the error.
- **Cards in chat** (`program_setup`, `custom_instructions`) carry their field
  rows in the option payload (`changes`); `proposal_to_response` exposes them
  and the card renders them like the Review, with Why under the title,
  "Based on" as dated quotes and "Applies to" as a closing note. Cards filed
  before keep their text rows.
- **Configuration**: `CUSTOM_INSTRUCTIONS_MAX_CHARS` (8000),
  `INSTRUCTIONS_REVIEW_MESSAGES` (60), `INSTRUCTIONS_REVIEW_MESSAGE_CHARS` (600),
  `INSTRUCTIONS_REVIEW_REPLY_CHARS` (300), `INSTRUCTIONS_REVIEW_MAX_SUGGESTIONS` (8);
  the timeout is `PROGRAM_REVIEW_TIMEOUT_SECONDS`, the re-offer gap and declined
  list size `SETUP_REOFFER_AFTER_DAYS` / `SETUP_DECLINED_MAX`.
- **API**: `POST /api/users/me/instructions-review` (suggestions), `/apply`
  (body: change, summary, evidence; returns `custom_instructions`), `/reject`.
- **Evals**: `instructions_style_rule`, `instructions_length_rule`, `instructions_one_off`,
  `instructions_fact_stays_memory`, `instructions_fact_in_a_rule`,
  `memory_review_skips_style_rule` (those with `save_user_turns` save the
  chat's user turns, as production does before the turn); 15/15 over 3 runs
  on Nov 11 2026.
- **UI**: both Reviews use the app's own pieces - `btn btn-primary/secondary
  btn-sm`, the shared `EmptyState` (compact, success) for "Nothing to change"
  and "All done", cards on the raised row surface; in Settings the header is
  icon + label with a close button, never a leading "Done".

### Testing

- **Backend unit tests**: [test_instructions_tuning.py](../../tests/unit/test_instructions_tuning.py), [test_instructions_review.py](../../tests/unit/test_instructions_review.py), [test_instructions_tool.py](../../tests/unit/test_instructions_tool.py)
- **Review route tests**: [test_routes_instructions_review.py](../../tests/integration/test_routes_instructions_review.py)
- **Component tests**: [settings-instructions-review.test.ts](../../web/tests/component/settings-instructions-review.test.ts)
- **Backend integration tests**: [test_routes_settings.py](../../tests/integration/test_routes_settings.py)
- **E2E tests**: [settings.spec.ts](../../web/tests/e2e/settings.spec.ts)
- **Visual tests**: [popups.visual.ts](../../web/tests/visual/popups.visual.ts) - `popup-settings.png`, `popup-settings-empty.png`, `popup-settings-warning.png`

---

## Anonymous Mode

Anonymous mode allows users to chat without memory retrieval/storage, without reading past
conversations, and without integration tools (Todoist, Google Calendar).

### How It Works

1. **UI Toggle**: incognito icon button in the input toolbar (rightmost position)
2. **Per-conversation state**: stored in the Zustand store *and* persisted to the
   `conversations.anonymous_mode` column
3. **Survives reload**: the flag is read back when the conversation loads. It used to be
   runtime-only, so a conversation the user had marked private silently became
   memory-enabled after a refresh.
4. **Default OFF**: new conversations start with anonymous mode disabled

### What Anonymous Mode Disables

- **Memory retrieval**: user memories are not injected into the system prompt
- **Memory writes**: `manage_memory` is not bound, so no write can be attempted, and
  the background memory review skips the chat
- **Conversation search**: `search_conversations` / `read_conversation` are not bound -
  otherwise a "private" chat could pull back the history the user stepped away from
- **Integration tools**: Todoist and Google Calendar are excluded
- **Integration documentation**: the system prompt omits Todoist/Calendar docs (the LLM
  does not even know these tools exist)

### Key Implementation Details

**Frontend:**
- `anonymousModeByConversation: Map<string, boolean>` in [store.ts](../../web/src/state/store.ts)
- Toggle in [toolbar.ts](../../web/src/core/toolbar.ts); persists via
  `conversations.setAnonymousMode()` and is adopted on load in [conversation.ts](../../web/src/core/conversation.ts)
- State migrates from temp ID to permanent ID when a conversation is first persisted

**Backend:**
- `conversations.anonymous_mode` column ([migration 0047](../../migrations/0047_add_conversation_anonymous_mode.py))
- `PATCH /api/conversations/<id>/anonymous-mode` persists the toggle
- [routes/chat.py](../../src/api/routes/chat.py) ORs the stored flag with the request flag,
  so a stale client cannot un-anonymise a conversation and a brand-new conversation can be
  anonymous before the toggle is persisted
- `_ANONYMOUS_EXCLUDED_TOOLS` in [tools/__init__.py](../../src/agent/tools/__init__.py)
- `get_system_prompt(anonymous_mode=True)` skips memory injection and productivity docs

### Testing

- **Backend unit tests**: `TestGetToolsForRequest` in [test_tools.py](../../tests/unit/test_tools.py),
  `TestGetSystemPromptAnonymousMode` in [test_prompts.py](../../tests/unit/test_prompts.py)
- **Route tests**: `TestAnonymousMode` in [test_routes_conversations.py](../../tests/integration/test_routes_conversations.py)
- **E2E tests**: "Chat - Anonymous Mode" describe block in [anonymous-mode.spec.ts](../../web/tests/e2e/chat/anonymous-mode.spec.ts)
- Includes regression test for the temp-to-permanent ID transition bug

## See Also

- [Integrations](integrations.md) - integration tools disabled in anonymous mode
- [Conversation Context](../architecture/conversation-context.md) - history enrichment and compaction
- [Testing Guide](../testing.md) - Testing patterns for memory and context features
