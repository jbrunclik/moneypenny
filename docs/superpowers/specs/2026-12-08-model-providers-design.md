# Switchable model providers (Gemini / OpenAI on Microsoft Foundry)

Date: 2026-12-08. Status: approved.

## Intent

Moneypenny runs only on Gemini today (~$179 in the 30 days to Dec 8 2026,
80% of it the default chat model). Smoke evals on Dec 8 put OpenAI's
gpt-6.1-terra close to Gemini 4 Hydrogen on quality (25/26 after two OpenAI
prompt rules) at about a fifth of the agent cost per case, mainly through
much higher prompt caching and shorter output. The owner wants to:

1. Build the app so it runs **exclusively** on either Gemini or OpenAI,
   switchable at any time - Gemini access may be cut later, so nothing may
   silently depend on it when OpenAI is active.
2. Run a **blind trial**: switch the whole family to OpenAI in production for
   a few days, ask them afterwards whether Moneypenny felt different, and
   re-measure cost and quality against the Gemini baseline.

## Goals

- One provider switch for everyone, flipped by the admin on the admin page,
  effective from the next model call, no deploy or restart.
- Every model the app calls (chat, side calls, embeddings, image generation)
  resolves through the active provider.
- The model picker and job editor show only the slots Fast / Balanced /
  Advanced, not model names (cost views stay as they are).
- Gemini behaviour and quality unchanged while Gemini is active (it is the
  baseline).
- Cost, latency and quality are comparable per provider from the logged data.

## Non-goals

- Per-user or per-conversation provider choice.
- A 👍/👎 vote on replies (already in TODO.md; a separate feature).
- Video understanding on OpenAI (frames + transcript) - later, only if the
  family turns out to send videos.
- Moving the eval judge off Gemini (tooling, not the app; may follow).
- A gateway service (LiteLLM etc.) or Gemini's OpenAI-compatible endpoint.

## Anti-goals (failure even if it "works")

- The switch itself changes the experience in ways unrelated to the model
  (a missing thinking view, broken attachments). "Blind" means no
  announcement and slot names in the picker - not concealment: cost views,
  including the per-message "Model:" row, stay visible to everyone as today,
  and the assistant answers honestly if asked what it runs on (owner's
  decision, Dec 8).
- A flip breaks or garbles an existing conversation.
- Gemini quality regresses through the refactor.
- A cross-provider dependency survives (OpenAI active, Gemini key removed,
  something fails).
- Secrets or infrastructure details (the Foundry resource name/endpoint) in
  tracked files - the repo is public.

## Constraints

- Prod runs 2 gunicorn workers: the switch must be shared state, not a
  per-process value.
- Imports point down the layers; SQL only in `src/db/models/`.
- New env vars: `src/config.py` with a default, `.env.example`, the feature
  doc. Prod `.env` edits need the owner's OK and a restart.
- A8: the switch ships with its measurement, a regular-review check and a
  dated re-measure in TODO.md.
- A7 (announcement) is deliberately deferred for the blind trial - the
  owner's decision. The announcement goes out when the trial ends.

## Approaches considered

1. **Role registry over LangChain (chosen).** Code asks for a role, config
   maps role -> model per provider, one active-provider setting picks the
   column; provider differences sit in two small adapters. Touches ~20 call
   sites, mechanical; keeps Gemini native and unchanged.
2. **Gemini through its OpenAI-compatible endpoint.** Least code, but Gemini
   loses thought summaries, thinking_level, the Files API and its current
   caching - the baseline degrades and the comparison is unfair. Rejected.
3. **Gateway service (LiteLLM) in front of both.** Another service on a
   memory-constrained host, another hop per turn, hides the provider quirks
   the app relies on, against the owner's bespoke-integration preference.
   Rejected.

## Design (decided)

### Roles and the registry

Roles replace model ids in code:

| Role | Used by | Gemini | OpenAI |
|---|---|---|---|
| `fast` | default chat, jobs, delegate, deep-research subagents | gemini-4-hydrogen | gpt-6.1-terra |
| `balanced` | chat (admin-only) | gemini-4-neon | gpt-6.2-sol |
| `advanced` | chat (admin-only) | gemini-4-carbon | gpt-6.2-astra |
| `light` | freshness gate, grounding check, titles, memory summaries | gemini-3.5-flash-lite | gpt-6-luna |
| `standard` | compaction, memory review, program/instructions review, AI assist | gemini-4-hydrogen | gpt-6.1-terra |
| `writer` | deep-research writer, memory defrag | gemini-4-carbon | gpt-6.2-sol |
| `embedding` | semantic recall | gemini-embedding-001 | text-embedding-3-small |
| `image` | generate_image | gemini-3-pro-image | gpt-image-2 |

Config holds this table (`MODEL_ROLES[provider][role]`), the per-model
pricing (existing `MODEL_PRICING`, plus the OpenAI entries), per-model
options (`thinking_level`). The outage fallback is defined **by slot**, the
same for both providers: `fast -> balanced`, `balanced -> fast`,
`advanced -> fast` (Gemini: Hydrogen -> Neon, replacing today's
Hydrogen -> Carbon, which predates Neon - Neon is closer and ~25% cheaper;
OpenAI: Terra -> Sol). There is **no fallback across providers**.

A resolver (`resolve(role) -> model id`, `active_provider()`) is the only
place that reads the switch. Existing env overrides (`GROUNDING_CHECK_MODEL`
etc.) keep working as per-provider overrides or are folded into the table -
builder's call, documented either way.

### The switch

- Stored in kv_store under a system user (the code has two: `_system` and
  `__system__` - use one, builder's call), a `model_provider` namespace,
  values `gemini` / `openai`; absent = `gemini`.
- Read uncached on every resolution: one primary-key SQLite read, consistent
  across both workers the moment it is written.
- Admin page: a "Model provider" control (admin-only API, `require_admin`).
  Switching to a provider whose credentials are missing is refused with a
  clear message.
- A switch is logged (`Model provider switched`, from/to, admin user id).

### Slots, not model ids, in stored data

- `conversations.model` and `scheduled_items.model` store the slot
  (`fast` / `balanced` / `advanced`); a migration maps today's ids
  (hydrogen -> fast, neon -> balanced, carbon -> advanced, anything else ->
  fast). Admin-only access moves from `ADMIN_ONLY_MODELS` (ids) to slots.
- `message_costs.model` / `side_costs.model` keep recording the **actual**
  model id that ran - that is what makes per-provider comparison possible.
- The models API and the picker return slot id + short name + a neutral
  description (e.g. "Quick everyday answers") instead of the model name. The
  job editor shows the slot name. The fallback note names the slot ("Fast
  answered"). Cost views are unchanged, including the per-message "Model:"
  row, which shows the model that actually ran.

### Provider adapters

`src/agent/chat_model.py` builds a chat model per provider behind one type
(LangChain `BaseChatModel`); call sites stop importing
`ChatGoogleGenerativeAI`.

Gemini adapter: today's code, unchanged in behaviour (thinking_level,
include_thoughts, Files API, Flex for jobs nobody waits on).

OpenAI adapter (Foundry, OpenAI v1 API via `langchain-openai`):
- **Responses API** with `reasoning.effort` (from thinking_level; the
  freshness gate's light/deep levels map to low/high) and
  `reasoning.summary = "auto"`; summaries feed the existing thinking stream,
  so the thinking view works on both providers. Requests are stateless
  (`store=false`); prior reasoning items are not replayed (to verify against
  the API - builder). **Verify first** (step 0 of the plan, before the rest
  is built): a small Responses-API spike through `langchain-openai` -
  streaming summaries, tool calls, a multi-round turn, a mid-conversation
  flip. If LangChain cannot do it, the fallback is a thin `BaseChatModel`
  over the OpenAI SDK's Responses API (designer's call) - not Chat
  Completions, which would lose the thinking view. The Dec 8 quality numbers
  came from Chat Completions, so the eval suite reruns on the final adapter
  before the trial (rollout step 3).
- Reasoning effort per role (designer's call, a tunable): `fast` /
  `balanced` / `advanced` medium (the gate's light/deep turns low/high, as
  on Gemini); `light` low; `standard` medium; `writer` high. Re-measured
  with the rest (A8).
- No temperature (reasoning models reject it).
- PDFs: the app's `image`-typed PDF blocks become `file` blocks (done in the
  Dec 8 spike).
- Video/audio attachments: not sent; the turn gets the same "could not be
  attached" text block the Gemini path uses on upload failure, so the agent
  tells the user it cannot watch videos. The Gemini Files upload is skipped
  while OpenAI is active.
- Cached tokens from the OpenAI usage fields into the existing
  `cached_input_tokens` accounting.
- Flex: use OpenAI's flex service tier if Foundry offers it for these
  models; otherwise full price (a few dollars a month) - builder checks.
- OpenAI-only prompt rules (from the spike): a promised save/remember/
  schedule is only true once its tool call ran; a proposal card's reply
  still states what it proposes. Appended for OpenAI only, so Gemini's
  prompt is untouched.

Embeddings: vectors from the two providers are not comparable. The
embeddings table stores one vector **per model** (unique key gains `model`);
search reads the active provider's embedding model. While both providers
are available, new memories/messages are embedded with both; a one-off
backfill embeds existing rows with the OpenAI model before the trial (est.
cents). If one provider's key is removed, only the other is written.

Image generation (decided by the designer; owner may override): the
`generate_image` tool's schema and description become provider-dependent.
On OpenAI, `use_search` (Google Search grounding) is not offered - the agent
can `research` first and put what it found in the prompt; sizes and aspect
ratios map to the nearest ones gpt-image-2 supports; edits with reference /
history images use OpenAI's image edit endpoint. Tool and assist texts stop
naming Google/Gemini ("Create or edit images", not "through Gemini"). Cost
recording as today.

### Foundry deployments and prices

Deployment name = model id (as deployed Dec 8: gpt-6.1-terra, gpt-6.2-sol,
gpt-6.2-astra, gpt-6-luna, Global Standard). Still to deploy before the
trial: the embedding and image models (rollout step 2, with the owner's
OK). `MODEL_PRICING` for OpenAI models must come from Microsoft's Azure
pricing page for Global Standard (and the Flex tier if offered), not
third-party listings - the trial's cost conclusion depends on it; record
the source and date next to the entries.

### Credentials and config

`FOUNDRY_ENDPOINT`, `FOUNDRY_API_KEY` (env, `.env.example` with empty
values, docs). Startup requires credentials for **at least one** provider
(today it hard-requires `GEMINI_API_KEY`). The endpoint is validated
(non-empty `https://` URL) and an empty key is refused rather than passed to
the SDK (which could fall back to ambient credentials). The real endpoint
and key go only into the local and prod `.env` - never the repo.

### Measurement (A8)

- `provider` in the structured turn log line and side-call log lines.
- Regular-review check (`docs/regular-review.md`): per provider - cost per
  turn, p50/p90 turn latency, cached-input share, retries and fallbacks,
  stops/cancellations, regenerations, tool errors, grounding flags.
- TODO.md: re-measure ~5 days after the flip and again ~2 weeks after.

### Evals

`evals/run.py --provider openai` runs the whole suite (all roles) on a
provider; `--model` keeps swapping only the chat model. The judge stays on
its configured model. The Dec 8 harness work (Foundry adapter spike) is
replaced by the real adapter.

### Rollout

1. Land with Gemini active: no user-visible change except the picker
   descriptions losing model names (blind-safe: they change before the
   trial starts, not with it).
2. Prod `.env` gets the Foundry credentials (owner's OK), restart, run the
   embeddings backfill.
3. Full eval suite on OpenAI (ask first; est. ~$1-2 agent + judge).
4. Admin flips to OpenAI. After a few days the owner asks the family; data
   per the regular-review check.
5. Decide: stay, switch back, or keep both. Announcement either way (A7).

## Left to the builder

- Exact module layout of the registry/resolver and adapters.
- Whether env overrides become per-provider overrides or are dropped.
- Neutral slot descriptions (short, plain; no model names).
- Verifying Responses API details: summary streaming through LangChain,
  stateless replay, tool-call shapes in history after a mid-conversation
  flip (both directions must be tested).
- Flex availability on Foundry.
- Test strategy per `.claude/rules/` (TDD; desktop + mobile check of the
  admin control and picker).

## Verified (Dec 8 2026, Task 0 spike against gpt-6.1-terra on Foundry)

`langchain-openai` 1.8.8 `ChatOpenAI(use_responses_api=True, reasoning={"effort":
"medium", "summary": "auto"}, store=False, output_version="responses/v1")` does
everything the adapter needs, so the adapter is a `ChatOpenAI` subclass (no raw
SDK model):

- streaming yields `reasoning` blocks with summary text and `text` blocks;
- a bound-tools loop with `store=False` works without `previous_response_id`,
  and replaying that history (reasoning items included) on the next turn works;
- a Gemini-shaped history (thinking blocks, signature kwargs, Gemini tool-call
  ids) is accepted both raw and with thinking blocks stripped;
- an OpenAI history (reasoning items in content) is accepted by Gemini 4
  Hydrogen raw and as text only.
