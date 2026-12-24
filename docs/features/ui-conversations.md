# Conversations

Renaming, deleting and restoring conversations in the sidebar. Part of
[UI Features](ui-features.md).

## Conversation Management

The sidebar lists the conversations; each row's More menu holds its actions.

### New Chat is the home state

Dec 1 2026. New Chat opens an unsaved `temp-…` chat that stays in the store
(drafts, anonymous mode and the header key off it) but gets **no sidebar
row**: `renderConversationsList` in
[Sidebar.ts](../../web/src/components/Sidebar.ts) filters temp chats out, so
the greeting with no highlighted row is the "no active chat" state. The row
appears the moment the first send persists the chat
(`persistTempConversation`, before the reply streams). The project page's
chat list hides a project's unsaved chat the same way (`projectChats` in
[projects.ts](../../web/src/core/projects.ts)). A draft typed there has no
row; New Chat brings it back: `findReusableEmptyConversation` reuses the
empty chat in the same place (the main list, or that project's New Chat),
preferring the unsaved chat over a saved empty one (a failed send synced
from another device). On a project page, New Chat also carries the text typed
in the page's composer (its `project:<id>` draft slot) into the project chat it
opens, replacing that chat's own draft (`carryProjectDraft` in
[conversation.ts](../../web/src/core/conversation.ts); Dec 2026, see
[projects.md](projects.md)). New Chat on the home state still closes the mobile
sidebar. The loading skeleton ignores the unsaved chat. Tests:
`sidebar-unsaved-chat.test.ts`, `new-chat-dedupe.test.ts`,
`projects.test.ts`, `new-chat-home.spec.ts`, `projects.spec.ts`.

### Rename

- **Desktop**: Hover over a conversation, open More, choose Rename
- **Mobile**: Swipe left on a conversation, tap More, choose Rename
- Opens a prompt modal with the current title pre-filled
- Updates both the sidebar title and the chat header title (if viewing that conversation)
- Shows a success toast on completion
- Empty names are rejected (modal closes without changes)

### Delete

- **Desktop**: Hover over a conversation, open More, choose Move to trash
- **Mobile**: Swipe left on a conversation, tap Delete
- Deleting moves the conversation to the [trash](#trash): the confirm modal asks "Move chat
  to trash?" and says until which day it can be restored, and a "Moved to trash." toast offers **Undo**
- Cost data is intentionally preserved after deletion for accurate reporting

### Export as Markdown

Nov 14 2026. `GET /api/conversations/<id>/export` returns the whole
conversation as a `text/markdown` attachment
([conversation_export.py](../../src/api/helpers/conversation_export.py)): the
title, an "Exported from Moneypenny" line, then one block per message - **You**
or **Moneypenny**, the local time, the content as written (it is already
Markdown, so code blocks and tables survive), and attachments, artifacts and
sources by name. An empty reply placeholder is left out. The file is named
after the title: `filename*` in UTF-8 keeps a Czech title, `filename` is an
ASCII slug fallback. The client (`exportConversation` in
[file-actions.ts](../../web/src/core/file-actions.ts)) saves it with the same
`saveBlob` as attachments - the share sheet in the installed iPhone app, a
download elsewhere. Entry point: "Export as Markdown" in the chat's More menu
(its sidebar row and its header). A brand-new chat shows its header actions only once reopened
(existing behaviour). Each export logs `Conversation exported` with the
message count. Tests: `test_conversation_export.py`,
`test_routes_conversation_export.py`, `conversation-export.spec.ts`.

### Bulk delete

Clearing out many chats at once, without a confirm per chat (they stay restorable in the
[trash](#trash)).

- **Entering**: user menu → **Select chats**. The sidebar header and footer give way to a
  selection bar (**Cancel** · "N selected" · **Select all**) and a **Move N to trash** button;
  the nav entries, search box, hover actions and swipe are hidden while selecting.
- **Picking**: tapping or clicking a row ticks it instead of opening it.
- **Select all** selects every unpinned chat in the main list, including pages not loaded yet,
  resolved server-side. Unticking a row excludes it; a pinned chat counts only when ticked by
  hand. The count is the list's `total_count` minus loaded pinned chats (all pinned chats load
  up front), minus exclusions. Chats created after **Select all** was pressed (on another
  device) are never swept up: the request carries `created_before`.
- **Deleting**: no confirm. The button reads "Moving…" while the one request runs; once the
  server confirms, the rows leave, selection mode closes, and a "Moved N chats to trash." toast
  offers one **Undo** for the batch (restored in chunks of `CONVERSATIONS_BULK_MAX_IDS`; chats
  from unloaded pages come back through sync). On failure nothing is removed and the selection
  stays for a retry.
- **Exiting**: Cancel, Escape, or a completed delete.
- Code: selection state in [selection.ts](../../web/src/state/slices/selection.ts), UI in
  [SidebarSelection.ts](../../web/src/components/SidebarSelection.ts), actions
  `bulkDeleteConversations` ([conversation-actions.ts](../../web/src/core/conversation-actions.ts))
  and `restoreConversations` ([core/trash.ts](../../web/src/core/trash.ts)).

### Trash

Regular chats are soft-deleted: `DELETE /api/conversations/<id>` sets `conversations.deleted_at`
([migration 0056](../../migrations/0056_add_conversation_trash.py)) and returns `{"status": "trashed"}`.
The conversation stays restorable for `TRASH_RETENTION_DAYS` (default 14), then is purged for good.

**Bypasses the trash**: agent, planner, sports and language conversations are still hard-deleted
(`{"status": "deleted"}`); they are owned by their feature, not the chat list.

**Hidden everywhere**: every user-facing query filters `deleted_at IS NULL` - the list, pinned and archived
lists, `get_conversation`, rename/archive/pin, [sync](sync.md#delete-detection),
[full-text search](search.md) and semantic recall (`get_message_rows_for_ids`). The search index is left
alone on trash/restore (search filters at query time), so restore needs no reindex.

**Database** - `ConversationTrashMixin` in [conversation_trash.py](../../src/db/models/conversation_trash.py):

| Method | Behavior |
|--------|----------|
| `trash_conversation()` | Idempotent; a retried delete keeps the original `deleted_at` |
| `restore_conversation()` | Idempotent; `archived`/`pinned` untouched, so an archived chat returns to the archive |
| `list_trashed_conversations_paginated()` | Most recently deleted first, cursor-paginated |
| `delete_trashed_conversation()` / `empty_trash()` | Permanent delete of one / all trashed rows (rows, then blobs); `empty_trash` and the purge delete in chunks of 25 per transaction (one commit per chat, plus full search-index scans before [migration 0067](search.md#trigger-based-sync), made a 1000-chat trash take minutes; now ~6 s) |
| `purge_trashed_conversations(retention_days)` | Deletes rows trashed longer ago than the retention window |
| `trash_conversations()` / `trash_all_conversations()` / `restore_conversations()` | [Bulk delete](#bulk-delete): one `BEGIN IMMEDIATE` transaction each, return the ids changed; only regular chats (not agent / planner / sports / language) |

**API** - [conversation_trash.py](../../src/api/routes/conversation_trash.py), on the shared `Conversations` blueprint:

| Route | Purpose |
|-------|---------|
| `GET /api/conversations/trash` | Paginated list; items carry `deleted_at` and a server-computed `purge_at` |
| `POST /api/conversations/<id>/restore` | Restore (404 if not in the trash) |
| `DELETE /api/conversations/<id>/permanent` | Delete one trashed conversation forever |
| `DELETE /api/conversations/trash` | Empty the trash; returns `{"deleted": n}` |
| `POST /api/conversations/bulk-trash` | Bulk delete: `{"ids": [...]}`, or `{"all": true, "exclude_ids": [...], "ids": [...], "created_before": ts}`; returns `{"trashed_ids": [...]}` |
| `POST /api/conversations/bulk-restore` | Undo of a bulk delete: `{"ids": [...]}`; returns `{"restored_ids": [...]}` |

**Purge**: the daily file-cleanup sweep (`cleanup_expired_files()` in
[file_retention.py](../../src/services/file_retention.py)) also calls `purge_trashed_conversations()`, reported
as `conversations_purged`. A hard delete (a chat, the purge, a standing chat, a program) also drops the chat's kv state -
compaction summary, memory-review cursor, stop/steering flags, lost-turn note - through the
`conversations_kv_delete` trigger (migration 0102, Nov 18 2026: 187 of 262 compaction summaries in
production belonged to deleted chats; 0111 added `filtered_messages`, the safety-filter note); trashed chats keep it, so a restore resumes where it was. A new
namespace keyed by conversation id must join the trigger (a new migration; `test_kv_store.py` checks the
owners). It runs on a timer in production and via the dev scheduler locally - see
[Scheduled Jobs](../architecture/scheduled-jobs.md).

```bash
TRASH_RETENTION_DAYS=14   # days a deleted conversation stays restorable
CONVERSATIONS_BULK_MAX_IDS=500   # most ids one bulk trash / restore request may carry
```

**Frontend**: the user menu has a **Trash** entry with a count (hidden while the trash is empty); it opens a sidebar full-view like the archive
(`#/trash` deep link) with per-row Restore / Delete forever, "N days left" labels, and Empty trash
(disabled, reading "Emptying…", while the request runs - repeated taps used to start a purge each).
State lives in the trash slice ([trash.ts](../../web/src/state/slices/trash.ts)), actions in
[core/trash.ts](../../web/src/core/trash.ts), rendering in [TrashView.ts](../../web/src/components/TrashView.ts).

Pitfalls:

- **Trash rows carry `data-trash-id`, not `data-conv-id`**, so the sidebar's click delegation can't open them.
- **Menu badges refresh before the early returns**: `renderConversationsList()` calls `renderArchiveEntry()` /
  `renderTrashEntry()` before its empty/loading early returns. They used to run at the end, so a render that
  hit an early return (e.g. deleting the last chat) left a stale count.
- **Locally trashed rows have an estimated `purge_at`** (now + the frontend `TRASH_RETENTION_DAYS` in
  [config.ts](../../web/src/config.ts)); `navigateToTrash()` always reloads to get the server's value.
- **Web and server retention are separate settings**: the confirm-dialog text uses the frontend constant,
  so change both if you change `TRASH_RETENTION_DAYS`.

### Key Files

- [Sidebar.ts](../../web/src/components/Sidebar.ts) - The list: projects, groups, loading more; [SidebarRows.ts](../../web/src/components/SidebarRows.ts) - its rows and their actions; [ArchiveView.ts](../../web/src/components/ArchiveView.ts) - the archive
- [conversation-actions.ts](../../web/src/core/conversation-actions.ts) - `renameConversation()`, `deleteConversation()` (trash + Undo)
- [core/trash.ts](../../web/src/core/trash.ts), [TrashView.ts](../../web/src/components/TrashView.ts) - Trash actions and view
- [Modal.ts](../../web/src/components/Modal.ts) - `showPrompt()` and `showConfirm()` dialogs

### Testing

- Backend: [test_db_conversation_trash.py](../../tests/integration/test_db_conversation_trash.py),
  [test_routes_conversation_trash.py](../../tests/integration/test_routes_conversation_trash.py),
  purge in [test_file_retention.py](../../tests/unit/test_file_retention.py)
- Frontend: [trash-actions.test.ts](../../web/tests/unit/trash-actions.test.ts),
  [TrashView.test.ts](../../web/tests/component/TrashView.test.ts); E2E trash flows in
  [conversation.spec.ts](../../web/tests/e2e/conversation.spec.ts) and [mobile.spec.ts](../../web/tests/e2e/mobile.spec.ts)
