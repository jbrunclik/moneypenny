# Inline Artifacts

The agent can answer with "a working thing": a small HTML/CSS/JS page (tip
calculator, recipe card with an ingredient checklist, tracker, inline-SVG chart,
small game) rendered in a sandboxed frame under its reply. A design system makes
bare HTML look like Moneypenny in both themes; a `postMessage` bridge lets the
artifact send a message, save state and follow the theme. Revisions are new
versions of the same artifact, made by find/replace edits.

Design: [inline artifacts spec](../superpowers/specs/2026-10-11-inline-artifacts-design.md).
Where the code and the spec differ, the code wins; the differences are noted below.

## The flow

1. **Tool.** `create_artifact(title, html)` or `update_artifact(artifact_id,
   edits | html, title)` ([tools/artifacts.py](../../src/agent/tools/artifacts.py))
   writes a version to the database at once, so later calls in the same turn can
   use the id. `read_artifact(artifact_id)` returns the latest HTML (tool calls
   are not replayed across turns, so editing an earlier turn's artifact reads it
   first; the `update_artifact` docstring says so).
2. **LLM-visible ref.** The tool result JSON carries
   `"artifact": {id, version, title}`. Nothing rides in `_full_result` (see
   [Pitfalls](#pitfalls)).
3. **`artifact` SSE event.** `StreamEventProcessor` in
   [stream_events.py](../../src/agent/stream_events.py) turns a successful
   create/update result into `{"type": "artifact", id, version, title}` via
   `artifact_ref_from_tool_content()` ([artifact_refs.py](../../src/agent/artifact_refs.py)).
   It is in `FORWARDED_EVENT_TYPES` and `JOURNALED_EVENT_TYPES`, so a resumed
   stream shows it.
4. **`messages.artifacts`.** `save_message_to_db()` (stream and batch) calls
   `extract_artifact_refs()` on the turn's `ToolMessage`s (an artifact changed
   twice keeps its last version at its first position), stores the list on the
   reply and calls `db.link_artifact_versions()` to set `created_by_message_id`.
   `add_artifacts()` ([api/utils.py](../../src/api/utils.py)) puts `artifacts`
   on loaded messages, the batch response, the live `done` and the resume
   `done`. MSG_CONTEXT gains `artifacts: "<id> v<n> '<title>'; ..."`
   ([history.py](../../src/agent/history.py)), which is how the next turn finds
   the id.
5. **Client card.** The stream's `artifact` event calls `addLiveArtifact()`, and
   `done` / history renders call `decorateArtifacts()`
   ([components/messages/artifacts.ts](../../web/src/components/messages/artifacts.ts)).
   Decorating is idempotent by `id@version`, so the live frame survives the
   `done` and later re-renders.
6. **Sandboxed frame.** Each card holds
   `<iframe sandbox="allow-scripts allow-modals" src="/artifact-frame?theme=...">`. The shell
   page is the same for every artifact and never fetches user data.
7. **`postMessage` init.** The frame posts `mp:ready`;
   [artifact-host.ts](../../web/src/components/messages/artifact-host.ts) fetches
   `GET /api/artifacts/<id>/versions/<v>` (`{id, version, title, html, state}`)
   with the user's token and posts `mp:init {html, theme, state}`. The frame's
   loader ([loader.ts](../../web/src/artifact/loader.ts)) moves the HTML into the
   live document, re-creates each `<script>` in order (external ones awaited),
   then dispatches synthetic `DOMContentLoaded` and `load`, and posts
   `mp:rendered`.

While a tool runs, the tool-status line shows "Building an artifact" /
"Updating the artifact" (`TOOL_METADATA` in
[tool_display.py](../../src/agent/tool_display.py)); the pill's detail is the
title.

## Frame security model

`GET /artifact-frame` (`artifact_frame()` in [app.py](../../src/app.py), template
[artifact-frame.html](../../src/templates/artifact-frame.html), Vite entry
[frame.ts](../../web/src/artifact/frame.ts)) sends its own headers; the app-wide
ones use `setdefault`, so these win:

- `X-Frame-Options: SAMEORIGIN`, `Cache-Control: no-cache`.
- `Content-Security-Policy` from `build_frame_csp(dev_mode, origin)`:

```
sandbox allow-scripts allow-modals; default-src 'none'; script-src {origin} 'unsafe-inline';
style-src {origin} 'unsafe-inline'; img-src {origin} data: blob:;
font-src {origin} data:; connect-src 'none'; form-action 'none';
base-uri 'none'; frame-ancestors 'self'
```

`{origin}` is the app's own origin: the scheme and host of `APP_URL` when it is
set (production), else `request.scheme://request.host` (dev and tests; behind the
reverse proxy `ProxyFix` makes it the public one) - never taken from a Host
header when `APP_URL` is configured. It is named explicitly and there is no
`'self'` (see Pitfalls). Consequence: the frame works only when the app is opened
at `APP_URL`'s origin - opened by another hostname or IP, frames stay blank. Dev mode adds the Vite dev server to `script-src` /
`style-src` and its websocket to `connect-src` (`_FRAME_CSP_DEV_EXTRAS`).

What this gives: an opaque origin (no app cookies, storage or DOM), no network
(`connect-src 'none'`, images only `data:` / `blob:` / app assets), no forms, no
top navigation, and only the app can embed the frame. The app CSP gained
`frame-src ... 'self'`. Inline scripts are allowed because they are the
artifact's own code. Built assets under `/static/assets/` send
`Access-Control-Allow-Origin: *` (public hashed bundles); the API still sends no
CORS headers.

**Accepted risk - side channels.** A sandbox with `allow-scripts` can still
reach the network through channels CSP does not govern in every browser
(WebRTC ICE/STUN candidates, DNS prefetch of link hostnames). We accept them: a
prompt-injected agent can already send data anywhere with its own `fetch_url` /
`web_search` tools, so the frame's lock is defence in depth, not the only
barrier. The frame's real job is keeping artifact code away from the app's
origin, storage and the user's identity, which the opaque origin does.

**Accepted risk - dialogs.** `allow-modals` (Nov 9 2026) is there because a
sandboxed frame without it silently ignores `window.print()`, and an artifact's
own Print / Save as PDF button (a worksheet, a recipe) is a real use. It also
lets artifact code open `alert` / `confirm` dialogs, which the browser labels
as coming from an embedded page. `prompt()` is removed in the frame's
bootstrap ([frame.ts](../../web/src/artifact/frame.ts)) before artifact code
runs, so no dialog asks for typed input such as a password. Code that works
around that (a child frame's own `prompt`) still has nowhere to send an answer:
the opaque origin, `connect-src 'none'` and `form-action 'none'` keep it inside
the artifact.

The host trusts a message only by `event.source` (a frame it created); the
frame's origin is `"null"` and says nothing. The frame listens only to
`window.parent` and applies only the first `mp:init` (`mp:theme` any time). It posts with target
`'*'` (the only target an opaque frame can use; `frame-ancestors 'self'` limits
who receives it).

## Bridge

The global `mp` inside the frame ([bridge-client.ts](../../web/src/artifact/bridge-client.ts)):

- `mp.send(text)` posts `mp:send`; the host sends it through `sendUiMessage()`
  (outbox and sync rules apply), trimmed to `ARTIFACT_SEND_MAX_CHARS`, but only
  when the user just acted IN THIS FRAME: the iframe is the parent's
  `document.activeElement` (a click into a frame focuses it) and the parent's
  `navigator.userActivation.isActive` (a click inside a frame activates its
  ancestors; focus alone where the API is missing). At most one send per
  `ARTIFACT_SEND_MIN_INTERVAL_MS`. `mp:link` passes the same gate. The frame's
  own check in `mp.send` is only a convenience: artifact code shares the
  frame's realm and can post `mp:send` itself, so the host decides.
- `mp.state.get()` (a promise, resolved after init) / `mp.state.set(obj)`: JSON
  per artifact, shared by all its versions. The host debounces writes
  (`ARTIFACT_STATE_SAVE_DEBOUNCE_MS`) and PUTs `/api/artifacts/<id>/state`
  (limit `ARTIFACT_STATE_MAX_BYTES`, 413 above it). A failed save is logged;
  the next change retries.
- **Checklist ticks save themselves** (Nov 14 2026,
  [design](../superpowers/specs/2026-11-14-artifact-checklist-ticks-design.md)):
  the stored state is an envelope `{"app": ..., "checklist": {key: true}}`.
  Artifact code only ever sees `app` through `mp.state`; the bridge keeps
  `checklist` itself - a capture-phase `change` listener on `.mp-checklist`
  checkboxes saves the ticks, and `restoreChecklist()` puts them back once the
  HTML is in. The key is the item's label text, whitespace collapsed, with
  ` #n` on the n-th repeat, so an edit that rewords one item keeps the others'
  ticks. `read_artifact` reads the same keys from the HTML
  ([artifact_checklist.py](../../src/agent/tools/artifact_checklist.py)) and
  returns `checklist: {done, open}`, which answers "what's left on my list?".
  Before this, 7 of the 12 production artifacts were checklists, only one
  called `mp.state.set`, and none had ever saved a tick.
- `mp.theme` (`'light' | 'dark'`) and a window `mp:theme` event; the frame sets
  `data-theme` on its `<html>`. The host's `observeTheme()` watches the app
  root's `data-theme` with a `MutationObserver` and pushes `mp:theme`.
- Automatic, no agent code needed: height reports from a `ResizeObserver` on the
  document; uncaught errors, rejections and `console.error` forwarded as
  `mp:error` (the card shows an "Artifact error" badge, the frame keeps
  running); link clicks held back and forwarded as `mp:link`, which the host
  opens in a new tab only for `https:` URLs.

Message types ([protocol.ts](../../web/src/artifact/protocol.ts), shared by both
sides; `isFromFrame()` / `isToFrame()` drop anything else):

| Direction | Types |
|---|---|
| chat -> frame (`ToFrame`) | `mp:init {html, theme, state}`, `mp:theme {theme}`, `mp:read` |
| frame -> chat (`FromFrame`) | `mp:ready`, `mp:rendered`, `mp:height {height}`, `mp:send {text}`, `mp:state {state}`, `mp:link {href}`, `mp:error {message}`, `mp:readable {html}` |

A frame that is not ready within `ARTIFACT_READY_TIMEOUT_MS`, or whose version
fetch fails, shows "Couldn't display" with Retry. "View source" opens the HTML as
`text/plain` in a new tab (the spec's modal could not show long HTML).

## Design system

[design-system.css](../../web/src/artifact/design-system.css) (loaded with the
app fonts, Inter and Bricolage Grotesque) imports
[variables.css](../../web/src/styles/variables.css) and defines the `--mp-*`
tokens as aliases of the app tokens (`--mp-accent: var(--accent)`, ...), so the
brand cannot drift and both themes come for free. It has no hex colours of its
own.

- **Tokens**: `--mp-bg`, `--mp-surface`, `--mp-surface-2`, `--mp-text`,
  `--mp-muted`, `--mp-accent`, `--mp-accent-text`, `--mp-accent-soft`,
  `--mp-border`, `--mp-border-strong`, `--mp-success`, `--mp-warning`,
  `--mp-error`, `--mp-radius(-sm)`, `--mp-space-1..6`, `--mp-text-xs..2xl`,
  fonts, shadow, motion. The frame background is transparent over the bubble.
- **Base elements** styled bare: `body`, `h1`-`h3`, `p`, `a`, `button`
  (primary; `.secondary`), `input`, `select`, `input[type=range]`, `table`,
  lists, `code` / `pre`.
- **Classes**: `.mp-stack`, `.mp-row`, `.mp-grid`, `.mp-divider`, `.mp-card`,
  `.mp-hero`, `.mp-stat`, `.mp-chip`, `.mp-checklist`, `.mp-steps`, `.mp-tabs`
  (CSS-only radio + label pairs, then one `.mp-tab-panel` per tab, up to 5),
  `.mp-muted`, `.mp-accent`.
- **Narrow frames**: `body` is an inline-size container; below a 480px
  container width `.mp-row` and `.mp-grid` stack and card padding and headings
  step down. Layout follows the frame's width, not the screen.

The agent learns when to build one from `CREATE_ARTIFACT_DESCRIPTION`
([prompt_texts/artifacts.py](../../src/agent/prompt_texts/artifacts.py)), the
tool's description (see [When the agent builds one](#when-the-agent-builds-one)),
and how to write one from the `artifact-design` skill
([SKILL.md](../../src/agent/skills/artifact-design/SKILL.md)), which the
description tells it to load before writing the html: the class list, colours
only via tokens or `currentColor`, fluid sizing only, SVG with `viewBox` and
`width="100%"`, the `mp` API and an example. The manual moved into the skill on
Nov 14 2026: only ~15 chat turns a month make an artifact, and the declaration
is re-sent on every model call (the extra load round costs those few turns
little; the artifact evals passed unchanged). **The class and token list in the
description and the skill must match the CSS**:
[artifact-design-system.test.ts](../../web/tests/unit/artifact-design-system.test.ts)
fails on a class or token the guide names that the CSS lacks, on an `--mp-*`
token that is not an app token, and on a hex colour.

## The check after a save (Dec 2026)

Finished chats showed artifacts whose tabs did nothing or whose script threw
while the reply called them ready. After `create_artifact` or
`update_artifact` saves a page that has scripts (`<script>` or an inline
`on...=` handler), [artifact_check.py](../../src/agent/tools/artifact_check.py)
has the browser worker load it ([browser_artifact_check.py](../../src/agent/tools/browser_artifact_check.py)):

- **The page is the real frame.** The built frame bundle (`src/artifact/frame.ts`
  from `static/assets`) is served at a made-up origin in a throwaway context;
  every other request is aborted, so the artifact reaches neither the network
  nor the app. The HTML goes in through the frame's own `mp:init`, and its
  `mp:error` reports (uncaught errors, rejections, `console.error`: the chat's
  error badge) are collected with any page crash.
- **Tabs are clicked.** Visible `[role=tab]`, `[data-tab]`, and buttons, links
  or list items with a `tab` class (or in a `tabs` strip), and groups of three
  or more like buttons with one already chosen (`active`, `aria-pressed`):
  filter pills, view switches. Quiz answers start unchosen and are left out.
  Up to 12. A tab
  works when the page's text, or anything outside its own strip, changed. One
  that changes nothing gets a second try after another tab (its view may be
  the one already showing); links that scroll to a shown section are not tabs.
- **The result** rides in the tool result's `check`: "Loaded in a browser: no
  script errors..." or the errors and dead tabs, framed as untrusted text, with
  "Fix it with update_artifact and read the new check before telling the user
  it is done" outside the frame. Pages without scripts, a disabled or missing
  browser, a missing build or a timeout add nothing.
- **A page that hangs cannot stall the worker.** Nothing in the page is
  awaited: the frame and the probe report through an exposed `__checkReport`
  while the worker waits on its own clock (`RENDER_TIMEOUT_MS` 5 s, then
  `PROBE_TIMEOUT_MS` 5 s), and the context is closed either way. A script that
  loops forever on load or on a click is reported as such ("did not finish").
  The probe looks at the first 400 candidates, 200 siblings per group and 3,000
  elements per comparison (commit security review, Dec 18).
- **Cost**: ~0.4 s plus ~0.12 s per tab (six tabs: 1.1 s, Dec 18) on the worker thread (shared with the
  browser tool), one short-lived context on the browser that is already running.
  Logged as "Artifact check" (`rendered`, `errors`, `tabs`, `dead_tabs`,
  `requests_blocked`, `ms`).
- **On production (Dec 18)**: 17 of 64 artifacts had scripts; all loaded with
  no errors (median 0.47 s). Real pages are mostly radio-button quizzes with
  single action buttons; the one tab-like control was a strip of 8 filter
  pills (all working, 1.4 s), found once like-button groups counted.

## When the agent builds one

Decided Oct 26 2026 after a usage audit of the first two weeks: about 15
artifacts in some 1,770 user turns, mostly recipes, a few music-learning
widgets and design mockups; one revision and no saved `state` at all. The
missed fits were answered in prose: a packing list (a checklist whose ticks
pay off when saved), a "fully formatted table" bill of materials, a two-model
price/range comparison, and a long supplements discussion (what, dose,
timing, interactions).

The description (`CREATE_ARTIFACT_DESCRIPTION`) now names the prime uses
first:

- **Checklists** the user works through (packing, shopping, preparation,
  move or trip steps): `.mp-checklist`, whose ticks save themselves.
- **Explainers**: a structured guide when the answer has several parts to
  follow or compare - what each option does, doses, timing or schedule,
  interactions, pros and cons, how it works (cards, a comparison table,
  tabs, stats).
- Recipes (always a card), calculators, converters, trackers, charts,
  timelines, small games.
- From Nov 20 2026 also comparisons, step-by-step guides, things to buy for
  a project and study guides, made without being asked (see below).

And prose for: a short answer or quick fact, text the user will copy or edit
(an email, message, translation, code), and items going into Todoist or
Calendar. The old line "NEVER for plain answers, lists, tables" was dropped:
it forbade exactly the checklists and comparison tables the audit missed.

### Usage (Nov 13 2026)

The description change did not raise use on 3.8 Flash: 12 artifacts in all,
9 in the two weeks before it (Oct 12-26, ~580 user turns: six recipes, three
design mockups), 3 in the 2.5 weeks after (Oct 27-Nov 12, ~1,400 user turns:
a shopping checklist, a test assignment, a chemistry study guide). The
checklist never saved a tick. In the same weeks 67 chat replies were long
structured prose (over 2,500 characters with 5+ `###` headings); by their
conversations' titles the missed fits were study guides for school (biology,
music history, a class presentation), recipes (despite "always a card"),
choices between options and step-by-step guides. No artifact was found where
prose was right. Low thinking (from Oct 25) was the suspect, but a probe on
Gemini 4 Hydrogen made an artifact for a recipe and a study guide at low,
medium and high alike, so the re-measure waits for a week on Hydrogen.

The lever is the tool description only: the system prompt is measured to be
ignored, and a hint on research results would not reach these turns (the
checklist and explainer evals answered with zero tool rounds before the
change). `test_description_names_checklists_and_explainers_and_the_prose_cases`
guards the wording.

### Usage and the proactive wording (Nov 20 2026)

A week on Gemini 4 Hydrogen changed nothing: 2 new artifacts in 649 chat
user turns (Nov 13-20), the same rate as the 2.5 weeks before (2 in 987).
Both were recipes on the first turn of a chat whose ask said "recipe"; the
two busiest accounts got none in 302 and 211 turns. No checklist has a saved
tick yet (one recipe holds an empty `checklist` state; one "Artifact read"
with `checklist_items` 7). The old prose heuristic (over 2,500 characters,
5+ `###` headings) undercounts on Hydrogen, which writes fewer headings and
more tables: 21 such replies, but 18 replies with a markdown table against
3 before. Read by chat title and the start of the ask, about 15 of the ~210
replies over 1,500 characters were fits: product and option comparisons,
things to buy with installation steps (one 9,300-character reply at turn 22
of a thread), how-to guides, a workout, a meal idea answered with a dish, a
lesson plan. About 25 long replies were rightly prose (posts, prompts and
summaries for someone else to use); no artifact was made where prose was
right.

The canonical cases were never the problem: the checklist, recipe and
explainer evals passed on that day's build. New cases shaped like the misses
did not: a product comparison and a how-to guide got prose 2 times out of 2.
The description now opens with "be proactive: make one without being
asked", says it holds in the middle of a prose conversation and after
research or search, and names comparisons, what to buy for a project,
step-by-step guides, study guides and a meal idea answered with a dish;
prose stays for short answers, an opinion or advice in conversation, text
the user copies or hands on (including a summary or prompt for another
agent), and Todoist or Calendar items. After the change all 16 `artifact_*`
cases passed twice (32/32), the five prose guards included.
`test_description_names_the_fits_the_nov_2026_audit_found_in_prose` guards
the wording. The description grew by 838 characters (roughly 200 tokens) on every call that
binds the tool. Evals are single clean asks; whether it holds in real
threads with memories and long history was the re-measure below.

**Re-measured Nov 27 2026: it holds in real threads.** 12 new artifacts in
432 chat turns (Nov 21-27) against 2 in 654 the week before; the two
busiest accounts got 7 and 3, a third account 2. They are the intended
fits: a dictation worksheet, a math cheat sheet, two theatre-voucher and an
escape-room comparison, a trip plan, a vaccination plan, a bike chain-wax
conversion, a car-coding runbook and its next-day steps, a study guide with
cards and a test. Two checklists hold saved state. None is a case where
prose was right. Of 107 long chat replies (over 1,500 characters) without
an artifact most were rightly prose (opinions, therapy talk, post edits,
Garmin session reviews); a handful were fits that stayed prose: a "full
summary of changes" for a bike build, a travel-pouch comparison, a
clothes buy list with a table, and a car-coding recap the user asked for as
a PDF (it went to `create_file`). Artifact turns took 2-10 tool rounds
(median 5), part of it the `artifact-design` skill load (one round per
artifact) - acceptable at this volume. No trigger: no "make this an
artifact" action, no tightening of the prose list.

Re-counted Dec 22 2026: 31 new artifacts in 718 turns since Dec 9 (4.3%), 2-4%
in each week since Nov 23, so the drop did not last. Count them from the
"Artifact created" journal lines: the table loses those of purged chats.

## Sizing across devices

- Nothing about size is stored server-side; each device measures its own render.
  The frame is 100% of the message column wide.
- Height comes from the frame's `mp:height`, capped at `ARTIFACT_MAX_HEIGHT_VH`
  (80% of the viewport); taller artifacts scroll inside the frame. Rotation and
  resizes re-measure through the same `ResizeObserver`.
- A per-device cache in `localStorage` (`artifact-heights`,
  [artifact-height.ts](../../web/src/components/messages/artifact-height.ts)) keyed by
  `id@version:<width bucket>` (`ARTIFACT_HEIGHT_WIDTH_BUCKET_PX`) reserves the
  height before the first report, so a reload does not jolt; a miss reserves
  `ARTIFACT_PLACEHOLDER_HEIGHT_PX`. The oldest entries beyond
  `ARTIFACT_HEIGHT_CACHE_MAX_ENTRIES` are dropped; storage errors are ignored.
- Scroll compensation: when a frame entirely above the viewport changes height,
  `applyHeight()` moves `#messages`' `scrollTop` by the difference. Growth of a
  visible or lower frame is applied as is (the spec's "defer while scrolling"
  was dropped; see [Scroll Behavior](../ui/scroll-behavior.md)). The target is
  the `scrollTop` read *before* the resize: WebKit clamps it as soon as the
  content above shrinks, and correcting from the clamped value moved a list at
  the bottom up a second time (Nov 10 2026: a chat opened 128px above the
  bottom when a frame shrank from its 160px placeholder; found by the device
  check fixture's artifact). The write goes through `utils/scroll-writes.ts`,
  which counts corrections iOS dropped (device checks, "Artifact resizes while
  you scroll").

## Lifecycle and versions

Migration [0065_add_artifacts.py](../../migrations/0065_add_artifacts.py) adds
`artifacts` (`id`, `conversation_id`, `user_id`, `title`, `latest_version`,
`state`, timestamps), `artifact_versions` (`artifact_id`, `version`, `html`,
`created_by_message_id`, `created_at`; PK `(artifact_id, version)`) and
`messages.artifacts`. SQL lives in
[db/models/artifacts.py](../../src/db/models/artifacts.py); ids are
`secrets.token_urlsafe`. Cleanup is by trigger, since foreign keys are not
enforced and messages are deleted from many places:

- `artifact_versions_message_delete`: a deleted message takes the versions it
  created (regenerate, edit-and-resend, truncate).
- `artifacts_version_delete`: an artifact left with no versions is deleted;
  otherwise `latest_version` is recomputed.
- `artifacts_conversation_delete`: a purged conversation takes its artifacts
  and versions. Trash is a flag, so artifacts follow it through restore.

A stopped turn keeps the artifacts already created. State belongs to the
artifact, so every version and every device starts from the latest saved state;
two devices showing the same artifact at once do not sync live. When a later
card in the DOM shows a higher version of the same artifact, the older card gets
a "v{n} · newer below" badge that flashes the newer card (computed at click
time, so a deleted turn never leaves a dead link).

**Copying what it says** (Dec 17 2026): **Copy text** on the card, and the
message's own Copy, take the artifact's words as they stand now. The host asks
the frame (`readFrame()`, `mp:read`), and
[readable.ts](../../web/src/artifact/readable.ts) answers with plain HTML: ticks
and typed values, every tab under its name, nothing hidden (a quiz's answers),
no buttons or drawings. A checklist comes out as lines that start with ☐ or ☑,
with no bullets (pasted into Notes it showed both, Dec 20 2026). The host sanitizes it (the artifact's code could post
anything) and puts both HTML and plain text without Markdown marks
(`htmlToPlainText()`) on the clipboard - as promises, because Safari allows the
write only inside the tap. A frame silent for `ARTIFACT_READ_TIMEOUT_MS` is named
(`[Artifact: <title>]`) instead.

Ownership: the tools accept only artifacts of the current conversation
(`_own_artifact()`); the routes ([routes/artifacts.py](../../src/api/routes/artifacts.py))
go through `db.get_artifact_for_user()` and answer 404 otherwise.

## Tool binding

- Bound in regular chats, including anonymous ones (artifacts are conversation
  data, not user memory), behind `ARTIFACTS_ENABLED` (`get_available_tools()` in
  [tools/\_\_init\_\_.py](../../src/agent/tools/__init__.py)).
- Also in standing chats (the user writing in an agent, sports or language
  chat), which get the full chat tools.
- Never for autonomous agent runs: the three tools are in `_NON_PERMISSIONED_TOOLS`
  (agent output is push and digest text), so the agent editor does not offer
  them. See [Agent Tools](agent-tools.md#three-layers-decide-tool-availability).
- `update_artifact.edits` is typed `list[ArtifactEdit]` (Pydantic), not
  `list[dict]`: untyped nested parameters can break Gemini's schema conversion.
  Each `find` must match exactly once; a miss or an ambiguous match fails with
  an excerpt near the closest match so the model can retry through
  `check_tool_results`.

## Configuration

| Config (`src/config.py`) | Default | Purpose |
|---|---|---|
| `ARTIFACTS_ENABLED` | `true` | Binds the three tools (existing artifacts still render) |
| `ARTIFACT_MAX_BYTES` | `200000` | One version's HTML (it is output tokens per edit) |
| `ARTIFACT_STATE_MAX_BYTES` | `50000` | State saved through the bridge |
| `ARTIFACT_MAX_PER_CONVERSATION` | `30` | Past this, the agent must update an existing artifact |

Client constants in [config.ts](../../web/src/config.ts):

| Constant | Value | Purpose |
|---|---|---|
| `ARTIFACT_MAX_HEIGHT_VH` | `80` | Tallest frame; taller content scrolls inside |
| `ARTIFACT_READY_TIMEOUT_MS` | `5000` | No `mp:ready` by then: the failed card |
| `ARTIFACT_STATE_SAVE_DEBOUNCE_MS` | `400` | Quick `mp.state.set` calls save once |
| `ARTIFACT_PLACEHOLDER_HEIGHT_PX` | `160` | Reserved height without a cached one |
| `ARTIFACT_SEND_MAX_CHARS` | `2000` | Longest `mp.send` text |
| `ARTIFACT_SEND_MIN_INTERVAL_MS` | `1500` | One artifact send per click burst |
| `ARTIFACT_HEIGHT_WIDTH_BUCKET_PX` | `80` | Frame widths sharing a cached height |
| `ARTIFACT_HEIGHT_CACHE_MAX_ENTRIES` | `200` | Cached heights kept per device |

## Testing

- **Backend unit**: [test_artifact_tools.py](../../tests/unit/test_artifact_tools.py)
  (edits, limits, ownership, schema),
  [test_artifacts_storage.py](../../tests/unit/test_artifacts_storage.py)
  (storage and triggers),
  [test_message_artifacts_storage.py](../../tests/unit/test_message_artifacts_storage.py),
  [test_artifact_refs.py](../../tests/unit/test_artifact_refs.py),
  [test_artifact_stream_events.py](../../tests/unit/test_artifact_stream_events.py).
- **Integration**: [test_chat_artifacts.py](../../tests/integration/test_chat_artifacts.py)
  (forwarded + journaled, stream save, batch parity, MSG_CONTEXT),
  [test_routes_artifacts.py](../../tests/integration/test_routes_artifacts.py),
  [test_artifact_frame_route.py](../../tests/integration/test_artifact_frame_route.py)
  (exact CSP, headers, asset CORS, theme).
- **Web unit / component**: [artifact-host.test.ts](../../web/tests/unit/artifact-host.test.ts),
  [artifact-bridge-client.test.ts](../../web/tests/unit/artifact-bridge-client.test.ts),
  [artifact-loader.test.ts](../../web/tests/unit/artifact-loader.test.ts),
  [artifact-height.test.ts](../../web/tests/unit/artifact-height.test.ts),
  [artifact-design-system.test.ts](../../web/tests/unit/artifact-design-system.test.ts),
  [artifacts.test.ts](../../web/tests/component/artifacts.test.ts).
- **E2E**: [artifacts.spec.ts](../../web/tests/e2e/chat/artifacts.spec.ts). The
  E2E server's `POST /test/set-artifact` makes the next streamed turn run the
  real tool: `{title, html}` creates one, `{html, update: true}` adds a version
  to the last one (streamed mock only; batch parity is the integration test).
  Covers sizing, no network, theme, `mp.send`, state across reload, the
  "newer below" badge, error badge, stacking on narrow frames.
- **Visual**: [artifacts.visual.ts](../../web/tests/visual/artifacts.visual.ts)
  renders [artifact-kitchen-sink.html](../../web/tests/fixtures/artifact-kitchen-sink.html)
  (every class) in both themes, desktop and mobile.
- **Evals** ([Evals](../testing/evals.md)): `artifact_calculator` and
  `artifact_recipe` (`required_tools: [create_artifact]`, plus
  `forbidden_arg_patterns` on `create_artifact.html` for hex colours, fixed
  widths and URLs: the judge never sees tool args), `artifact_not_for_facts`
  (no artifact for a population question), `artifact_revision` (a seeded
  artifact; `update_artifact`, not `create_artifact`). Oct 11 2026: passing
  after the "a recipe is always a card" guide line; four artifact runs cost $0.58.
  Oct 26 2026: `artifact_checklist` (packing list) and `artifact_explainer`
  (four supplements: what, dose, timing, interactions) require an artifact;
  `artifact_not_for_quick_explain` (one-line question on the same topic),
  `artifact_not_for_text_edit` (an email to polish) and
  `artifact_not_for_todoist` (groceries for Todoist, fake backend) forbid it.
  Before the checklist/explainer wording both required cases failed (prose,
  no tools); after it all 9 `artifact_*` cases passed, and the five
  checklist/explainer/precision cases passed again on a second run.

## Pitfalls

- **`srcdoc` frames inherit the parent's CSP**, so the frame needs its own route
  with its own policy; the app CSP (`frame-ancestors 'none'`, no inline scripts)
  would break it.
- **The app's JWT header cannot reach an iframe navigation**, so the frame never
  fetches user data: the chat fetches the version and posts the HTML in.
- **The opaque `"null"` origin makes the frame's own module script and fonts
  CORS fetches**, hence `Access-Control-Allow-Origin: *` on `/static/assets/*`.
  In E2E, Playwright's `X-Test-Execution-Id` header turns those into preflights,
  so the E2E server allows that header on asset responses (production sends no
  custom header and sees no preflight).
- **Never use `'self'` in the frame CSP.** In an opaque-origin sandbox WebKit
  matches nothing against `'self'` for scripts (blank frames on Safari), yet lets
  images from ANY origin through on it (found Oct 11 2026 by the E2E probe "more
  escapes are blocked": the remote image got a response on WebKit only). An
  explicit origin is enforced correctly by both engines.
- **History renders a message before appending it**, so a frame registered then
  has no `contentWindow`. The host keys frames by element and matches
  `event.source` per message; keying by `contentWindow` lost the init after a
  reload.
- **An iframe whose `color-scheme` differs from its page gets an opaque backdrop
  in Chrome** (black behind the transparent artifact). The starting theme rides
  on the frame URL (`?theme=`; the template sets `data-theme="light"` for it) and
  `applyFrameTheme()` sets an inline `color-scheme` on the iframe.
- **jsdom does not load external scripts**: `loadArtifact()` takes an injectable
  `ScriptRunner`; ordering is unit-tested with a fake runner and real execution
  in E2E.
- **Streamed `ToolMessage`s lack `_full_result`**, so the artifact ref lives in
  the tool's visible JSON; anything the save path needs must be there.
- **Foreign keys are not enforced**, hence the triggers; any new artifact-linked
  table needs its own cleanup trigger.
- **Never trust a gesture check inside the frame**, and `isActive` alone is not
  enough: a click on the chat's Send button keeps the page "active" for
  seconds, long enough for a fresh artifact to post `mp:send` on load. The host
  also requires the frame to be focused (E2E: "artifact code cannot send a
  message without a click").
- **`mp.send` during an active reply is refused**: `sendUiMessage()` shows
  "Please wait for the current response to finish." and returns false.
- **A new SSE event joins `JOURNALED_EVENT_TYPES` and `FORWARDED_EVENT_TYPES`,
  and the resume `done` calls `add_artifacts()`**, or frames vanish on resume
  (see [Chat and Streaming](chat-and-streaming.md#resumable-streams)).

## See Also

- [Agent Tools](agent-tools.md) - binding, permissions, `_NON_PERMISSIONED_TOOLS`
- [Chat and Streaming](chat-and-streaming.md) - the `artifact` event, resume
- [Message Content](ui-messages.md#inline-artifacts) - inline artifact cards
- [Design System](../ui/design-system.md) - the app tokens the `--mp-*` ones alias
- [Database](../architecture/database.md) - tables and triggers
- [Evals](../testing/evals.md) - `forbidden_arg_patterns`, `artifacts:` seeding
