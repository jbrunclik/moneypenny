# Deep Research

The agent offers a deep research run next to its quick answer when a question
needs several options compared or several current facts checked. Accepted,
parallel subagents research the sub-questions while sharing a board, a Pro model
writes a report, and the [grounding check](grounding.md) numbers its claims to
the pages the run read. A report can lead to another round.

Design: [deep research spec](../superpowers/specs/2026-10-03-deep-research-design.md).
Where the code and the spec differ, the code wins; the differences are noted
on these pages.

This page covers what the user sees. The rest of the feature:

- [Deep Research Pipeline](deep-research-pipeline.md) - start, producer, briefs,
  subagents and the shared board, merge, writer, grounding check, follow-ups;
  deadlines, Finish now and Stop; concurrency
- [Deep Research Storage, Events and Actions](deep-research-data.md) -
  `messages.research`, `research_*` SSE events, `messages.action` and action rows
- [Deep Research Cost and Operations](deep-research-ops.md) - cost and the
  estimate, push, configuration, telemetry, evals, pitfalls, tests

## How the user meets it

- **The offer.** The main chat agent calls `propose_deep_research(question,
  context, sub_questions, run_now=false)`
  ([tools/deep_research.py](../../src/agent/tools/deep_research.py), description
  in [prompt_texts/deep_research.py](../../src/agent/prompt_texts/deep_research.py))
  together with a short normal answer. The tool has no side effects: when the
  reply is saved, `extract_offer()` ([offer.py](../../src/agent/deep_research/offer.py))
  reads the last call's arguments off the turn, `build_offer()` validates
  them, and `file_offer_card()` files the offer as that reply's card: a
  `deep_research` [proposal](proposals.md) whose one option (Start) carries the
  offer as payload (the saved reply links it, as any turn's cards). An invalid
  plan files nothing; the tool itself runs `validate_plan()` first and answers "Offer NOT
  recorded: <error> Fix the plan and call propose_deep_research again." so the
  model can retry instead of promising a card that never appears. It is bound in every chat but the planner (including anonymous ones and
  standing chats - the user writing in an agent, sports or language chat), never
  in unattended agent runs, and not inside subagents. The [product-research skill](../../src/agent/skills/product-research/SKILL.md)
  step 2 tells the agent to offer it for a real multi-product comparison
  instead of researching a long list itself.
- **The card** ([research-offer.ts](../../web/src/components/messages/research-offer.ts)
  `renderResearchCard()`, called by [proposal-card.ts](../../web/src/components/messages/proposal-card.ts)
  for the kind): the proposal card under the answer with the plan editor as
  its body - a sparkle icon and "Research this in depth?" (or "Research
  further?" for a follow-up offer), the estimate as two quiet tags ("~7 min",
  "~12 Kč"), the editable context line (✎, kept inline after a long
  context), the sub-questions as textareas with ✕, "+ Add a question or
  topic", **Start** and **Not now**. The plan reaches the client as the
  card's `research` field (`_research_plan()` in
  [api/utils.py](../../src/api/utils.py): question, context, sub-questions -
  the run's once started - rates, autostart, kind); other kinds' payloads stay
  on the server. The estimate is recomputed live by `estimateFrom()` from the
  `rates` (the same formula as [estimate.py](../../src/agent/deep_research/estimate.py)).
  Start is disabled outside 1 to `DEEP_RESEARCH_MAX_SUB_QUESTIONS` items; the
  client limits in [config.ts](../../web/src/config.ts) mirror the server
  defaults and the server enforces them. The currency label is hardcoded "Kč"
  (`cost_czk` is in `COST_CURRENCY`).
- **Start** ([core/deep-research.ts](../../web/src/core/deep-research.ts)
  `startDeepResearch()`) sends the user message "Start deep research" with
  `deep_research: {proposal_id, sub_questions, context}` and a
  `deep_research` action, through `sendUiMessage()` (refused with a toast
  while a reply in the conversation is still running). The card collapses to
  "Deep research started" (with "Report below ↓" once the report exists); if
  the send fails the editor comes back. On the server `start_plan()`
  ([plan.py](../../src/agent/deep_research/plan.py)) validates the plan and
  claims the card with it in one conditional UPDATE (the run's plan -
  `final_sub_questions`, `final_context`, `final_estimate` - goes into the
  option's payload), so two devices cannot both start it; the loser gets
  `OfferConflictError` (400). The approve endpoint refuses this kind: the
  run is a streamed turn.
- **A typed yes** to the card (stream turns only) makes that turn the run,
  with the plan as offered (`typed_start_plan()`; `resolved_by: typed`);
  "start" / "spusť" count as yes for this card. In batch mode a typed message
  leaves the card open for its Start button (the kind is registered
  `stream_only`), and the agent is told to point the user at Start. Any other message expires it, like any
  chat card.
- **Not now** is the card's shared decline (`POST /api/proposals/<id>/decline`);
  the card keeps one line ("Not now - <question>"). An expired card says so.
- **Autostart.** For an explicit request ("prozkoumej to důkladně", "deep
  research") the agent sets `run_now`. The model's `run_now` alone is not
  enough (it was seen setting it on an ordinary question): `extract_offer()`
  stores `autostart: true` only when `asks_for_deep_research()`
  ([offer.py](../../src/agent/deep_research/offer.py)) also finds the request
  in the user's own message (`deep research`, `důkladn`, `hloubkov`,
  `prozkoum`, `in depth`, `thorough`; `chat_save.py` passes the message
  text). The tool's result tells the model the user will see the plan before
  it starts. The card then opens in the editor with a countdown of
  `DEEP_RESEARCH_AUTOSTART_SECONDS` (8, [config.ts](../../web/src/config.ts)):
  "Starting in N s", **Start now** and **Edit plan**; any edit (typing, ✕,
  add, Edit plan) pauses it, and the user starts with Start now. Only for a
  reply that just arrived (stream `done` or batch reply, `live: true`) and
  once per page, never from history, so a second device opening the chat does
  not start a second run; a re-render of the same card (it synced when its
  reply linked it) carries on from the seconds left. Every Start (the
  countdown's or a click) waits (`whenIdle`) until the offer turn is no longer
  the conversation's active request - the card shows while its reply's done is
  still being handled; a refused send brings the editor back. Edits survive a
  re-render of the card (the stream ends, a sync redraws the reply) while the
  saved plan is the one they edited.
- **Rounds.** A finished report carries a follow-up offer (2-4 open questions,
  `kind: "followup"`, round + 1), filed as the report's card with the same
  editor. Its subagents and writer get the previous report (the card's
  message). No cap on rounds; one open offer per conversation (a new card
  marks older open ones `superseded`). Migration 0089 moved the offers stored
  on messages (`research.offer`, `research.run.followup`) into cards.
- **Re-running a run re-offers it** (Nov 2026). A run's turn is a run, not
  a chat turn: Regenerate or Continue on its report, or Retry when its reply
  was lost (a deploy killed the run), would otherwise answer "Start deep
  research" as an ordinary turn. `reopenResearchRun()`
  ([core/deep-research.ts](../../web/src/core/deep-research.ts)) catches
  these when the chat's last user message is a Start (its `deep_research`
  action names the offer's reply) and calls `POST
  /api/proposals/<id>/reopen` with that message and the reason.
  `reopen_offer()` ([plan.py](../../src/agent/deep_research/plan.py)) checks
  the message started this card, puts the card back to `pending` in one
  conditional write (`reopen_proposal`: only from `approved`, so two devices
  cannot both do it) with `status: offered` and no autostart, deletes the
  Start message and everything after it, and supersedes any other open
  offer. The editor shows the started plan (`final_sub_questions`), so the
  user starts again with what they had, or edits it. Refused (409) while a
  turn in the chat is running. Logged as "Deep research reopened" with
  `reason` (regenerate / continue / retry) and `deleted_messages`.
- **Progress and the chip.** See [Progress UI](#progress-ui).

## Progress UI

[research-progress.ts](../../web/src/components/messages/research-progress.ts)
keeps a `ResearchProgress` model on the `StreamingState`
(`applyResearchEvent()`, wired in [research-stream.ts](../../web/src/core/research-stream.ts)
from [stream-events.ts](../../web/src/core/stream-events.ts)), so a
conversation switch that re-creates the bubble loses nothing. The panel at the
top of the streaming bubble is the same soft card as the offer: a sparkle
header ("Researching…", or "Writing the report from N sources…") with the
clock ("2:31 · ~5 min"), a progress bar (share of items finished; full while
writing), the items with a leading status icon (spinner, ✓, ◷ waiting, ✕,
–, ⏱, ○ queued) and the pages each read, every shared finding ("② ...",
already clipped at a word by the server), and **Report what’s ready** (Finish now in the code) ("Finishing…"
once pressed; gone while writing). A one-second tick updates the clock only.
On `done`, `finishResearchMessage()` replaces the panel with the report
summary, a `<details>` pill "Deep research · 5 questions · 34 pages · 6 min"
(plus "· finished early") that shares its pill style with the
[action rows](deep-research-data.md#action-messages). Expanded, it reuses the progress item rows
and lists the shared findings clamped to two lines; a tap on a finding opens
it (`is-open`). Styles in
[research.css](../../web/src/styles/components/research.css).

## See Also

- [Grounding Check](grounding.md) - claim annotations, the claim card
- [Chat and Streaming](chat-and-streaming.md) - stream turn, Stop, resume
- [Agent Tools](agent-tools.md) - `propose_deep_research`, skills
- [Cost Tracking](cost-tracking.md) - message costs
- [Evals](../testing/evals.md) - running and authoring cases
