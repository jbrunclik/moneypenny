# Model Providers (Gemini / OpenAI)

Every model call runs on one of two providers: **Gemini** (Google AI Studio)
or **OpenAI** (models deployed on Azure AI Foundry). One admin switch picks
the provider for everyone; nothing else changes. The app runs entirely on
either one, and never falls back from one provider to the other, so access
to one can be cut without touching the code. Shipped Dec 2026.

## Roles

Code asks for a **role**, never a model id. `Config.MODEL_ROLES[provider][role]`
maps it ([src/config.py](../../src/config.py)):

| Role | Used by | Gemini | OpenAI |
|---|---|---|---|
| `fast` | the Fast slot, jobs, `delegate_task`, deep-research subagents | gemini-4-helium | gpt-6.1-terra |
| `balanced` | the Balanced slot (admin-only) | gemini-4-neon | gpt-6.2-sol |
| `advanced` | the Advanced slot (admin-only) | gemini-4-carbon | gpt-6.3-astra |
| `light` | freshness gate and grounding check (Gemini on both), titles, memory summaries | gemini-3.5-flash-lite | gpt-6-luna |
| `standard` | compaction, memory review, program and instructions reviews, AI assist, deep-research follow-up extraction | gemini-4-helium | gpt-6.1-terra |
| `writer` | deep-research report, memory defrag | gemini-4-carbon | gpt-6.2-sol |
| `embedding` | semantic recall | gemini-embedding-001 | text-embedding-3-small |
| `image` | `generate_image` | gemini-nano-banana-3 | gemini-nano-banana-3 (Gemini on both) |

- `resolve(role)` ([src/services/model_provider.py](../../src/services/model_provider.py))
  returns the active provider's model. Side calls use `side_chat_model` /
  `run_side_text` / `run_side_structured` ([src/agent/side_models.py](../../src/agent/side_models.py)).
  A source scan (`tests/unit/test_side_models.py`) checks which role each
  call site asks for, and that no other file names a model.
- The per-feature `*_MODEL` env knobs (`TITLE_GENERATION_MODEL`,
  `GROUNDING_CHECK_MODEL`, `EMBEDDING_MODEL`, `IMAGE_GENERATION_MODEL`,
  `DEEP_RESEARCH_WRITER_MODEL`, ...) are gone: the role table decides.

### Fast on Gemini 4 Helium (Dec 18 2026)

Helium replaced Hydrogen in `fast` and `standard` on its release day, at the
same $1.50/$7.50 per 1M tokens. The smoke evals (27 cases, one run each) had
the same pass rate (Helium 26/27, its one failure the live-web case that also
fails on Hydrogen) but cost ~12% more ($1.01 against $0.90 without that case)
and took ~10% longer: Helium writes a little less on `low`/`medium` turns and
thinks far longer on `high` ones (`ask_choice_real_fork` 7.0k output tokens
against 2.7k). Hydrogen keeps its price entry for past costs and maps to Fast
in `LEGACY_MODEL_SLOTS`. In production it held up (822 turns to Jan 2 2027 against
1,032 Hydrogen turns): $0.064 a turn on both, p50 7.7 s against 9.4, p90 23 s
against 34, and `high` turns cheaper ($0.100 against $0.149), so they have no cap.

## Slots, not model ids

Conversations and jobs store a **slot** (`fast` / `balanced` / `advanced`,
migration `0108_model_slots`), not a model id. The picker and the agent editor
show only the slot's name and a neutral description ("Quick everyday
answers"), so the UI stays the same whichever provider serves the slot.
`message_costs.model` and `side_costs.model` keep the **actual** model that
ran, so the cost views and the per-provider review stay exact.

Outage fallback goes **by slot** on the same provider: Fast -> Balanced,
Balanced -> Fast, Advanced -> Fast (Gemini: Helium -> Neon). The note on the
reply names the slot ("Advanced wasn't responding, so Fast answered
instead."), never a model id.

## The switch

- Stored in kv_store (`_system` user, namespace `model_provider`, key
  `active`); absent = `gemini`. Read **uncached** on every resolution: one
  primary-key read, so both gunicorn workers follow a flip on their next
  model call.
- The admin page's **Model provider** section (`GET`/`PUT
  /api/admin/model-provider`, `require_admin`) shows both providers. One
  without credentials is disabled ("credentials missing"), and the API
  refuses to switch to it with a 400.
- A flip logs `Model provider switched` (from, to, admin user id). A stored
  provider whose credentials were removed yields to an available one (one
  warning per worker).
- A turn resolves its model once when it starts (`build_turn_context`), so a
  flip mid-turn never mixes providers in one answer.

## Credentials

`GEMINI_API_KEY` for Gemini; `FOUNDRY_ENDPOINT` (an `https://` resource URL)
and `FOUNDRY_API_KEY` for OpenAI. Startup needs at least one complete set.
An empty key is never passed to an SDK, which could otherwise fall back to
ambient credentials. The OpenAI clients call `<endpoint>/openai/v1/`, and the
deployment name equals the model id. Real values go only in the local and
production `.env`, never in the repo.

## OpenAI specifics

- **Chat**: a `ChatOpenAI` subclass on the Responses API
  ([src/agent/openai_chat.py](../../src/agent/openai_chat.py)). It is stateless
  (`store=false`), maps `thinking_level` to `reasoning.effort` and uses
  `reasoning.summary="auto"`, so the thinking view works on both providers.
  It asks for `reasoning.encrypted_content`: with `store=false`, langchain
  replays a tool round's reasoning only encrypted, so without it every round
  re-planned from its calls alone (Dec 9 2026; checked live: Luna returns the
  encrypted block and takes it back). It sends no temperature. The effort per
  role is `Config.OPENAI_REASONING_EFFORT`
  (writer high; light medium, since the freshness gate at low wanted lookups
  for weather and injury questions); a model built without a role takes its
  slot's.
- **Prompt rules**: chat turns on OpenAI get `OPENAI_TOOL_RULES` appended to the
  system prompt, against habits the evals found in gpt-6.1-terra: promising
  without the tool call, asking "shall I?" after a clear request (the shared
  prompt's "Move [event] to [time]?" is for a change the agent infers), skipping
  a requested item that resembles an existing one, clarifying questions in place
  of an answer, and one product pick where the skill asks for 2-4. Side calls
  and any model built `with_tools=False` (the research writer, the tools-off
  final reply) go without them (Dec 9 2026: they had told tool-less calls to
  call manage_memory). Tune them with `--provider openai --only <cases>`.
- **Attachments**: images and PDFs go inline. Video and audio are not sent;
  the turn gets "[Video '...' could not be attached: this assistant cannot
  watch videos. Tell the user.]", so the agent says so. The Gemini Files
  upload is skipped while OpenAI is active
  ([file-handling.md](file-handling.md)).
- **Images**: run on Gemini's Nano Banana 3 on both providers (no OpenAI image model was deployable in the Foundry
  resource's region). So `GEMINI_API_KEY` stays set while OpenAI is active
  ([image-generation.md](image-generation.md)).
- **Grounding check**: Gemini Lite checks OpenAI's answers too, so the answer, its
  sources and the turn's known facts go to Google; Luna was too slow
  ([grounding.md](grounding.md#openai-answers-went-unchecked-dec-9-16-2026)).
- **Embeddings**: vectors from different models aren't comparable. The
  embeddings table keeps one row per model (`0109_embeddings_per_model`).
  Every provider with credentials gets its vector written, and search reads
  the active provider's model ([memory-and-context.md](memory-and-context.md#embeddings-aug-2026)).
  Fill a provider's vectors for older rows with
  `scripts/backfill_embeddings.py --model text-embedding-3-small` before
  switching to it.
- **Identity**: the base prompt names the assistant Moneypenny and says not to
  name the model or company behind it (Dec 9 2026: the OpenAI model answered
  "Jsem ChatGPT od OpenAI", which also broke the blind trial).
- **Freshness gate**: Gemini's light model decides for both providers
  ([why](freshness.md#gemini-decides-for-both-providers-dec-17-2026)).
- **Semantic recall**: text-embedding-3-small scores lower than Gemini's model
  (3% of prod memory pairs reach 0.5, against 81%), so each model has its own
  cut-off (`MIN_SIMILARITY_BY_EMBEDDING_MODEL`: 0.5 Gemini, 0.3 OpenAI - on query-style
  probes it kept every right memory and let 24% of unrelated ones through, 0.2 let 58%; [memory-and-context.md](memory-and-context.md)).
- **Content filter**: Azure refuses a filtered prompt with a 400
  `content_filter`; the user gets a `CONTENT_FILTERED` error (not retryable)
  saying the safety filter blocked it, not "please try again". The blocked
  user message is recorded (kv `filtered_messages`, "Content-filtered message
  recorded") and later turns send a placeholder in its place, so the chat is
  not blocked for good (`src/agent/filtered_messages.py`; scheduled agent runs hide them too). A reply the
  provider ends early (`normalized_finish_reason` `length`, `content_filter` or
  `refusal`, on both providers) gets "_(The AI provider cut this reply off: ...)_"
  and logs `Reply cut short by the provider`; a Responses `refusal` block counts
  as reply text.
- **Cost**: prices from the Azure Retail Prices API (Global Standard, dated in
  `MODEL_PRICING`). GPT-6.3 Astra (Advanced since Dec 16 2026) costs the same as
  GPT-6.2 Astra; its rates come from Microsoft's
  [launch post](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-6-3-astra-is-broadly-available-in-microsoft-foundry/4582566),
  which came out before the price API listed it. Cache writes bill at 1.25x input. Flex exists for
  Sol/Astra/Luna but not Terra, so standard-role side calls run at full
  price on OpenAI.

## Other backends

The roles, slots, switch, per-model embeddings and cost-by-model don't care
what serves a provider. The `openai` provider itself assumes OpenAI's models
on Foundry: the `<endpoint>/openai/v1/` URL (`https://` only), the Responses
API with reasoning summaries, an embedding model that takes `dimensions`, and fixed model ids and prices. Another
OpenAI-compatible backend (say Sonnet behind LiteLLM) would likely chat once
the URL rule is relaxed, but the thinking view and embeddings each need
a check or another model in that role. Making the provider generic is in
TODO.md.

## Measuring (A8)

- The turn line `Chat turn completed and saved` carries `model` (the model
  that answered: the fallback or deep-research writer when one did) and
  `provider`. `Side call without usage` carries `provider`. Side-call rows
  carry their model, so their provider comes from the role table.
- The per-provider check is in
  [regular-review.md](../regular-review.md#3-cost-and-speed) ("Model providers"); its re-measures
  are in TODO.md.
- Evals run one provider end to end with `evals/run.py --provider openai`
  ([docs/testing/evals.md](../testing/evals.md)).

### Decision (Dec 20 2026)

Keep both. Gemini is the active provider and the family's daily one: Jiri
finds its models much better. OpenAI keeps its credentials because Jiri uses
GPT-6.3 Astra (Advanced) for some work, through the admin switch. While the
switch is on OpenAI, everyone's turns run there, so flip it back after such
a session. Leave Dec 9-17 out of OpenAI's latency and cost: its freshness gate
timed out (5 s) on up to half the turns until the gate moved to Gemini on
Dec 17. The family was told in the Dec 20 announcement.

### Trial, 5 days in (Dec 13 2026)

Chat turns (no job runs) on OpenAI since the Dec 8 flip against Gemini's
20 days before it, by the model that ran (`message_costs.model`):

| | Gemini | OpenAI |
|---|---|---|
| Turns | 1,088 (54/day) | 217 (43/day) |
| Cost per turn, all models | $0.0824 | $0.0751 |
| Fast slot (Hydrogen vs Terra) | $0.0638 | $0.0446 |
| Same, turns without tools | $0.0406 | $0.0215 |
| Turn time p50 / p90 | 11.3 / 49.7 s | 9.1 / 28.6 s |
| First token p50 / p90 | 14.2 / 64.7 s | 11.9 / 37.6 s |
| Cached input | 54% | 55% |
| Fallbacks / stops | 8 / 1.0% | 0 / 1.4% |
| Tool errors | 1.6% | 2.8% |
| Tool rounds per turn | 1.04 | 1.28 |

Side calls cost the same or less on OpenAI (compaction $0.006 a call against
$0.021). Advanced cost $0.31 a turn on GPT-6.2 Astra (13 turns, one user)
against Carbon's $0.21. No video attachment reached OpenAI.

- **Not blind**: Jiri switched 22 times from Dec 9 to compare answers side by
  side, and Gemini stayed on overnight Dec 12-13. Cost and speed per model are
  still exact; the family has not had a steady OpenAI week.
- **Quality, Jiri's verdict**: the Gemini models feel much smarter and more
  accurate; he would not trust Terra to run his sports programs. Cheaper and
  faster does not outweigh that, and the numbers above have no quality column.
- **Gaps in the check**: the `Grounding check` line has no provider (a day
  that mixes providers cannot be split), and regenerations read 0 on every day
  since Nov 24 - `Conversation truncated` with `inclusive` false does not catch
  them.
