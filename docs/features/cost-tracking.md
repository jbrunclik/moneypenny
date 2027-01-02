# Cost Tracking

The app tracks API costs per conversation and per user per calendar month, accounting for token usage and image generation.

## Overview

Cost tracking provides:
- Per-conversation cost totals
- Per-user monthly cost aggregation
- Per-message cost breakdown
- Separate tracking for image generation costs
- Currency conversion for display
- Cost history with monthly breakdown

## How It Works

### 1. Token Usage Tracking

Token counts are extracted from `usage_metadata` in LangChain's `AIMessage` and `AIMessageChunk` objects (both batch and streaming modes).

**Memory efficiency:**
Token usage is tracked efficiently during streaming by extracting and accumulating counts immediately from each chunk, rather than storing entire message objects. Only the final token counts are kept in memory.

### 2. Image Generation Costs

Image generation costs are calculated from the `usage_metadata` the image backend reports
([image_backends.py](../../src/agent/tools/image_backends.py)), which names the model that
ran (`model`; results saved without one price as `gemini-3-pro-image`, the model before Nano Banana 3).

Costs are calculated with separate pricing for:
- Prompt tokens (input)
- Candidate/thought tokens (output)

Stored separately in `image_generation_cost_usd` column for display in image generation popup.

### 3. Cost Calculation

Costs are calculated using model pricing from [config.py](../../src/config.py) and converted to the configured currency (default: CZK).

**Currency conversion:**
- Costs are stored in USD
- Converted to display currency on retrieval
- Currency rates updated daily via systemd timer

### 4. Database Storage

Costs are stored in the `message_costs` table:

```sql
CREATE TABLE message_costs (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    cost_usd REAL NOT NULL,
    created_at TEXT NOT NULL,
    image_generation_cost_usd REAL DEFAULT 0.0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,  -- subset of input_tokens
    tool_rounds INTEGER NOT NULL DEFAULT 0,
    tool_call_count INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    tool_errors INTEGER NOT NULL DEFAULT 0,
    tools_used TEXT,       -- JSON list
    job_id TEXT,           -- the standing job that ran the turn, if any
    stopped_by TEXT,       -- the turn budget that stopped it, if any
    turn_timing TEXT       -- JSON phase timings (freshness gate, model calls)
);
```

**Note**: `delete_conversation()` intentionally preserves cost data for accurate reporting.

### Side calls (`side_costs`, from Nov 15 2026)

Model calls outside a chat turn record their spend in `side_costs` (`feature`,
`model`, tokens, `cost_usd`, `user_id` when known) through
[`record_side_cost`](../../src/services/side_costs.py), which takes either SDK's
usage and never raises into the call: `title`, `program_review`,
`instructions_review`, `ai_assist`, `compaction`, `memory_review`,
`memory_defrag` (the nightly script), `memory_summary` and `grounding_confirm`.
The freshness gate and the grounding check are part of the turn's cost already. Embeddings (Nov 23
2026) are recorded as `embedding` by `db.record_embedding_cost` - in the db layer,
since the background message and memory embeds run there - at every embed (saved
messages and memories, `search_memory` and past-chat search queries). The Gemini
API returns no usage for them, so tokens are estimated as characters sent /
`EMBEDDING_CHARS_PER_TOKEN` (4), priced at `gemini-embedding-001`'s $0.15 per 1M;
expect a few cents a month. The admin page adds
them to the family totals and lists them per feature (Nov 16 2026,
[admin.md](admin.md)).

**Lost turns** (`lost_turn`, Nov 27 2026): a turn's usage arrives only with its
final event (stream) or return value (batch), so a turn that crashed or timed
out after completed model calls recorded nothing although Google billed them
(a 13-tool turn whose last call hit a 504). `recording_lost_usage` in
[chat_turn.py](../../src/api/helpers/chat_turn.py) counts every completed call
(`collecting_model_usage`) and, when no usage was delivered, writes them as one
`lost_turn` row per model that answered, at its standard rates, with a "Turn
lost its usage; recorded as a side cost" warning. The
failed call itself is not billed (Google: 4xx/5xx errors cost no tokens).

**Each cost in one place (Jan 2 2027):** the memory review's cost was added to
the reply's `message_costs` row as well as to `side_costs`, and the admin totals
add both tables: about $2.90 too much from December 1 to January 2. It is in
`side_costs` only now (older rows are not corrected). A scheduled run that
paused for an approval or failed recorded nothing; it now saves one
`message_costs` row per model with a `message_id` starting `unfinished:` and its
`job_id`, so the job's daily budget counts it.

### Providers (Dec 2026)

`message_costs.model` and `side_costs.model` record the model that actually ran,
so costs compare per provider ([model-providers.md](model-providers.md)). OpenAI prices come from
the Azure Retail Prices API (Global Standard, dated next to the `MODEL_PRICING`
entries); Azure bills automatic prompt-cache writes at 1.25x input
(`cache_write`, `calculate_token_cost(cache_write_tokens=)`). Gemini 4 does the
same from Jan 12 2027 ([below](#gemini-cache-writes-from-jan-12-2027)). Flex exists on
Foundry for Sol, Astra and Luna but not Terra, so OpenAI's `standard`-role side
calls run at the full price.

A conversation stores a slot (`fast`, `balanced`, `advanced`); the save resolves it to the
active provider's model before pricing (`save_message_to_db`). From the slot change until
Dec 9 2026 the slot itself was priced and recorded: `message_costs.model` read `fast` and
`get_model_pricing` priced the unknown name as Hydrogen (8 rows, Dec 9). An unknown name
still prices as Hydrogen but logs `Unknown model priced as Hydrogen`.

### Flex tier (Nov 17 2026)

Gemini's Flex tier bills `FLEX_PRICE_RATIO` (0.5) of the standard price for
calls that can wait: it queues them (a tiny Hydrogen call took 48-84 s, a
memory review 57-157 s), may refuse under load, and never upgrades itself.
`generate_on_flex` ([src/agent/flex.py](../../src/agent/flex.py)) asks for
`service_tier=flex` with a `FLEX_TIMEOUT_SECONDS` (600) client timeout and runs
the call again on standard on 429, 503, 504 or a timeout ("Flex call fell
back", with `reason` and `waited_ms`). The tier that served a call comes from
the `x-gemini-service-tier` response header (`served_tier`; usage_metadata
does not carry it), so a fallback is priced at the standard rate;
`side_costs.service_tier` is 'flex' for Flex rows and NULL otherwise.

The nightly memory defrag (`MEMORY_DEFRAG_FLEX`, Carbon; its call moved from LangChain to the SDK
with `DefragPlan` as `response_schema`, Nov 17 2026) uses it; the background memory
review did too until Dec 11 2026, when it moved to standard (below). A first Carbon
probe hit a 504 after 179 s: the SDK sends the client timeout as
`X-Server-Timeout`, so the server gave up at the shared client's 180 s - with
`FLEX_TIMEOUT_SECONDS` Carbon on Flex answered in 5-9 s. Not evals: the agent
runs through LangChain, which cannot send the tier, and the judge is ~6% of a
run's cost (a smoke run's judge: $0.08 of $1.28), not worth a queue on every
case. Batch (up to 24 h) fits none of them.

Re-measured Nov 30 2026 (Nov 17-30, `side_costs` and the journal): of 113
memory review passes, 48 ran on Flex ($0.401, $0.008 a pass) and 60 fell back
on a 503 ($0.947, $0.016 a pass); a fallback waited a median 2.5 s before the
standard call. Defrag ran on Flex 12 nights of 14 ($0.193; one 504 after the
full 600 s). About half the reviews fall back, but the fallback costs only a
few seconds of a background thread and the Flex half still saves ~$0.4 a
fortnight, so both flags stay on.

Re-measured Dec 9 2026 (30 days): `memory_review` ran 68 calls on Flex and 104 on
standard (60% fell back, 94 of 95 fallbacks on 503) after waits of p90 33 s, p99
262 s, saving ~$0.60 that month ($0.0084 against $0.0153 a call); defrag fell
back 3 times in 23. Decided Dec 11 2026: the review runs on standard so passes
land without the wait (`MEMORY_REVIEW_FLEX` removed); defrag keeps Flex.

Thinking level: side calls go through `chat_model()`
([gemini_clients.py](../../src/agent/gemini_clients.py)), which sends no
thinking level unless asked - and Gemini 4 Hydrogen's API default is high. Each
Hydrogen side call names its own (Nov 16 2026, measured live on the same
prompts): `AI_ASSIST_THINKING_LEVEL` and `DEEP_RESEARCH_FOLLOWUP_THINKING_LEVEL`
are `low` (same crons, prompts and follow-up questions, 1.5-2x faster, ~60%
fewer output tokens); `PROGRAM_REVIEW_THINKING_LEVEL` and
`INSTRUCTIONS_REVIEW_THINKING_LEVEL` stay `high` - at low the instructions review
left out the new text a `move_to_instructions` suggestion needs in 5 of 6 runs,
so the suggestion was dropped, and medium was no faster or cheaper than high.
Compaction and the memory review set low through the google-genai SDK directly;
titles, the gate and the grounding check run on Flash-Lite.

## UI Display

### Conversation Cost

Shown under the input box, updates after each message.

### Monthly Cost

Shown in the sidebar footer, clickable to view cost history.

### Cost History Popup

Shows monthly breakdown with total cost.

### Message Cost Button

Dollar icon appears on assistant messages, opening a popup with:
- Token counts (input/output)
- Token costs
- Image generation cost (if applicable)
- Total cost
- Model used

### Image Generation Popup

Shows the cost of image generation only (excluding prompt tokens).

## Cost Calculation Details

### Token Costs

Calculated from `input_tokens` and `output_tokens` using per-million-token pricing:

```python
input_cost = (input_tokens / 1_000_000) * model_price_per_million_input
output_cost = (output_tokens / 1_000_000) * model_price_per_million_output
total_token_cost = input_cost + output_cost
```

### Image Generation Costs

Calculated from `usage_metadata` with three rates: prompt tokens at the input rate, image output tokens (`image_output_token_count`, from the IMAGE entry of `candidates_tokens_details`) at `image_output` ($120/M, ~$0.134 per 1K image), and remaining text + thinking output at `output` ($12/M). Without a modality breakdown, all candidate tokens are billed as image output. OpenAI's reference images (an edit) bill as `image_input_token_count` at the model's `image_input` rate. Stored separately in `image_generation_cost_usd` column.

### Other Tools

Web search runs on provider free tiers (Brave, Exa, Linkup, Tavily, then
ddgs), counted against monthly quotas (`SEARCH_QUOTA_*_MONTHLY`) rather than
priced per turn. Pages read through the Exa fallback (403/429, PDFs) bill
about $0.001 each into Exa's counter, logged as "Page read via fallback" with
`cost_usd`.
None of this is in `message_costs`.

## Prompt Caching & Known Limitations

Long conversations (especially program conversations and multi-round tool turns)
re-send a large stable prefix on every LLM call. A few durable facts govern how
caching affects tracked cost:

- **Gemini 4 caches implicitly only.** Its API rejects `caches.create` (400).
  Chats use a split layout so the prefix stays stable - the profile's static
  prompt (`CacheProfile` in [prompts.py](../../src/agent/prompts.py)) as the
  leading SystemMessage, tools bound, the per-turn `[CONTEXT]` just before the
  user message, mid-turn guidance as a wrapped HumanMessage
  (`tool_round_check.py`) - and Gemini caches it implicitly at the
  `cached_input` rate. A Nov 12 2026 probe: two requests sharing a 32k-token
  prefix and differing at the end hit 30k cached tokens on all three Gemini 4
  models. (On Gemini 3 implicit caching never hit - 0 of 7 requests in a Nov 7
  2026 probe - and an explicit context cache did the saving; that code path was
  removed in Nov 2026 once both chat models were Gemini 4.)
- **Cached tokens are recorded and discounted.** Cache hits are read from
  `usage_metadata.input_token_details.cache_read`, aggregated as
  `cached_input_tokens` in `usage_info`, and billed at the model's `cached_input`
  price in `calculate_token_cost()` ([src/services/costs.py](../../src/services/costs.py)).
  `input_tokens` from the API already *includes* the cached subset; the cost code
  splits it into cached/uncached rather than double-counting. (Earlier builds did
  not record `cache_read` and therefore overstated cost — that gap is closed.)
- **Streaming usage is delta-encoded.** `input_tokens` and `cache_read` arrive
  once per LLM call (not per chunk), so summing usage across streamed chunks and
  across messages in a turn is correct and does not double-count.
- **Fixed per-round overhead.** Each tool round re-sends the system prompt plus the
  full tool-schema declarations. Even at the implicit-cache rate, a turn with N
  sequential tool rounds pays this fixed overhead N times — the main reason
  multi-round tool turns dominate cost.

### Gemini cache writes (from Jan 12 2027)

From that day Gemini 4 bills tokens written to its implicit cache at 1.25x input
(`MODEL_PRICING_CHANGES`); reads stay at 0.05x, and Gemini 3 models and the Batch
API are exempt ([Google's caching page](https://aistudio.google.com/docs/caching),
read Jan 2 2027). December's use puts it at about $20-25 a month.

- **The count is an estimate.** Neither SDK's usage carries the written tokens, so
  `cache_write_tokens()` ([costs.py](../../src/services/costs.py)) takes all
  uncached input of a call with at least `GEMINI_CACHE_MIN_INPUT_TOKENS` (4,096).
  That is an upper bound: Google recomputes the last ~2,000 tokens of a follow-up
  at the plain rate. Gemini is recognised by `response_metadata.model_provider`,
  not by a missing count: LangChain also drops OpenAI's when it is empty.
- **No opt-out for us.** `cache_control: {"mode": "off"}` exists on the
  Interactions API only; the app calls `generateContent` (google-genai 3.7.0 has
  no such field). It would save about $1 a month on the one-shot side calls.

### Per-turn cost after the prompt cuts (Nov 20 2026)

The Nov 14 cuts took a minimal live call from 23,435 to 17,217 input tokens
(tool manuals moved into skills or onto tool results, duplicate prompt
sections removed). Measured a week later from `message_costs` (Hydrogen chat
turns, no job runs):

| | To Nov 14 | Nov 17-20 |
|---|---|---|
| All turns: cost | $0.0717 (149 turns) | $0.0686 (262 turns) |
| All turns: input / cached | 73.2k / 37.3k (51%) | 66.9k / 34.9k (52%) |
| No-tool turns: cost | $0.0454 (100 turns, Nov 12-14) | $0.0361 (134 turns) |
| No-tool turns: input, cached share | 35.1k, 29% | 26.1k, 30% |

- No-tool turns show the cut cleanly: 26% fewer input tokens, 20% cheaper.
- Across all turns the gain is 4%: history length and tool rounds dominate
  (Nov 15-16 averaged $0.0824 at 1.25 rounds on two long product threads).
- The smallest first call of a day was 19.7k-23.1k tokens (`turn_timing.calls`,
  from Nov 15): a real turn adds the `[CONTEXT]` block and memories to the
  17.2k floor.
- The cached share did not move: 30% on no-tool turns, 20% on the first call
  of all turns. A shorter `[CONTEXT]` (Nov 16) saves tokens, not cache misses.

### Cache levers decided (Nov 23 2026)

A week of per-call telemetry (`turn_timing.calls`, Nov 16-23, 600 Hydrogen
chat turns, $0.068 a turn, 66k input, 53% cached) settled which levers
are worth pulling:

| Gap since the prefix was last sent | First calls | Cached |
|---|---|---|
| under 1 min | 159 | 38% |
| 1-5 min | 237 | 30% |
| 5-15 min | 73 | 12% |
| 15-60 min | 66 | 5% |
| over 60 min | 47 | 0% |

Later rounds of a turn were 77% cached (570 calls).

- **Per-user tool sets: go.** 152 of 600 first calls (25%) followed another
  user's send of the same prefix, and those were only 9% cached (the same
  user's: 30%). Splitting the prefix loses at most their 417k cached tokens a
  week (~$0.55), less than leaving out unused integration tools saves. Users
  already sent 3-16 distinct prefixes each (models, profiles), so the prefix
  was never one shared block.
- **Keeping the prefix warm: no.** The implicit cache fades after about 5
  minutes. A ping every few minutes through the day costs ~$4 a week, and it
  would win ~$2 on the 186 first calls that came 5+ minutes after the last send.
- **Condensed memories: keep.** 8 of 600 turns (1.3%) fetched a memory's full
  text, against the 1-in-4 limit; every memory over 150 characters has a summary.
- **Side calls** that week: compaction $1.28 (55 calls, 0% cached), memory
  review $0.88, defrag $0.16, titles and memory summaries ~$0.01 each;
  `ai_assist` had no calls since Nov 12. Chat turns: $42.63.

### Prompt shrinking closed (Dec 12 2026)

First and later model calls of chat turns since Nov 24 (`turn_timing.calls`,
no job runs) settled the last open step of the prompt-shrink work:

| Model (window) | Call | Calls | Avg input | Cached | Median cached |
|---|---|---|---|---|---|
| Hydrogen (Nov 24 - Dec 7) | first | 848 | 30.6k | 25% | 0% |
| Hydrogen (Nov 24 - Dec 7) | later | 644 | 37.5k | 79% | 86% |
| Neon (Nov 24 - Dec 7) | first | 109 | 39.3k | 20% | 0% |
| Neon (Nov 24 - Dec 7) | later | 142 | 46.5k | 85% | 89% |
| GPT-6.1 Terra (Dec 8+) | first | 120 | 26.2k | 35% | 44% |
| GPT-6.1 Terra (Dec 8+) | later | 148 | 40.0k | 67% | 74% |

- **Tool rounds on Gemini are already cached** (median 86-89%), so caching
  the turn's prefix explicitly would win nothing.
- **First calls on Gemini are cold** (median 0%): the user's next message
  usually comes after the implicit cache has faded, and a smaller prefix does
  not change that. Another 2k tokens cut from the prefix would save about
  $4 a month on Hydrogen, so after five rounds of cuts (23.4k -> 17.2k) the
  fixed prompt is no longer a lever.
- **OpenAI's later calls cache less** (67% against Gemini's 79-85%) although
  each round resends the same prefix seconds later. No call sets
  `prompt_cache_key`, the hint OpenAI routes cache hits by; see TODO.

### Cost knobs measured (Dec 9 2026)

On Gemini-priced turns, so re-price them if the provider changes:

- **Low-thinking routing** saved ~$0.6-9 a month (1,177 gate-`low` turns in 6 weeks;
  no clean counterfactual).
- **Compaction threshold** rarely binds: 17 of 1,009 chat turns (Nov 24 - Dec 8) started
  above 60k input. Each 10k tokens of history costs ~$0.014 a turn, so 60k -> 90k would
  cost under ~$1 a month.
- **Spend banner** never showed: 0 of 116 user-days over $10 since Nov 7 (highest $7.96).
- **$0.40 turn cost ceiling** stopped 7 of 1,504 chat turns since Nov 18 (0.5%), plus 4
  time stops. $0.60 would cost at most ~$2 a month more; kept at $0.40 (Jiri, Dec 9).

## Currency Rate Updates

Currency exchange rates are stored in the database (`app_settings` table) and updated daily via a systemd timer.

### Automatic Updates (systemd timer)

- Runs daily at 4:00 AM (with up to 30 min random delay)
- Fetches rates from [open.er-api.com](https://open.er-api.com) (free, no API key required)
- Updates rates for USD, CZK, EUR, GBP
- Automatically enabled when running `make deploy`
- View logs: `journalctl --user -u moneypenny-currency`

### Manual Update

```bash
make update-currency  # Fetch and update rates immediately
```

### Fallback Behavior

- If DB has no rates (first run), falls back to hardcoded defaults in `Config.CURRENCY_RATES`
- If API fetch fails, existing rates are preserved
- Rates are loaded fresh from DB on each currency conversion (no app restart needed)

## Price Changes (Nov 2026)

A cost is calculated once, when the message is saved, and stored; the charts,
the admin overview and the daily spend warning all read the stored values. So a
provider price change only has to apply from its effective instant on:
`get_model_pricing(model, at=None)` starts from `MODEL_PRICING` and applies every
`MODEL_PRICING_CHANGES` entry in force at `at` (now when omitted). Add a known
future change there ahead of time - no deploy on the day - and keep
`MODEL_PRICING` as the rates before the first change, so older costs and tests
that pin a date stay right. Tests that assert a rate pin the clock
(`src.utils.clock._now`), or they break on the switch date.

## Configuration

```bash
# .env
COST_CURRENCY=CZK  # Display currency (default: CZK)
```

```python
# src/config.py
MODEL_PRICING = {
    "gemini-4-hydrogen": {
        "input": 1.50,         # Per million tokens
        "cached_input": 0.075,
        "output": 7.50,        # Per million tokens (thinking included)
    },
    # ... other models
}

# Dated changes, in date order: from that instant, get_model_pricing() applies them
MODEL_PRICING_CHANGES = {
    "gemini-4-carbon": [
        (datetime(2026, 12, 1, tzinfo=UTC), {"input": 4.00, "cached_input": 0.20, "output": 20.00}),
    ],
}

CURRENCY_RATES = {
    "USD": 1.0,
    "CZK": 23.0,  # Fallback if DB has no rates
    "EUR": 0.92,
    "GBP": 0.79,
}

COST_HISTORY_MAX_MONTHS = 120      # Maximum months for cost history queries
COST_HISTORY_DEFAULT_LIMIT = 12    # Default months returned
STREAM_CLEANUP_THREAD_TIMEOUT_SECONDS = 600  # Cleanup thread's least wait (seconds); a turn's own deadline + 120 s when longer
STREAM_CLEANUP_WAIT_DELAY_SECONDS = 1.0      # Delay before checking if message was saved
```

## Key Files

### Backend

- [costs.py](../../src/services/costs.py) - Cost calculation and currency conversion utilities; `calculate_and_save_message_cost()` and the per-component helpers (`calculate_image_generation_cost_from_tool_results()`, delegate, grounding, freshness, deep research)
- [config.py](../../src/config.py) - Model pricing and currency rates
- [models/](../../src/db/models/) - Cost CRUD methods
- [turn_usage.py](../../src/agent/turn_usage.py) - Token usage extraction from `usage_metadata`
- [tools/image_generation.py](../../src/agent/tools/image_generation.py) - Image generation tool includes `usage_metadata` in response
- [routes/costs.py](../../src/api/routes/costs.py) - Cost API endpoints

### Frontend

- [toolbar.ts](../../web/src/core/toolbar.ts) - `updateConversationCost()` updates cost display after messages
- [CostHistoryPopup.ts](../../web/src/components/CostHistoryPopup.ts) - Cost history: this month and its days, the months before it, and for admins the way to the admin tools
- [MessageCostPopup.ts](../../web/src/components/MessageCostPopup.ts) - Message cost popup component
- [ImageGenPopup.ts](../../web/src/components/ImageGenPopup.ts) - Image generation popup (shows image generation cost)
- [UserMenu.ts](../../web/src/components/UserMenu.ts) - Cost history entry
- [messages/actions.ts](../../web/src/components/messages/actions.ts) - Cost button rendering in message actions

### Systemd

- [update_currency_rates.py](../../scripts/update_currency_rates.py) - Python script that fetches and saves rates
- [moneypenny-currency.service](../../systemd/moneypenny-currency.service) - Systemd service (oneshot)
- [moneypenny-currency.timer](../../systemd/moneypenny-currency.timer) - Daily timer

## API Endpoints

- `GET /api/messages/<message_id>/cost` - Get cost for a single message
- `GET /api/conversations/<conv_id>/cost` - Get total cost for a conversation
- `GET /api/users/me/costs/history?limit=12` - Monthly cost history, and this month day by day (`days`)

## See Also

- [Image Generation](image-generation.md) - Image generation costs
- [Database Schema](../architecture/database.md) - Cost table schema
- [Testing Guide](../testing.md) - Testing cost tracking
