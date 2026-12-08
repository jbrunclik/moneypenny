# Switchable Model Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every model call resolves through one admin switch, so Moneypenny runs entirely on Gemini or entirely on OpenAI (Microsoft Foundry), ready for a blind production trial.

**Architecture:** Code asks for a *role* (`fast`, `light`, `embedding`, ...) and a resolver maps it to a model id through `Config.MODEL_ROLES[active_provider][role]`; the active provider lives in kv_store and is read uncached. Conversations and jobs store a *slot* (`fast`/`balanced`/`advanced`), never a model id. Provider differences live in adapters (`openai_chat.py`, embedding and image backends); Gemini behaviour stays as today.

**Tech Stack:** Python 3.14, Flask, LangGraph/LangChain (`langchain-google-genai`, new `langchain-openai`), SQLite + yoyo, TypeScript + Vite + Zustand.

**Spec:** `docs/superpowers/specs/2026-12-08-model-providers-design.md`

## Global Constraints

- Work on a fresh branch from `origin/main` (not the `worktree-foundry-evals` spike branch; the spike commit `0067dd86` is reference only).
- Providers: `gemini`, `openai`. Absent switch value = `gemini`. No fallback across providers.
- Role table (spec, verbatim): fast hydrogen/terra · balanced neon/sol · advanced carbon/astra · light gemini-3.5-flash-lite/gpt-6-luna · standard hydrogen/terra · writer carbon/sol · embedding gemini-embedding-001/text-embedding-3-small · image gemini-3-pro-image/gpt-image-2.
- Slot fallback: `fast -> balanced`, `balanced -> fast`, `advanced -> fast` (Gemini Hydrogen -> Neon replaces Hydrogen -> Carbon).
- OpenAI reasoning effort: fast/balanced/advanced `medium` (freshness gate light/deep turns `low`/`high`), light `low`, standard `medium`, writer `high`.
- OpenAI chat uses the **Responses API** with `reasoning.summary="auto"`, `store=False`, no temperature.
- UI: picker and job editor show slot short name + neutral description, no model names; cost views unchanged (the per-message "Model:" row shows the real model).
- `FOUNDRY_ENDPOINT` must be a non-empty `https://` URL and `FOUNDRY_API_KEY` non-empty for `openai` to be available; never pass an empty key to an SDK. Startup needs at least one provider.
- Never write the Foundry resource name/endpoint, hostnames or keys into tracked files (public repo, S9).
- Gemini prompts and behaviour unchanged; OpenAI-only prompt rules are appended only for OpenAI.
- No announcement in this branch (blind trial, owner's decision); a dated re-measure goes in TODO.md.
- Repo gates per task: TDD; `make lint` + targeted tests per task; full `make lint` + `make test-all` (own `E2E_PORT`) before each commit to main; check the highest migration number on main right before committing a migration.

## Review Focus

1. **Mid-conversation flip:** a history produced by Gemini (list content with thinking blocks, thought signatures in `additional_kwargs`, Gemini tool-call ids) sent to OpenAI, and an OpenAI history (reasoning items) sent to Gemini, must not 400 - the next turn just works. Test in Task 4.
2. **Stale PWA / old clients sending model ids** (`gemini-4-hydrogen`) for a conversation or job: mapped to the slot, never a 400. Test in Task 3.
3. **Switch to `openai` with Foundry credentials missing:** refused with a clear message; with OpenAI active and Foundry down, the turn uses the in-provider fallback and then errors - no Gemini call happens. Tests in Tasks 2 and 4.
4. **Background work across a flip:** a scheduled job or standing chat stored as `fast` that runs after the flip uses the new provider. Test in Task 3.
5. **Search over memories that lack a vector for the active embedding model** (saved before the backfill, or while one key was missing): search returns the rows that have one and never raises. Test in Task 7.

---

### Task 0: Responses API spike (throwaway, decides the adapter)

**Files:** scratch script only (`$SCRATCHPAD/responses_spike.py`), plus a short "Verified Dec 2026" note appended to the spec.

- [ ] **Step 1:** Install `langchain-openai` into the branch venv (not yet in requirements) and write a script that, against the deployed `gpt-6.1-terra` (credentials from `~/.config/moneypenny/foundry.txt`, exported as env vars, never printed), checks:
  - `ChatOpenAI(use_responses_api=True, reasoning={"effort": "medium", "summary": "auto"}, store=False)` streams reasoning summaries (`.stream()` chunks carry summary text in content blocks);
  - `bind_tools` with two real tools from `get_available_tools()` and a 2-round tool loop works with `store=False` (no `previous_response_id`);
  - a history built by the current Gemini path (take one from a local eval run's `result_messages`) is accepted, after stripping Gemini thinking blocks and `additional_kwargs` signatures.
- [ ] **Step 2:** If all pass: adapter = `ChatOpenAI` subclass (Task 4). If summaries or stateless tool loops fail: adapter = thin `BaseChatModel` over the `openai` SDK `responses.create(stream=True)`. Record which, with the evidence, in the spec under "Verified". Commit the spec note only (`docs(specs): ...`).

### Task 1: Dependency, credentials, prices

**Files:**
- Modify: `requirements.in` (add `langchain-openai` with a range matching the spike version), then `make lock`
- Modify: `src/config.py` (Foundry vars, OpenAI `MODEL_PRICING` entries, `Config.validate`)
- Modify: `.env.example`, `docs/setup.md` (or the env table it points to)
- Test: `tests/unit/test_config.py`

**Interfaces:**
- Produces: `Config.FOUNDRY_ENDPOINT: str`, `Config.FOUNDRY_API_KEY: str`, `Config.provider_credentials_ok(provider: str) -> bool` (classmethod: gemini = non-empty `GEMINI_API_KEY`; openai = endpoint starts with `https://` and key non-empty). `Config.validate()` raises unless at least one provider is OK.

- [ ] **Step 1: Write failing tests** `test_openai_credentials_need_https_endpoint_and_key` (`http://x` -> False, `""` key -> False, both good -> True), `test_validate_accepts_openai_only` (no Gemini key, good Foundry -> no raise), `test_validate_needs_some_provider` (neither -> raises `ValueError` naming both env vars), `test_openai_models_are_priced` (every openai model in Task 2's role table has a `MODEL_PRICING` entry with `input`, `cached_input`, `output`).
- [ ] **Step 2:** Run `pytest tests/unit/test_config.py -k "credentials or validate or priced" -v` -> FAIL.
- [ ] **Step 3:** Implement. Prices: take Global Standard rates from Microsoft's Azure OpenAI pricing page (gpt-6.1-terra, gpt-6.2-sol, gpt-6.2-astra, gpt-6-luna, text-embedding-3-small, gpt-image-2), with a comment naming the page and date; if a model is not on that page, stop and ask. Note in the comment whether a Flex tier exists for these models (used in Task 5).
- [ ] **Step 4:** Tests pass; `make lint` green (log to file, branch on `$?`).
- [ ] **Step 5: Commit** `chore(deps): add langchain-openai and Foundry credentials`.

### Task 2: Role registry, slots and the provider switch

**Files:**
- Create: `src/utils/model_roles.py` (pure: types and lookups)
- Create: `src/services/model_provider.py` (the switch, kv_store-backed)
- Modify: `src/config.py` (replace `MODELS`, `DEFAULT_MODEL`, `ADMIN_ONLY_MODELS` with the tables below; per-model options keep `thinking_level`)
- Test: `tests/unit/test_model_roles.py`, `tests/unit/test_model_provider.py`

**Interfaces:**
- Produces (utils): `Provider = Literal["gemini", "openai"]`, `Role = Literal["fast","balanced","advanced","light","standard","writer","embedding","image"]`, `Slot = Literal["fast","balanced","advanced"]`, `SLOTS: tuple[Slot, ...]`; `provider_of(model_id: str) -> Provider` (KeyError for unknown); `slot_for(value: str | None) -> Slot` (slot -> itself; legacy id via `Config.LEGACY_MODEL_SLOTS` -> slot; None/unknown -> `Config.DEFAULT_SLOT`); `fallback_slot(slot: Slot) -> Slot`.
- Produces (config): `MODEL_ROLES: dict[Provider, dict[Role, str]]`, `SLOT_INFO: dict[Slot, dict[str, str]]` (`short_name`, `description` - neutral copy, e.g. "Quick everyday answers" / "More careful answers" / "The most thorough answers"), `SLOT_FALLBACK`, `ADMIN_ONLY_SLOTS = frozenset({"balanced", "advanced"})`, `DEFAULT_SLOT = "fast"`, `MODEL_OPTIONS: dict[str, dict[str, str]]` (Gemini thinking levels as today), `OPENAI_REASONING_EFFORT: dict[Role, str]`, `LEGACY_MODEL_SLOTS` (hydrogen/3.8-flash/3-flash-preview -> fast, neon -> balanced, carbon/3.1-pro-preview -> advanced). Existing env overrides (`GROUNDING_CHECK_MODEL`, `FRESHNESS_GATE_MODEL`, `DELEGATE_MODEL`, `DEEP_RESEARCH_*_MODEL`, `PROGRAM_REVIEW_MODEL`, `INSTRUCTIONS_REVIEW_MODEL`, `MEMORY_DEFRAG_MODEL`, `EMBEDDING_MODEL`) are removed; their roles come from `MODEL_ROLES` (update `.env.example`; ask the owner to drop them from the prod `.env` at rollout).
- Produces (services): `active_provider() -> Provider` (kv read every call, namespace `model_provider`, key `active`, system user = the existing `SYSTEM_KV_USER_ID`); `available_providers() -> list[Provider]` (via `Config.provider_credentials_ok`); `set_active_provider(provider: Provider, *, by_user_id: str) -> None` raising `ProviderUnavailableError` when credentials are missing, logging `Model provider switched` with `from`, `to`, `user_id`; `resolve(role: Role, provider: Provider | None = None) -> str`; `resolve_slot(slot_or_id: str | None) -> str` (= `resolve(slot_for(...))`). If the stored provider is no longer available (key removed), `active_provider()` returns the other available one and logs a warning once per process.

- [ ] **Step 1: Failing tests** - `slot_for("gemini-4-hydrogen") == "fast"`, `slot_for("balanced") == "balanced"`, `slot_for(None) == "fast"`, `slot_for("nope") == "fast"`; `fallback_slot("fast") == "balanced"`; `provider_of("gpt-6.1-terra") == "openai"`; `resolve("light") == "gemini-3.5-flash-lite"` with no switch set; after `set_active_provider("openai", by_user_id=admin)` (Foundry creds patched OK) `resolve("fast") == "gpt-6.1-terra"`; `set_active_provider("openai", ...)` with empty key raises `ProviderUnavailableError` and leaves `active_provider() == "gemini"` (Review Focus 3); stored `openai` with creds removed -> `active_provider() == "gemini"`.
- [ ] **Step 2:** Run -> FAIL. **Step 3:** Implement. **Step 4:** Pass. Fix every import of the removed names to compile (callers are migrated properly in Tasks 3-6; until then a call site may use `resolve(...)` directly).
- [ ] **Step 5: Commit** `feat(models): role registry and provider switch`.

### Task 3: Slots in stored data and the API

**Files:**
- Create: `migrations/0108_model_slots.py` (number = highest on main + 1)
- Modify: `src/utils/model_access.py` (slot-based), `src/auth/admin.py`, `src/api/schemas/conversations.py`, `src/api/schemas/jobs.py`, `src/agent/tools/standing_settings.py`, `src/api/routes/system.py` (models list), `src/api/routes/conversations.py`, `src/api/routes/planner.py`, `src/api/routes/programs.py`, `src/api/helpers/standing_responses.py`, `src/api/helpers/chat_turn.py`, `src/db/models/{conversation,planner,programs,standing_chats,device_checks,whats_new}.py`, `src/app.py:527`, `src/agent/agent.py` (`model_name` -> `slot`)
- Test: `tests/unit/test_model_access.py`, `tests/integration/test_model_slots.py`, existing schema/route tests

**Interfaces:**
- Consumes: Task 2 `slot_for`, `resolve_slot`, `Config.SLOT_INFO`, `ADMIN_ONLY_SLOTS`, `DEFAULT_SLOT`.
- Produces: `conversations.model`, `scheduled_items.model` hold slots; validators accept a slot or a legacy id and store `slot_for(v)` (Review Focus 2); `GET /api/models` returns `[{id: slot, short_name, description}]` plus `default: "fast"` (schema field `name` replaced by `description`; `make openapi && make types`); `ChatAgent(..., slot: Slot)` resolves the model id when the graph is built, per turn; `messages.model_fallback` stores the slot that answered.

- [ ] **Step 1: Failing tests** - migration maps `gemini-4-hydrogen`/`gemini-3.8-flash` -> `fast`, `gemini-4-neon` -> `balanced`, `gemini-4-carbon` -> `advanced`, anything else -> `fast` in both tables; `POST /api/conversations {"model": "gemini-4-hydrogen"}` -> 201 with `model == "fast"`; a non-admin asking for `advanced` gets `fast` (as today for ids); `/api/models` items have no key containing a model id (`assert "gemini" not in json.dumps(resp)`); a job stored as `fast` run while `openai` is active builds its graph with `gpt-6.1-terra` (Review Focus 4; patch the graph factory and assert the model id).
- [ ] **Step 2:** Run -> FAIL. **Step 3:** Implement (migration with a working rollback mapping slots back to today's ids). **Step 4:** Pass; `make lint`.
- [ ] **Step 5: Commit** `feat(models): store slots, not model ids`.

### Task 4: Provider-neutral chat models and the OpenAI adapter

**Files:**
- Create: `src/agent/openai_chat.py`
- Modify: `src/agent/chat_model.py` (dispatch, slot fallback), `src/agent/chat_node.py`, `src/agent/graph.py`, `src/agent/deep_research/{writer,pipeline,subagent}.py`, `src/agent/tools/delegate.py` (types `ChatGoogleGenerativeAI` -> `BaseChatModel`; roles via `resolve`), `src/agent/retry.py` (OpenAI/httpx transient errors count as unresponsive: 429, 5xx, timeouts)
- Test: `tests/unit/test_openai_chat.py`, `tests/unit/test_model_fallback.py`

**Interfaces:**
- Consumes: Task 2 `provider_of`, `resolve`, `fallback_slot`, `Config.OPENAI_REASONING_EFFORT`; Task 0's adapter choice.
- Produces: `create_chat_model(model_id: str, with_tools: bool = True, include_thoughts: bool = False, tools: list[Any] | None = None, temperature: float | None = None, thinking_level: str | None = None, role: Role = "fast") -> BaseChatModel` (Gemini branch unchanged; OpenAI branch ignores temperature and maps `thinking_level` low/medium/high -> effort, else `OPENAI_REASONING_EFFORT[role]`); `fallback_model_factory(slot: Slot, with_tools, include_thoughts, tools) -> FallbackModel` (same provider via `resolve(fallback_slot(slot))`); in `openai_chat.py`: `openai_chat_model(model_id: str, *, effort: str, include_thoughts: bool, timeout: float, max_retries: int) -> BaseChatModel` and `to_openai_messages(messages: list[BaseMessage]) -> list[BaseMessage]`, which (a) turns `image`-typed non-image blocks into `file` blocks (from the spike), (b) turns `media` blocks into the "could not be attached" text block the Gemini path uses (copy: "[Video '{name}' could not be attached: this assistant cannot watch videos. Tell the user.]", audio alike), (c) drops Gemini thinking blocks and signature kwargs, (d) appends `OPENAI_TOOL_RULES` (the two rules from the spike, verbatim from `chat_model.py` on the spike branch) to the leading system message. Reasoning summaries reach the existing thinking stream in the same shape the Gemini path emits.

- [ ] **Step 1: Failing tests** - PDF block -> `{"type": "file", ...}`; media block -> text containing "cannot watch videos"; Gemini AI message with thinking block + signature -> no thinking block, no signature (Review Focus 1); system message ends with the tool rules on OpenAI and is unchanged on Gemini; `fallback_model_factory("fast", ...)` on openai yields `gpt-6.2-sol`, on gemini `gemini-4-neon`; with OpenAI active and both OpenAI models raising `APITimeoutError`, the turn raises and no `ChatGoogleGenerativeAI` is constructed (Review Focus 3); a recorded OpenAI reasoning-summary stream produces thinking events.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Pass, plus a live check: `PYTHONPATH=. .venv/bin/python evals/run.py --model fast --only 'no_tool_simple,memory_write' ` with the switch set to openai in the eval DB (Task 11 adds the flag; until then set kv directly) -> both PASS. `make lint`.
- [ ] **Step 5: Commit** `feat(agent): OpenAI chat models behind the provider switch`.

### Task 5: Side calls through roles

**Files:**
- Create: `src/agent/side_models.py`
- Modify: `src/agent/gemini_clients.py` (unchanged API, used by side_models only), `src/agent/{title,freshness,grounding_check,memory_summaries,program_review,instructions_review,compaction,memory_review,flex}.py`, `src/api/routes/agent_assist.py`, `src/api/helpers/memory_review_trigger.py`, `scripts/defragment_memories.py`, `src/services/side_costs.py` (OpenAI usage + flex tier detection)
- Test: `tests/unit/test_side_models.py`, existing tests of each side call

**Interfaces:**
- Produces: `side_chat_model(role: Role, *, temperature: float | None = None, timeout: float | None = None, max_retries: int | None = None, thinking_level: str | None = None) -> tuple[str, BaseChatModel]` (model id + cached model for the active provider); `run_side_text(role: Role, prompt: str, *, feature: str, user_id: str | None = None, flex: bool = False) -> str | None` for the call sites that use the raw genai SDK today (compaction, memory review, defrag): Gemini keeps `generate_on_flex`/`generate_content`; OpenAI uses the side chat model (and the flex service tier if Task 1 found one). Every side call records cost with the **resolved** model id.
- Role per call site: title, freshness gate, grounding check, memory summaries -> `light`; compaction, memory review, program review, instructions review, AI assist -> `standard`; defrag, deep-research writer -> `writer`; delegate, deep-research subagents -> `fast`.
- `with_structured_output(..., include_raw=True)` works on both providers (OpenAI: `method="json_schema"`).

- [ ] **Step 1: Failing tests** - with openai active each call site requests its role's OpenAI model (parametrized over the call sites, patching `side_chat_model`/`run_side_text`), and `record_side_cost` receives that id; `_tokens` reads an OpenAI LangChain usage dict with `input_token_details.cache_read`; grep test: no `Config.*_MODEL` or `"gemini-` literal outside `config.py`, `gemini_clients.py`, `side_models.py`, `chat_model.py`, embedding/image backends.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** Pass; `make lint`.
- [ ] **Step 5: Commit** `feat(agent): side calls resolve their model by role`.

### Task 6: Files and attachments per provider

**Files:**
- Modify: `src/api/helpers/chat_turn.py:344` (skip `attach_gemini_file_uris` unless gemini active), `src/agent/tools/file_retrieval.py:106` (no Gemini upload on openai: return the "cannot watch videos" text), `src/agent/grounding_check.py:130` (PDF block shape both ways)
- Test: `tests/unit/test_gemini_files.py`, `tests/unit/test_file_retrieval.py`

- [ ] **Step 1: Failing tests** - openai active: a video upload makes no Files API call (patch `shared_genai_client`, assert not called) and the model sees the refusal text; gemini active: unchanged.
- [ ] **Steps 2-4:** FAIL -> implement -> PASS.
- [ ] **Step 5: Commit** `feat(files): attachments follow the active provider`.

### Task 7: Embeddings per model

**Files:**
- Create: `migrations/0109_embeddings_per_model.py` (unique key `(kind, ref_id, model)`; recreate table, copy rows)
- Create: `scripts/backfill_embeddings.py` (`--model <id>`, idempotent, prints count and cost)
- Modify: `src/utils/embeddings.py` (`embed_text(text: str, model: str) -> list[float] | None`, OpenAI via the `openai` SDK against Foundry), `src/db/models/embeddings.py` (`model` parameter on write and search; search filters `model = ?`), `src/db/models/side_costs.py:68`, callers in services/agent pass `resolve("embedding")` for search and `embedding_models_to_write()` for writes
- Produces: `embedding_models_to_write() -> list[str]` in `src/services/model_provider.py` (the embedding model of every available provider)
- Test: `tests/unit/test_embeddings.py`, `tests/integration/test_embeddings_per_model.py`

- [ ] **Step 1: Failing tests** - saving a memory with both providers available writes two rows (one per model); search with openai active only reads `text-embedding-3-small` rows; a user with Gemini vectors only + openai active -> search returns `[]` without raising (Review Focus 5); backfill creates exactly the missing rows and is a no-op on rerun.
- [ ] **Steps 2-4:** FAIL -> implement -> PASS.
- [ ] **Step 5: Commit** `feat(memory): embeddings stored per model`.

### Task 8: Image generation on both providers

**Files:**
- Create: `src/agent/tools/image_backends.py` (`generate_with_gemini(...)` = today's body; `generate_with_openai(prompt: str, *, size: str, references: list[bytes]) -> ImageResult`)
- Modify: `src/agent/tools/image_generation.py` (tool schema per provider: OpenAI omits `use_search`, maps `image_size`/aspect ratio to the nearest gpt-image-2 size; edits use the images edit endpoint), `src/agent/tools/__init__.py` (tool built at graph creation for the active provider), `src/api/routes/agent_assist.py` and tool texts ("Create or edit images", no Gemini/Google), `src/services/costs.py:103` (price the model that ran)
- Test: `tests/unit/test_image_generation.py`

- [ ] **Step 1: Failing tests** - openai active: tool args schema has no `use_search`; a 16:9 request calls OpenAI with the nearest landscape size; an edit with a history image calls the edit endpoint; cost recorded under `gpt-image-2`; no "Gemini" in any tool description (grep test).
- [ ] **Steps 2-4:** FAIL -> implement -> PASS.
- [ ] **Step 5: Commit** `feat(images): image generation on the active provider`.

### Task 9: Admin switch (API + UI) and slot-only picker

**Files:**
- Modify: `src/api/routes/admin.py` + `src/api/schemas/admin.py` (`GET /api/admin/model-provider` -> `{active, available}`; `PUT` `{provider}` -> 200 / 400 `ProviderUnavailableError` message; `require_admin`), `make openapi && make types`
- Modify: `web/src/api/admin.ts`, `web/src/components/AdminPage.ts` (a "Model provider" section: two options, unavailable ones disabled with "credentials missing"; reuse existing raised surface + `btn btn-*-sm` patterns), `web/src/components/ModelSelector.ts:205` (description instead of name), `web/src/components/JobEditor.ts:317` (short name only), `web/src/components/messages/model-fallback-note.ts` (slot short name)
- Test: `tests/integration/test_admin_routes.py`, `web/tests/unit/components/AdminPage.test.ts`, `ModelSelector` / `JobEditor` component tests, one E2E: admin switches provider and the picker still shows Fast/Balanced/Advanced

- [ ] **Step 1: Failing tests** - non-admin PUT -> 403; PUT `openai` without creds -> 400 with the message; GET lists availability; UI renders both options and disables the unavailable one; picker option text contains no model id.
- [ ] **Steps 2-4:** FAIL -> implement -> PASS; `make build`, E2E on own port; screenshots desktop + mobile (768 px breakpoint) of the admin section and picker, checked for vertical rhythm.
- [ ] **Step 5: Commit** `feat(admin): switch the model provider`.

### Task 10: Measurement and docs (A8)

**Files:**
- Modify: the structured turn log line (`src/agent/turn_usage.py` or wherever "Turn complete"-style logging lives) and `record_side_cost` log line: add `provider`
- Modify: `docs/regular-review.md` (per-provider check: cost/turn, p50/p90 latency, cached-input share, retries + fallbacks, stops, regenerations, tool errors, grounding flags - with the SQL/journal queries), `docs/features/agents.md`, `docs/features/admin.md`, `docs/features/cost-tracking.md`, `docs/features/memory-and-context.md` (embeddings per model), `docs/features/image-generation.md`, `docs/README.md`, `TODO.md` (re-measure ~5 days and ~2 weeks after the flip, dated once the flip date is known; remove the spike-era items it supersedes)
- Test: a log-capture test asserting `provider` on the turn line

- [ ] **Steps 1-4:** failing log test -> implement -> pass; docs written.
- [ ] **Step 5: Commit** `feat(costs): log the provider per turn and side call` (docs in the same commit).

### Task 11: Evals on a provider

**Files:**
- Modify: `evals/run.py` (`--provider gemini|openai` sets the switch in the eval DB before cases run; `--model` now takes a slot or a model id and swaps only the chat model, as today; `check_model` unchanged), `evals/ab.py` if it passes models, `docs/testing/evals.md`
- Test: `tests/unit/test_eval_harness.py`

- [ ] **Steps 1-4:** failing test (`--provider openai` -> `resolve("light")` inside a case returns `gpt-6-luna`; judge model unchanged) -> implement -> pass.
- [ ] **Step 5: Commit** `feat(evals): run the suite on a provider`.

### Task 12: Whole-branch verification

- [ ] `make lint` and `E2E_PORT=8024 make test-all` green (logs, exit codes checked directly).
- [ ] `make eval-smoke` on Gemini: 26/26 expected, report cost (~$1) - the baseline must not move.
- [ ] `evals/run.py --smoke --provider openai`: report pass rate and cost (~$0.30).
- [ ] Ask the owner before the full suite on OpenAI (est. ~$1-2 + judge).
- [ ] Whole-branch review (fresh reviewer), then land on main with Gemini active.

## Rollout (after landing; each step needs the owner's OK)

1. Deploy with Gemini active; health-check.
2. Deploy `text-embedding-3-small` and `gpt-image-2` on Foundry (portal); smoke-call both.
3. Add `FOUNDRY_ENDPOINT` / `FOUNDRY_API_KEY` to the prod `.env` (owner edits or approves), drop the removed `*_MODEL` overrides, `systemctl --user restart moneypenny`, verify via `/proc/<pid>/environ`.
4. `scripts/backfill_embeddings.py --model text-embedding-3-small` on the host; report count and cost.
5. Owner flips the switch on the admin page; date the TODO re-measures.
6. After ~5 days: owner asks the family; run the regular-review provider check; decide; announcement either way.
