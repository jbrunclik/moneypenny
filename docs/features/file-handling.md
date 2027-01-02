# File Handling

Files users attach (paste, compression, upload progress, thumbnails, video) and how the agent reads them back (`retrieve_file`), plus copy-to-clipboard. Files the agent produces are covered in [Image Generation](image-generation.md) and [Code Execution Sandbox](code-execution.md).

## File Retrieval Tool

The `retrieve_file` tool allows the LLM to access any file from the conversation history using IDs from history metadata.

**Tool signature:**
```python
retrieve_file(
    message_id: str,      # Message ID from history metadata (required)
    file_index: int = 0,  # File index within the message
) -> str | list[dict]
```

**File IDs in history metadata:**
Each user message with files includes a `files` array in its metadata:
```json
{"files": [{"name": "photo.jpg", "type": "image", "id": "msg-abc123:0"}]}
```
The `id` format is `"message_id:file_index"` which maps directly to the tool parameters.

**Use cases:**
- Analyze or describe an image from earlier in the conversation
- Compare multiple uploaded files across messages
- Use a historical image as a reference for image generation
- Re-read a document that was uploaded earlier

**Size handling** (everything returned is resent inline on each later model call in the turn, and Gemini's inline request limit is ~20 MB):
- Images are downscaled to `IMAGE_REFERENCE_MAX_EDGE_PX` (2048) before being returned inline.
- Videos always go through the Gemini Files API (`media` block with `file_uri`). Images and PDFs above `GEMINI_INLINE_FILE_MAX_BYTES` (8 MB) do too, since a 20 MB PDF upload is ~27 MB as base64.
- PDFs are always sent whole, on OpenAI too, where a page is ~3,100 input tokens (an 87-page saved document: ~270k tokens a read, $3-7 a turn on Astra in December 2026). Intentional: do not cut them to save cost (Jiri, Jan 2 2027).
- Text files are truncated to `RETRIEVE_FILE_TEXT_MAX_CHARS` (200k chars, ~50k tokens), with a note giving the full length.
- Other binary files return metadata only; base64 text is unreadable to the model and costs tokens in proportion to its size.
- Known gap: files attached to the *current* message are still sent inline at full size (`src/agent/message_content.py`), so many large uploads in one message can still exceed the limit.

The builder is `build_file_content` in [file_retrieval.py](../../src/agent/tools/file_retrieval.py), shared with `open_document` ([saved documents](memory-and-context.md#saved-documents-document-memory)). It takes a `file_id` that keys the Gemini Files API URI cache and names the file in Office text: `<message_id>:<index>` for attachments, `doc:<id>` for saved documents.

**Security:**
- Verifies message belongs to the current conversation
- Verifies conversation belongs to the current user
- Returns error for unauthorized access attempts

## Downloading Files

`downloadFile` and `openFileInNewTab` in [file-actions.ts](../../web/src/core/file-actions.ts) fetch the file as a blob. Desktop gets an `<a download>` click (or a new tab for previews).

**Pitfall - the installed iPhone app (Oct 2026):** it has no download manager, so `<a download>` on a blob URL does nothing, and `window.open(blob)` opens an in-app browser that can't read the app's blob URLs (a blank sheet). Touch devices that can share files (`pointer: coarse` + `navigator.canShare({files})`) therefore get the share sheet ("Save to Files"), and in the installed app a non-PDF file-name tap does the same (PDFs use the inline viewer). iOS only opens the sheet within a tap; when the fetch outlasts that window `navigator.share` throws `NotAllowedError` and an info toast offers **Save** for a fresh tap. `AbortError` (user cancelled) is silent. Tests: [file-download-share.test.ts](../../web/tests/unit/file-download-share.test.ts).

## Clipboard Paste

Users can paste screenshots directly from the clipboard into the message input (Cmd+V / Ctrl+V). Rich text (a web page, a Google Doc, an email) is pasted as markdown.

### How it works

1. A `paste` event listener on the textarea detects clipboard content
2. If clipboard contains image files, they're extracted and processed
3. Images are renamed with timestamp-based names (`screenshot-YYYY-MM-DDTHH-MM-SS.png`)
4. Uses the existing `addFilesToPending()` flow for validation and preview
5. Without images, clipboard HTML with formatting is converted to markdown (see [Rich text as markdown](#rich-text-as-markdown)); anything else is pasted normally by the browser

### Supported Formats

- PNG, JPEG, GIF, WebP images
- Works with screenshots (Cmd+Shift+4 on Mac, PrtScn on Windows)
- Works with copied images from other applications

### Implementation Details

- `handlePaste()` in [MessageInput.ts](../../web/src/components/MessageInput.ts) handles the paste event
- Only images are processed as files; non-image files are passed through
- `preventDefault()` is only called when images are present or rich text is converted (plain text paste is never intercepted)
- `addFilesToPending()` in [FileUpload.ts](../../web/src/components/FileUpload.ts) handles validation and base64 conversion

### Rich text as markdown

`pasteRichTextAsMarkdown()` in [MessageInput.ts](../../web/src/components/MessageInput.ts) reads the clipboard's `text/html` and converts it with `htmlToMarkdown()` ([html-to-markdown.ts](../../web/src/utils/html-to-markdown.ts)):

- Keeps headings, bold/italic (tags, or Google Docs' `font-weight` / `font-style` styles), links, lists, tables, quotes and code.
- Returns `null` for HTML without any of that formatting (code editors and plain copies put span/div soup on the clipboard); the browser's plain-text paste then runs as before.
- The markdown is inserted at the cursor with `document.execCommand('insertText')` so the paste stays on the undo stack; where that is unavailable it falls back to `setRangeText()` plus a synthetic `input` event.
- The HTML is parsed with `DOMParser` (never runs scripts) and nothing is ever inserted as HTML.

### Key Files

- [MessageInput.ts](../../web/src/components/MessageInput.ts) - `handlePaste()`, `pasteRichTextAsMarkdown()`
- [html-to-markdown.ts](../../web/src/utils/html-to-markdown.ts) - `htmlToMarkdown()`
- [FileUpload.ts](../../web/src/components/FileUpload.ts) - `addFilesToPending()` for file processing

### Testing

- Unit tests: `handlePaste` describe block in [message-input.test.ts](../../web/tests/unit/message-input.test.ts)
- E2E tests: "Chat - Clipboard Paste" describe block in [clipboard.spec.ts](../../web/tests/e2e/chat/clipboard.spec.ts)
- Rich text: [html-to-markdown.test.ts](../../web/tests/unit/html-to-markdown.test.ts) (conversion) and [paste-markdown.spec.ts](../../web/tests/e2e/paste-markdown.spec.ts) (real-browser paste)

## Client-side Image Compression

Images are downscaled and re-encoded at **attach time** (Aug 2026) in [image-compression.ts](../../web/src/utils/image-compression.ts), wired into `addFilesToPending` in [FileUpload.ts](../../web/src/components/FileUpload.ts) — full-resolution phone photos (4–8MB) become a few hundred KB before hitting the server, the blob store, and the LLM.

- Long edge capped at `IMAGE_COMPRESSION_MAX_EDGE_PX` (2048px), JPEG re-encode at `IMAGE_COMPRESSION_JPEG_QUALITY` (0.85). PNG stays PNG when transparency is detected (sampled alpha scan); GIF (animation) and SVG are skipped; files under `IMAGE_COMPRESSION_MIN_BYTES` are sent as-is.
- **Fail-open**: any decode/encode failure (e.g. HEIC in Chrome, where `createImageBitmap` can't decode it) silently sends the original file.
- The compressed version is used only when it saves ≥ `IMAGE_COMPRESSION_MIN_SAVINGS_RATIO` (10%); JPEG re-encodes get a matching `.jpg` filename.
- Compression runs **before** the size-limit check, so an oversized photo that compresses under the limit is accepted.
- Videos are not compressed: they upload unmodified.
- Tests: [image-compression.test.ts](../../web/tests/unit/image-compression.test.ts) (decision logic + jsdom fallback), "Client-side Image Compression" in [attachments.spec.ts](../../web/tests/e2e/chat/attachments.spec.ts) (real-browser end-to-end via request-body inspection).

## Upload Progress

When sending messages with file attachments, upload progress renders as a conic-gradient ring inside the send/stop button. It deliberately does NOT render as an element in the input area's document flow: an earlier strip-above-the-input implementation grew/shrank the input area when it appeared and disappeared, visibly jumping the whole layout twice per send on mobile.

### How it works

1. When files are attached and the user clicks send, `showUploadProgress()` is called
2. In batch mode: Uses XMLHttpRequest with `upload.onprogress` to track actual upload progress (0-100%), shown as a determinate ring sweep
3. In streaming mode: `showUploadProgress(true)` shows the indeterminate spin. The upload itself is XHR here too, for its timeout (below)
4. At 100% the ring switches to the indeterminate spin (`.processing`) while the server processes the upload
5. `hideUploadProgress()` is called in the finally block to ensure cleanup

### Upload timeouts

A streaming send with files goes through `uploadForStream()` in [api/upload-stream.ts](../../web/src/api/upload-stream.ts), not `fetch`: it fails when the upload makes no progress for `API_UPLOAD_STALL_TIMEOUT_MS`, and gives the server `API_CHAT_CONNECT_TIMEOUT_MS` to answer once the files are up. `fetch` can't tell a slow upload from a dead connection, so until Dec 27 2026 its 30 s connect timer cut off every upload that took longer. The two failures have their own messages in the browser errors: "The upload stopped moving" and "Request timed out before streaming started". Batch sends keep one 5-minute limit.

### UI Behavior

- Ring renders inside the button bounds (`::after` with a mask that punches out the center) - zero layout shift when the upload state toggles
- Button classes: `.uploading` (ring visible, driven by the `--progress` custom property) and `.processing` (indeterminate spin)
- Progress is announced via the button's `aria-label` ("Uploading 75%", "Processing upload")
- The stop icon stays visible inside the ring (uploads remain cancellable); the `stop-pulse` animation is suppressed while uploading
- `--progress` is registered via `@property` so the sweep animates smoothly between updates (snaps in browsers without support)

### Implementation Details

- `requestWithProgress<T>()` in [api/http.ts](../../web/src/api/http.ts) wraps XHR for upload progress tracking
- `chat.sendBatch()` accepts optional `onUploadProgress` callback, uses XHR when files are present
- `showUploadProgress(indeterminate?)`, `hideUploadProgress()`, `updateUploadProgress()` in [MessageInput.ts](../../web/src/components/MessageInput.ts)
- `uploadProgress` state in Zustand store (not currently used for display, but available for future use)
- CSS styles in [buttons.css](../../web/src/styles/components/buttons.css) ("Upload Progress Ring" section)

### Key Files

- [api/http.ts](../../web/src/api/http.ts) - `requestWithProgress()` XHR wrapper (batch)
- [api/upload-stream.ts](../../web/src/api/upload-stream.ts) - `uploadForStream()` XHR with a streamed response
- [MessageInput.ts](../../web/src/components/MessageInput.ts) - Progress UI functions
- [batch-send.ts](../../web/src/core/batch-send.ts) / [stream-send.ts](../../web/src/core/stream-send.ts) - Integration in `sendBatchMessage()` and `sendStreamingMessage()`
- [buttons.css](../../web/src/styles/components/buttons.css) - `.uploading` / `.processing` ring styles

### Testing

- Unit tests: [stream-upload.test.ts](../../web/tests/unit/stream-upload.test.ts) (timeouts), "Upload Progress UI Functions" describe block in [message-input.test.ts](../../web/tests/unit/message-input.test.ts)
- E2E tests: "Chat - Upload Progress" describe block in [attachments.spec.ts](../../web/tests/e2e/chat/attachments.spec.ts)

## Background Thumbnail Generation

Thumbnails are generated in background threads to avoid blocking chat requests.

### How it works

1. User uploads image with message
2. `mark_files_for_thumbnail_generation()` checks each image:
   - Small images (<100KB): Original data used as thumbnail, status set to "ready"
   - Large images: Status set to "pending"
3. Message saved to database with file statuses
4. `queue_pending_thumbnails()` queues background generation for pending files
5. ThreadPoolExecutor (2 workers) generates thumbnails asynchronously
6. Thumbnail saved to blob store (see [Database](../architecture/database.md#blob-storage) section)
7. Frontend polls `/api/messages/<id>/files/<idx>/thumbnail`:
   - Returns 200 with thumbnail data when ready
   - Returns 202 with `{"status": "pending"}` when still generating
   - Falls back to full image if generation failed

### Server Death Recovery

If the server dies while generating thumbnails, pending thumbnails would be stuck forever. The system handles this with lazy recovery:
- When thumbnail endpoint receives a request for a "pending" thumbnail older than 60 seconds, it regenerates synchronously
- This one-time cost recovers the thumbnail without needing a startup job

### Configuration

- `THUMBNAIL_SKIP_THRESHOLD_BYTES`: Skip thumbnails for images under this size (default: 100KB)
- `THUMBNAIL_WORKER_THREADS`: Number of background workers (default: 2)
- `THUMBNAIL_RESAMPLING`: BILINEAR (fast) or LANCZOS (quality) (default: BILINEAR)
- `THUMBNAIL_STALE_THRESHOLD_SECONDS`: Recovery threshold for stuck thumbnails (default: 60s)

### User Uploads vs Tool-Generated Images

- **User uploads**: Use background generation (`mark_files_for_thumbnail_generation()` → `queue_pending_thumbnails()`)
- **Tool-generated images**: Use synchronous generation via `process_image_files_sync()` since the LLM response is already complete

### Key Files

- [background_thumbnails.py](../../src/services/background_thumbnails.py) - ThreadPoolExecutor, queue functions, `generate_and_save_thumbnail()` shared helper
- [images.py](../../src/utils/images.py) - `generate_thumbnail()`, `process_image_files_sync()` for tool outputs
- [routes/files.py](../../src/api/routes/files.py) - Thumbnail endpoint with 202 response and stale recovery
- [api/files.ts](../../web/src/api/files.ts) - `fetchThumbnail()` with polling and exponential backoff
- [config.ts](../../web/src/config.ts) - Frontend polling configuration

### Testing

- Unit tests: [test_background_thumbnails.py](../../tests/unit/test_background_thumbnails.py)
- Integration tests: [test_routes_thumbnails.py](../../tests/integration/test_routes_thumbnails.py)

## Copy to Clipboard

The app provides copy-to-clipboard functionality at two levels. (User-facing summary: [Message Content](ui-messages.md#copy-to-clipboard).)

### Features

1. **Message-level copy**: Copy button in message actions copies the entire message content
2. **Inline copy**: Individual copy buttons on code blocks and tables

### Rich Text Support

- Copies both HTML and plain text formats using the Clipboard API
- When pasted into rich text editors (Word, Google Docs, etc.), formatting is preserved
- Tables are copied as HTML tables (preserves structure when pasted)
- Code blocks are copied as plain text (no syntax highlighting in clipboard)
- Plain text fallback for applications that don't support rich text

### Message-Level Copy Behavior

- Excludes file attachments, thinking/tool traces, inline copy buttons, and language labels
- Available on both user and assistant messages
- Shows checkmark feedback for 2 seconds after successful copy

### Inline Copy Buttons

- Code blocks: Shows language label (e.g., "python") in top-left corner
- Tables: Wrapped in a bordered container for visual distinction
- A labelled button ("Copy code", "Copy table") at the top right of each block

### Implementation Details

- `copyWithRichText()` in [file-actions.ts](../../web/src/core/file-actions.ts) handles dual-format clipboard writing
- `tableToPlainText()` converts tables to tab-separated values for plain text
- Uses `ClipboardItem` API with fallback to `writeText()` for older browsers
- Markdown renderer in [markdown.ts](../../web/src/utils/markdown.ts) wraps code/tables in `.copyable-content` containers

### Key Files

- [markdown.ts](../../web/src/utils/markdown.ts) - Custom renderers for code blocks and tables with copy button injection
- [file-actions.ts](../../web/src/core/file-actions.ts) - `copyMessageContent()`, `copyInlineContent()`, `copyWithRichText()`
- [markdown.css](../../web/src/styles/components/markdown.css) - `.copyable-content`, `.inline-copy-btn`, `.code-language` styles

### Testing

- E2E tests: "Chat - Copy to Clipboard" describe block in [clipboard.spec.ts](../../web/tests/e2e/chat/clipboard.spec.ts)

## Video Uploads

Users can upload short videos (iPhone/Android camera or library) and consult the AI about their content.

### How it works

1. **Upload**: `video/mp4`, `video/quicktime`, `video/webm` up to 100MB (`MAX_VIDEO_FILE_SIZE_BYTES`) ride the normal base64 chat request; the file input's `accept` offers camera capture on mobile. Magic-byte validation has a container-signature fallback (`ftyp`/EBML) because some libmagic builds detect video only via `from_file`, not `from_buffer`. Validation decodes only what it checks (Nov 19 2026): the size comes from the base64 length (`decoded_size()`; an oversized upload is refused without decoding) and the magic-bytes check reads the first 1 MiB (`MAGIC_PREFIX_BYTES`, all libmagic itself reads); the stored metadata's size comes from the length too, so a send decodes the file twice (blob store, Gemini upload) instead of four times.
2. **Gemini Files API bridge**: Gemini's inline request limit is ~20MB, so videos are uploaded to the Files API before the agent runs (`attach_gemini_file_uris()` in [gemini_files.py](../../src/agent/gemini_files.py), called when the user message is saved), polled to `ACTIVE`, and sent as `{"type": "media", "file_uri", "mime_type"}` blocks. The `file_uri` (48h lifetime) is cached in `kv_store` under user `_system`, namespace `gemini_files`, key `message_id:file_index`, TTL 47h. The daily retention sweep drops entries older than 48 h (Gemini has deleted the file; `gemini_uris_expired`), so a message never purged does not keep a dead link.
3. **Follow-up turns**: the video is attached only on its upload turn. History carries metadata only (`"type": "video"` + `retrieve_file` id); the system prompt tells the model to call `retrieve_file`, which reuses the cached URI or re-uploads from blob storage.
4. **Upload failure**: `attach_gemini_file_uris` never raises — the message content gets a text notice instead so the model can tell the user.

### File Retention

Attachments are not permanent storage: **videos are kept 7 days, images and all other files 30 days** (`VIDEO_RETENTION_DAYS` / `IMAGE_RETENTION_DAYS` / `FILE_RETENTION_DAYS`). Implemented in [file_retention.py](../../src/services/file_retention.py):

- **Production**: a daily systemd timer runs [scripts/cleanup_files.py](../../scripts/cleanup_files.py) (installed by `make deploy`), consistent with the other scheduled jobs - see [Scheduled Jobs](../architecture/scheduled-jobs.md).
- **Development**: the dev scheduler loop calls `run_file_cleanup_if_due()` (at most one sweep per day, tracked via a `kv_store` stamp under `_system`/`file_cleanup`).
- The sweep deletes full-size blobs and stale Gemini URI cache entries, and purges conversations trashed more than `TRASH_RETENTION_DAYS` ago (see [Trash](ui-conversations.md#trash)). **Thumbnails are kept** so old conversations still render a placeholder. Runs are idempotent.
- **A window below one day is refused** (Dec 18 2026): 0 or a negative value would make everything expired at once. Startup lists it as a config error (`Config.retention_errors()`, which also covers `TRASH_RETENTION_DAYS` and the memory and document soft-delete windows), the sweep raises before touching anything, and every purge refuses it again (`purge_cutoff` in [timestamps.py](../../src/db/models/timestamps.py)).
- Expiry is *age-derived* everywhere, so behavior is correct even before the sweep runs: history metadata marks files `"expired": true`, `retrieve_file` returns a clear "cleaned up" error, and the file endpoint returns **410 Gone** (`ErrorCode.GONE`).
- [Saved documents](memory-and-context.md#saved-documents-document-memory) are copies under `doc/<id>` in the blob store, outside this sweep; they expire only by their own end date.

### Playback

JWT is header-only, so a bare `<video src>` cannot authenticate. Sent videos render as tap-to-load players ([attachments.ts](../../web/src/components/messages/attachments.ts)): an authenticated fetch loads the blob and plays it via an object URL, registered with its message (`trackBlobUrl`, like fetched thumbnails) so leaving the conversation revokes it - a played 100 MB video otherwise stayed in memory until the page closed (Nov 19 2026; voice memos the same); a 410 renders an "expired" chip. Just-uploaded videos play directly from their local preview URL.

**Pitfall - blob playback (Oct 2026):** both paths play from `blob:` URLs, so the production CSP needs `media-src 'self' blob:` (`default-src 'self'` alone blocks them; dev mode sends no CSP, so it only breaks in production). And sending must not revoke the pending files' preview URLs (`clearPendingFiles`): `<img>` resolves its blob at once, but `<video>` loads asynchronously and found a dead URL - an empty 0:00 player. The E2E video test asserts the player reaches `HAVE_METADATA`.

### Configuration

```bash
MAX_VIDEO_FILE_SIZE_BYTES=104857600   # 100 MB
VIDEO_RETENTION_DAYS=7
IMAGE_RETENTION_DAYS=30
FILE_RETENTION_DAYS=30
```

### Key Files

- [gemini_files.py](../../src/agent/gemini_files.py) - Files API bridge + kv URI cache
- [gemini_file_cache.py](../../src/services/gemini_file_cache.py) - kv layout of the URI cache; its deletion is used by the retention sweep
- [file_retention.py](../../src/services/file_retention.py) - retention policy + sweep; [cleanup_files.py](../../scripts/cleanup_files.py) runs it on a timer
- [file_retrieval.py](../../src/agent/tools/file_retrieval.py) - video branch + expiry errors
- [message_content.py](../../src/agent/message_content.py) - `build_message_content()` media blocks
- [chat_turn.py](../../src/api/helpers/chat_turn.py) - `attach_gemini_file_uris()` call site (user message save, both chat modes)
- [routes/files.py](../../src/api/routes/files.py) - 410 Gone gate
- [attachments.ts](../../web/src/components/messages/attachments.ts) - tap-to-load player

### Testing

- Unit: [test_gemini_files.py](../../tests/unit/test_gemini_files.py), [test_file_retention.py](../../tests/unit/test_file_retention.py), video classes in [test_files.py](../../tests/unit/test_files.py), [test_file_retrieval.py](../../tests/unit/test_file_retrieval.py), [test_history.py](../../tests/unit/test_history.py)
- Integration: video/410 classes in [test_routes_chat.py](../../tests/integration/test_routes_chat.py), [test_routes_files.py](../../tests/integration/test_routes_files.py)
- E2E: "Chat - Video Upload" in [attachments.spec.ts](../../web/tests/e2e/chat/attachments.spec.ts); real ffmpeg-generated fixtures in [tests/fixtures/](../../tests/fixtures/)

## See Also

- [Image Generation](image-generation.md) - `generate_image`, image-to-image editing
- [Code Execution Sandbox](code-execution.md) - `execute_code` and its output files
- [API Design](../architecture/api-design.md#two-phase-file-validation) - file validation, magic bytes
- [Database](../architecture/database.md#blob-storage) - Blob storage for files and thumbnails
- [Composer](ui-composer.md) - Input toolbar, file upload UI

## Audio and Office Uploads (Nov 16 2026)

**Audio.** `audio/mpeg`, `audio/mp4`, `audio/x-m4a` (iPhone voice memos), `audio/wav`/`audio/x-wav`, `audio/ogg`, `audio/flac`, `audio/aac` and `audio/webm` (Chrome's recordings; libmagic names the container, `video/webm`), under the ordinary `MAX_FILE_SIZE_BYTES` (20 MB, about 40 minutes of a voice memo) and `FILE_RETENTION_DAYS`. They take the video path: `attach_gemini_file_uris` and `retrieve_file` upload them to the Gemini Files API (`is_media_mime` in [files.py](../../src/utils/files.py)) and send a `media` block. `gemini_mime_type` renames the browsers' `audio/x-m4a` and `audio/x-wav` to `audio/mp4` and `audio/wav` for Gemini. Magic aliases accept what older libmagic builds say for m4a (`video/mp4`). In the chat an audio file is a document chip with a play disc: a tap fetches it through the API client (the JWT rides a header, as for videos) and plays it in place (`renderAudioAttachment` in [attachments.ts](../../web/src/components/messages/attachments.ts)); the player keeps a 260 px minimum, below which Chrome drops its play button.

**Office.** docx, xlsx and pptx are zip containers Gemini cannot read, so the model gets their text ([office_text.py](../../src/utils/office_text.py)):
- **Word:** headings as `#` lines, paragraphs, and tables as `| a | b |` rows in reading order.
- **Excel:** `## Sheet: name`, then one row per line with cached values. A workbook without `xl/calcChain.xml` was never computed (a script wrote it), so an empty cell with a formula shows the formula; with one (Excel computed it), an empty value is the formula's real result and stays empty.
- **PowerPoint:** `## Slide n`, each shape's text, tables, and `Notes:`.

Layout, charts and images are lost; the original still goes to the sandbox (`execute_code(files=[id])`) for edits.

`office_text_for_model` ([message_content.py](../../src/agent/message_content.py)) frames the text as `--- Content of name (Excel spreadsheet) ---`, both for the message's own file block and for `retrieve_file`. It never raises:
- **Caps:** the archive's declared unpacked size must stay under `OFFICE_MAX_UNCOMPRESSED_BYTES` (100 MB) and its XML under `OFFICE_MAX_XML_BYTES` (30 MB; zipfile never reads past an entry's declared size). Excel is read by its real extent (`reset_dimensions`: the declared range is the file's claim - too big stalled, too small dropped rows), at most `XLSX_MAX_COLUMNS` (200) columns and `XLSX_MAX_ROWS_SCANNED` (100 000) rows per sheet. The text stops at `OFFICE_TEXT_MAX_CHARS` (100 000), with a note naming the file's id for `execute_code`.
- **A child process:** parsing runs in `python -m src.utils.office_text` under `OFFICE_TEXT_TIMEOUT_SECONDS` (15) and, on Linux, an `OFFICE_MAX_MEMORY_BYTES` (768 MB) address-space limit. Before that, the review's crafted files stalled a worker: a 4.8 KB sheet declaring the whole grid ran for minutes, and a 168 KB docx of millions of empty paragraphs took 103 s and 2.2 GB. It costs about 0.2 s per file.
- **Failure:** a corrupt, password-protected or mislabelled file becomes "could not be read as text: <reason>", with its id.
- **XML:** openpyxl parses through defusedxml (a test pins that it does).
- **Log:** each conversion logs "office text extracted" (`type`, `chars`, `truncated`, `ms`, `error`).
- **Validation:** the specific type or `application/zip` from libmagic is accepted (no octet-stream: unknown bytes must not pass as a document or an m4a); a zip claimed as a PDF is not. A password-protected (or pre-2007) file is an OLE container: the upload is refused with "is password-protected or in the old Office format - save it without a password as .docx, .xlsx or .pptx" (the OLE signature, not libmagic's name for it).

**The agent's own files** are listed in the history with ids like uploads (`_add_role_metadata` in [history.py](../../src/agent/history.py)), so "make that image darker" or "add a column to the xlsx you made" can point at them. The "conversation file: found" log line carries `role` (assistant = the agent reopened its own output).
