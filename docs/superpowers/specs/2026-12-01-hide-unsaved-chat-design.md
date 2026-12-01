# Hide the unsaved new chat from the sidebar - design

**Intent.** New Chat should land on a neutral "no active chat" home state:
the greeting and composer, with no highlighted sidebar row. A chat earns a
row only once its first message saves it.

**Goals.** The unsaved `temp-…` chat is not listed or highlighted in the
sidebar; it appears the moment the first send persists it.
**Non-goals.** Logo-click or Escape "go home" gestures; hiding saved-but-empty
chats (e.g. after a failed send); a startup "open on home" setting.
**Anti-goals.** Breaking drafts, anonymous mode, archive/trash or sync, which
all key off the temp chat being in the store.

## Approaches

1. **Filter at render (picked).** Leave the store as is; `renderConversationsList`
   in `web/src/components/Sidebar.ts` drops `isTempConversation` rows before
   building groups, and the "No conversations yet" check counts saved chats only.
   Smallest change, nothing else moves.
2. **Keep temp chats out of the store.** Cleaner model, but ~15 call sites
   (drafts, anonymous mode, header, archive, trash, sync) rely on the temp
   chat being in `conversations`; much more risk for no visible gain.

## Behaviour

- `persistTempConversation` saves the chat at send start, so the row appears
  immediately on send, not after the reply.
- A draft typed in the unsaved chat has no row; New Chat returns to it
  (the empty chat is reused).

## Testing

Failing unit test first (sidebar hides the temp chat, shows it once saved),
then an E2E check: after New Chat no row is active; after the first send a row
appears and is active. Desktop and mobile.

## Ships with

A What's new announcement (Czech + English). No instrumentation: no tunable,
no cost.
