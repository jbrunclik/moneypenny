# Composer

The message input: toolbar, sending, forced tools, clipboard paste and program
quick actions. Part of [UI Features](ui-features.md).

## Input Toolbar

One glass box: what is attached or switched on, the text, then the controls.

```
┌────────────────────────────────────────────────────────────┐
│ [photo.jpg ✕] [✓ Web · next message ✕]                     │
│                                                            │
│ [Attach] [Options] [◇ Fast ⌄]                [Voice] [ ↑ ] │
└────────────────────────────────────────────────────────────┘
```

- **Attach**: File upload (see [File Handling](file-handling.md))
- **Model selector**: the models the user may pick, in view at every width, and last in the
  left group so its name's width never moves an icon. Each slot has its layers icon
  (`MODEL_FAST_ICON` one, `MODEL_BALANCED_ICON` two, `MODEL_ADVANCED_ICON` three; keyed by
  the slot id) in every list row and, on desktop, before the name in the button. Where the
  box is narrower than 480px (a container query) the button trims its padding and drops the
  icon; under 400px the list opens from the box's left edge like the options menu
- **Empty box**: one line tall, with one quiet word as placeholder: "Message" for a new chat
  (also on a project's page), "Reply" once a conversation is open (`syncComposerPlaceholder`,
  following `currentConversation`), in `--text-placeholder`, a step below muted text. A
  mode may show its own (`setComposerPlaceholder`: the quick-action note; `null` hands
  back). A still "resting caret" was tried and dropped: it read as a stuck cursor. A click
  anywhere off the controls focuses the text
- **Options** (`.toolbar-toggles`): Incognito (see
  [Anonymous Mode](memory-and-context.md#anonymous-mode)), Search the web and Generate image
  (both for the next message only), Streaming. A choice closes the menu, and so does opening
  the model list (a capture-phase listener: only one menu is open at a time). An open menu's
  button keeps its hover pill (`aria-expanded`)
- **Chips** (`ComposerModes.ts`): Incognito, web and image show as chips inside the box while
  they are on; the chip's ✕ presses the same switch. Files sit in the same strip
  (`.composer-strip`), on their own rows above the mode chips: a photo is a thumbnail
  and ✕ (its name `visually-hidden`, still in the ✕'s label), a document keeps its
  name. Files wrap, two rows tall at most with 12px of the third showing so more
  files read as there, then scroll vertically, which a mouse wheel reaches (a
  one-line sideways strip with a hidden scrollbar cut the fourth photo off, Dec 2026)
- **Voice**: see [Voice and TTS](voice-and-tts.md)
- **Send** turns into Stop while a reply is written and the box is empty

The two menus open inside the box's own glass, where a second backdrop blur does nothing:
they are solid (`glass.css`). E2E tests press a switch with `dispatchEvent('click')`, since
it is hidden until the menu opens.

**Auto-height:** `autoResizeTextarea` (`utils/dom.ts`) sizes the textarea to
its content (at most 12 lines, 6 on a phone, and never over 28% of the app's height: `input.css`). It runs on drafts restored at
a conversation switch or new chat, which can happen while the input area is
still hidden (the What's new chat, the programs/agents lists): hidden, the
textarea measures 0, so it then gets no inline height and falls back to its
`rows="1"`. Writing that 0 left a sliver that scrolled its own placeholder
until the user typed (Nov 2026; `whats-new.spec.ts` checks it).

## Message Sending Behavior

The Enter key behavior differs between desktop and mobile viewports:

- **Desktop** (viewport > 768px): Enter sends the message, Shift+Enter adds a newline
- **Mobile** (viewport ≤ 768px): Enter always adds a newline, users must tap the Send button

This allows mobile users to easily add multiple lines to their prompts (since there's no easy way to type Shift+Enter on mobile keyboards), while preserving the convenient Enter-to-send behavior on desktop.

**Implementation:**
- `isMobileViewport()` in [MessageInput.ts](../../web/src/components/MessageInput.ts) checks `window.innerWidth` against `MOBILE_BREAKPOINT_PX`
- The keydown handler only sends on Enter when NOT in mobile viewport
- `MOBILE_BREAKPOINT_PX` (768px) is defined in [config.ts](../../web/src/config.ts) and matches the CSS media query breakpoint in [layout.css](../../web/src/styles/layout.css)

## Force Tools System

The `forceTools` state in Zustand allows forcing specific tools to be used. Currently only `web_search` is exposed via UI, but the system supports any tool name. The force tools instruction is added to the system prompt when tools are specified.

- **Frontend**: `store.forceTools: string[]` with `toggleForceTool(tool)` and `clearForceTools()`
- **Backend**: `force_tools` parameter in `/chat/batch` and `/chat/stream` endpoints
- **Agent**: `get_force_tools_prompt()` in [prompts.py](../../src/agent/prompts.py)

## Clipboard Paste

Users can paste screenshots directly from the clipboard into the message input (Cmd+V / Ctrl+V).

### How It Works

1. A `paste` event listener on the textarea detects clipboard content
2. If clipboard contains image files, they're extracted and processed
3. Images are renamed with timestamp-based names (`screenshot-YYYY-MM-DDTHH-MM-SS.png`)
4. Uses the existing `addFilesToPending()` flow for validation and preview
5. Rich text is converted to markdown; plain text is pasted by the browser (details: [Clipboard Paste](file-handling.md#clipboard-paste))

### Supported Formats

- PNG, JPEG, GIF, WebP images
- Works with screenshots (Cmd+Shift+4 on Mac, PrtScn on Windows)
- Works with copied images from other applications

### Key Files

- [MessageInput.ts](../../web/src/components/MessageInput.ts) - `handlePaste()` function
- [FileUpload.ts](../../web/src/components/FileUpload.ts) - `addFilesToPending()` for file processing

### Testing

- Unit tests: `handlePaste` describe block in [message-input.test.ts](../../web/tests/unit/message-input.test.ts)
- E2E tests: "Chat - Clipboard Paste" describe block in [clipboard.spec.ts](../../web/tests/e2e/chat/clipboard.spec.ts)

## Program Quick Actions

One-tap saved prompts in sports and language program conversations. Everything lives
**inside the composer pill**:

- **Chip row** on the pill's top edge (chips that scroll sideways + a pencil, pinned at the end, that opens the editor; the
  More menu has it too).
- **Composer mode**: tapping any chip turns the pill into a small form: header (emoji,
  label, ✕), one compact input per question (inline on desktop, stacked on mobile), and
  the textarea becomes the free-text note. Without questions the cursor lands in the
  note; the note is the way to add today's context to a fixed prompt. The composer's own Send button
  sends `body`, a blank line, `Question: answer` lines (empty ones omitted), then the note
  as its own paragraph. Enter in the last question sends on desktop and focuses the note
  on mobile; ✕ or Escape cancels.
- **Slash menu**: typing `/` in an empty composer lists the actions (filtered by what
  follows), arrow keys + Enter/Tab pick, Escape closes. Picking behaves like tapping the chip.
- **Editor** (autosaving): list with up/down reorder, a row opens its form: any
  emoji, name, message, question rows (reorder, remove), a preview of what is sent, and
  Delete. Closing over a valid,
  unfinished detail form commits it, so no path loses work.
- **Save as quick action** on any of your own messages in a program conversation.
- **Review** (Nov 2026, [program self-tuning](#self-tuning)): the coach's suggested
  changes to its quick actions and instructions, accepted or rejected one by one.

### Self-tuning

The coach keeps its own setup up to date - its quick actions and its standing
instructions (sports `goals`, `preferences`, `routine`; language `profile`,
`grammar`; `INSTRUCTION_KEYS`) - and only the user's yes applies a change
([spec](../superpowers/specs/2026-11-11-program-self-tuning-design.md)):

- **In the moment**: `propose_setup_change` (bound in interactive standing chats,
  refused outside program chats) files a `program_setup` card under the reply
  with the change as before/after, the reason and the dated turns it rests on
  ([proposals.md](proposals.md)). What the user asks for in their own words still
  changes directly (`kv_store`, the editor).
- **Review**: the editor's Review button runs `POST /api/{ns}/programs/<id>/setup-review`
  (`src/agent/program_review.py`: one structured call on the `standard` role over the
  setup, the declined list and the program chat's latest `PROGRAM_REVIEW_MESSAGES`
  messages). Every suggestion is validated on its own and at most
  `PROGRAM_REVIEW_MAX_SUGGESTIONS` are shown; `/apply` and `/reject` act on one. The
  sheet never posts into the chat. The call can take most of a minute (45 s on Nov 11
  2026), so the client waits `QUICK_ACTION_REVIEW_TIMEOUT_MS` (90 s, not the default 30 s)
  and shows timed steps in the work's real order (`QUICK_ACTION_REVIEW_PHASES`), the
  seconds so far and a moving bar (no placeholder cards - they read as a count of
  coming results); a failure names why
  (`reviewErrorText`: too slow, offline, or the server's message) and that nothing changed.
- **Relevance**: every suggestion needs 1-5 evidence items starting with a
  `YYYY-MM-DD` date. Decline (card) or Reject (Review) records it in
  `{program_id}:setup_declined` (newest `SETUP_DECLINED_MAX`); it is offered again
  only with evidence dated after the decline. An ignored card (expired because the
  user carried on) may be filed again once, at least `SETUP_REOFFER_AFTER_DAYS` later.
- **What changes, not the whole value**: `field_changes()` diffs the target - an
  instruction's changed leaves by path ("ring numbers › 17"), a quick action's changed
  parts (Icon, Label, Message, Questions). The sheet shows one row per field (old struck
  through, new below); the card's Change line lists them one per line. Before Nov 11 2026
  both showed the whole JSON twice.
- **One service** applies both paths: `src/services/program_setup.py` (load, validate,
  describe, apply, fingerprint, declines; it also owns the quick action defaults,
  sanitizing and limits). A stale target (an action edited by hand since) fails with
  its reason and changes nothing.
- **Logs** (A8): "Setup change proposed" / "Setup change refused" (with `reason`),
  "Setup review" (`returned`, `suggestions`, `cost_usd`, `duration_ms`), and "Setup
  suggestion resolved" (`source` card/review, `outcome`, `target`) from both paths.

### Storage

Actions live inside each program object in the namespace's `programs` K/V list — never
under `{program_id}:*`, which `program_context.py` injects into the prompt each turn.
Programs without a `quick_actions` key resolve to the namespace defaults
(`QUICK_ACTION_DEFAULTS` in `src/services/program_setup.py`). Corrupt entries are
dropped on read with a warning. Limits: 12 actions, 6 questions, 40-char labels, 2000-char body.

### Key Files

- `src/api/routes/program_quick_actions.py` — `PUT /api/{ns}/programs/<id>/quick-actions`
- `src/services/program_setup.py` — defaults, sanitization, limits, and applying setup changes
- `src/agent/tools/program_setup_tool.py`, `src/agent/program_review.py`, `src/api/routes/program_setup_review.py` — self-tuning
- `web/src/components/QuickActionsReview.ts` — the Review view
- `web/src/core/quick-actions.ts` — composition, mount/visibility, composer mode, slash menu, send, editor glue
- `web/src/components/QuickActionsBar.ts`, `QuickActionComposer.ts`, `QuickActionsSlashMenu.ts`, `QuickActionsEditor.ts`
- `web/src/styles/components/quick-actions.css`

### Send path

`core/messaging.ts` exposes `registerComposerHook({ transform, onConsumed })`. Quick actions
register it once at init: `sendMessage()` runs the raw textarea text through `transform`
(composer mode turns the note into the full message and marks it a `quick_action`
[action](deep-research-data.md#action-messages), so the chat shows a row with the
action's name and not the saved prompt) and calls `onConsumed` after the
input is cleared (composer mode exits). Messaging never imports quick-actions, so there is
no cycle. `MessageInput.setComposerHasExternalContent()` keeps Send enabled while the note
is empty in composer mode.

### Behavior notes

- Mobile: the chip row is visible only while the composer is empty and nothing is
  streaming; it is also hidden during composer mode and while the slash menu is open.
- The chip row is part of `.input-container`, so `composer-height.ts` measures it as part
  of the pill with no special case. Visibility toggles via `.hidden` (never animated height).
- Safe areas: the editor header/body pad for `env(safe-area-inset-top/bottom)`; the page
  declares `viewport-fit=cover`.

### Testing

- `tests/unit/test_program_quick_actions.py`, `tests/integration/test_routes_program_quick_actions.py`
- `web/tests/unit/quick-actions*.test.ts`, `web/tests/component/QuickAction*.test.ts`
- `web/tests/e2e/quick-actions.spec.ts`, `web/tests/visual/quick-actions.visual.ts`
