import { createElement, getElementById, autoResizeTextarea, clearElement, isScrolledToBottom } from '../utils/dom';
import { repinToBottom } from '../utils/programmatic-scroll';
import { holdTurnAnchor, isAtTurnAnchor, isTurnAnchored } from './messages/turn-anchor';
import { getFileIcon, CLOSE_ICON, SEND_ICON, STOP_ICON, createIconButton, createIconElement, setIcon } from '../utils/icons';
import { useStore } from '../state/store';
import type { FileUpload } from '../types/api';
import { DRAFT_SAVE_DEBOUNCE_MS, MOBILE_BREAKPOINT_PX } from '../config';
import { isTempConversation, projectDraftKey } from '../utils/conversation-id';
import { addFilesToPending } from './FileUpload';
import { checkScrollButtonVisibility } from './ScrollToBottom';
import { createLogger } from '../utils/logger';
import { htmlToMarkdown } from '../utils/html-to-markdown';

const log = createLogger('message-input');

// Track whether we're in stop mode (for click handler)
// null = presentation not yet applied: the first updateSendButtonState()
// must ALWAYS stamp icon/class/title on the button (the old code did this
// unconditionally via the store subscription's fireImmediately; a
// change-only guard left the button bare until the first stream)
// UI-local (F2): the send button's rendered mode
let isStopMode: boolean | null = null;

/**
 * Check if running in iOS PWA mode (standalone)
 * Exported for testing
 */
export function isIOSPWA(): boolean {
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches
    || ('standalone' in navigator && (navigator as { standalone: boolean }).standalone);
  return isIOS && isStandalone;
}

/**
 * Detect any iOS/iPadOS device (including iPadOS 13+ which reports as MacIntel).
 * Exported for testing.
 */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  const isLegacyIOS = /iPad|iPhone|iPod/.test(ua);
  // iPadOS 13+ reports as MacIntel but has touch support
  const isIPadOS13Plus = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return isLegacyIOS || isIPadOS13Plus;
}

/**
 * Should we auto-focus the input programmatically?
 * - Yes on desktop / non-iOS.
 * - No on iOS/iPad to avoid jarring keyboard/accessory bar viewport jumps.
 * Exported for testing.
 */
export function shouldAutoFocusInput(): boolean {
  return !isIOS();
}

/**
 * Check if the current viewport width is mobile-sized.
 * Uses the same breakpoint as CSS media queries (768px).
 * Exported for testing.
 */
export function isMobileViewport(): boolean {
  return window.innerWidth <= MOBILE_BREAKPOINT_PX;
}

// Store the stop callback for use in click handler
let stopCallback: (() => void) | null = null;

/**
 * Subscribe to streaming state changes to update the send button's appearance.
 * fireImmediately ensures we get the current state on subscription.
 */
function subscribeSendButtonToStream(): void {
  useStore.subscribe(
    (state) => {
      // Per-conversation: stop mode only when THIS conversation has an active
      // stream (streamingConversationId alone clobbers with concurrent streams)
      const currentConvId = state.currentConversation?.id;
      const request = currentConvId !== undefined ? state.activeRequests.get(currentConvId) : undefined;
      const activeStream = isStoppable(request);
      return { activeStream, currentConvId, stopping: request?.stopping === true };
    },
    () => {
      // Recompute mode from stream state AND composer content - typed text
      // keeps the button in Send (steering) mode even while streaming
      updateSendButtonState();
    },
    {
      equalityFn: (a, b) =>
        a.activeStream === b.activeStream && a.currentConvId === b.currentConvId && a.stopping === b.stopping,
      fireImmediately: true,
    }
  );
}

/** Modifier-only and navigation keys: they type nothing into the composer. */
function isNonTypingKey(e: KeyboardEvent): boolean {
  return (
    e.key === 'Shift' ||
    e.key === 'Control' ||
    e.key === 'Alt' ||
    e.key === 'Meta' ||
    e.key === 'Escape' ||
    e.key === 'Tab' ||
    e.key === 'CapsLock' ||
    e.key === 'ArrowUp' ||
    e.key === 'ArrowDown' ||
    e.key === 'ArrowLeft' ||
    e.key === 'ArrowRight'
  );
}

/**
 * Initialize message input handlers
 * @param onSend - Callback when send button is clicked (in send mode)
 * @param onStop - Callback when stop button is clicked (in stop mode)
 */
export function initMessageInput(onSend: () => void, onStop?: () => void): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');

  if (!input || !sendBtn) return;

  // Store stop callback for use in click handler
  stopCallback = onStop || null;

  // Auto-resize on input; persist the draft (debounced) so switching
  // conversations or reloading never loses typed text
  input.addEventListener('input', () => {
    autoResizeTextarea(input);
    updateSendButtonState();
    if (draftSaveTimeout) clearTimeout(draftSaveTimeout);
    draftSaveTimeout = window.setTimeout(() => saveDraftNow(input), DRAFT_SAVE_DEBOUNCE_MS);
  });

  // The whole surface is for writing: a click off its controls focuses the text
  input.closest('.input-container')?.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target === input || target.closest('button, a, input, select, [role="listbox"], [role="menu"], .file-preview, .composer-strip')) return;
    input.focus();
  });

  // Send on Enter (desktop only - mobile users must tap Send button)
  // On desktop: Enter sends, Shift+Enter adds newline
  // On mobile: Enter always adds newline, must tap Send button
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isMobileViewport()) {
      e.preventDefault();
      // Only send if not in stop mode
      if (!isStopMode) {
        onSend();
      }
    }
    // Terminal-style history: up-arrow in an empty composer recalls the
    // last sent message for editing/resending
    if (e.key === 'ArrowUp' && recallLastSentMessage()) {
      e.preventDefault();
    }
  });

  // Send/Stop button click - behavior depends on current mode
  sendBtn.addEventListener('click', () => {
    if (isStopMode && stopCallback) {
      stopCallback();
    } else {
      onSend();
    }
  });

  subscribeSendButtonToStream();
  subscribePlaceholderToConversation();

  // Clipboard paste handler for images
  input.addEventListener('paste', handlePaste);

  // iOS PWA keyboard fix: scroll the messages container when keyboard opens
  // iOS Safari in PWA mode miscalculates the scroll position when keyboard opens,
  // causing the cursor to appear below the input initially. We scroll the messages
  // container to ensure the input area is visible above the keyboard.
  if (isIOSPWA() && window.visualViewport) {
    const viewport = window.visualViewport;
    let lastHeight = viewport.height;
    let lastVisibilityChangeTime = 0;

    // Track visibility changes to avoid triggering on background/foreground transitions
    // When PWA goes to background and returns, visualViewport resize may fire
    document.addEventListener('visibilitychange', () => {
      lastVisibilityChangeTime = Date.now();
    });

    const handleViewportChange = () => {
      // Ignore viewport changes within 500ms of visibility change
      // This prevents false keyboard detection on background/foreground transitions
      const timeSinceVisibilityChange = Date.now() - lastVisibilityChangeTime;
      if (timeSinceVisibilityChange < 500) {
        lastHeight = viewport.height;
        return;
      }

      // Only act when viewport shrinks (keyboard opening) and input is focused
      const currentHeight = viewport.height;
      const keyboardOpening = currentHeight < lastHeight;
      lastHeight = currentHeight;

      if (keyboardOpening && document.activeElement === input) {
        // Only a reader already at the bottom gets re-pinned: pinning
        // unconditionally yanked anyone reading further up (or a send-to-top
        // turn) down whenever the keyboard opened. Measured before the
        // layout settles.
        const messagesContainer = getElementById('messages');
        const atAnchor = messagesContainer ? isAtTurnAnchor(messagesContainer) : false;
        // (an anchored turn is never bottom-pinned - mid-glide included)
        const wasAtBottom = messagesContainer && !isTurnAnchored() ? isScrolledToBottom(messagesContainer) : false;
        // Use requestAnimationFrame to wait for layout to settle
        requestAnimationFrame(() => {
          if (messagesContainer && atAnchor) {
            holdTurnAnchor(messagesContainer, 'input'); // a send-to-top turn stays anchored
          } else if (messagesContainer && wasAtBottom) {
            repinToBottom(messagesContainer);
          }
        });
      }
    };

    viewport.addEventListener('resize', handleViewportChange);
  }

  // Global keydown listener for hardware keyboard users on iOS/iPad
  // Allows typing anywhere to focus the input without needing to tap it first
  // This provides a good UX for iPad with external keyboard users while
  // still avoiding the jarring keyboard popup on conversation switch
  if (isIOS()) {
    document.addEventListener('keydown', (e) => {
      // Skip if already focused on an input/textarea/contenteditable
      const target = e.target as HTMLElement;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) {
        return;
      }

      // Skip modifier-only keys and special keys
      if (isNonTypingKey(e)) {
        return;
      }

      // Skip if a modifier is held (except Shift for typing capitals)
      if (e.ctrlKey || e.altKey || e.metaKey) {
        return;
      }

      // Focus the input - the key event will naturally flow to it
      input.focus();
    });
  }
}

/**
 * Get message input value
 */
export function getMessageInput(): string {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  return input?.value.trim() ?? '';
}

/**
 * Clear message input
 */
export function clearMessageInput(): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (input) {
    input.value = '';
    autoResizeTextarea(input);
    updateSendButtonState();
  }
}

/**
 * Focus message input
 */
export function focusMessageInput(): void {
  // Never pull focus out of an open modal: a send that is still settling
  // (cost / title fetches) re-focused the composer behind a delete
  // confirmation the user had already opened. The modal's focus trap owns
  // focus until it closes.
  if (document.querySelector('.modal-container:not(.modal-hidden)')) return;
  const input = getElementById<HTMLTextAreaElement>('message-input');
  input?.focus();
}

/**
 * Return focus to the composer once a send settles (a user send, or a
 * program view's proactive first message) - unless the user has meanwhile
 * moved into another text field (started a search, opened a quick-action
 * form while the reply was finalizing): stealing focus then sent their
 * keystrokes into the composer.
 */
export function refocusMessageInputAfterSend(): void {
  const active = document.activeElement as HTMLElement | null;
  const editingElsewhere =
    !!active &&
    active.id !== 'message-input' &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
  if (editingElsewhere) return;
  focusMessageInput();
}

/**
 * Up-arrow history: fill the EMPTY composer with the last user message of
 * the current conversation (terminal-style recall). Returns whether a
 * recall happened - callers use it to decide preventDefault.
 */
export function recallLastSentMessage(): boolean {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (!input || input.value !== '') return false;

  const store = useStore.getState();
  const convId = store.currentConversation?.id;
  if (!convId) return false;
  const lastUserMessage = store
    .getMessages(convId)
    .filter((m) => m.role === 'user' && !m.action) // what the user typed, not what the app sent
    .at(-1);
  if (!lastUserMessage?.content) return false;

  input.value = lastUserMessage.content;
  input.setSelectionRange(input.value.length, input.value.length);
  autoResizeTextarea(input);
  updateSendButtonState();
  return true;
}

// UI-local (F2): the draft save debounce and the draft being loaded
let draftSaveTimeout: number | undefined;
// The conversation being loaded: text typed while it loads belongs to it,
// not to the conversation still current (Oct 2026: it was saved there and
// the switch-in restore then wiped it from the composer)
let loadingDraftOwnerId: string | null = null;

/** Whose draft the composer holds: the open chat, or the project page's own slot. */
function draftOwnerId(): string | undefined {
  const { currentConversation, isProjectView, activeProjectId } = useStore.getState();
  if (currentConversation) return currentConversation.id;
  return isProjectView && activeProjectId ? projectDraftKey(activeProjectId) : undefined;
}

function saveDraftNow(input: HTMLTextAreaElement): void {
  clearTimeout(draftSaveTimeout);
  draftSaveTimeout = undefined;
  const convId = loadingDraftOwnerId ?? draftOwnerId();
  if (convId) {
    useStore.getState().setConversationDraft(convId, input.value);
  }
}

/**
 * Save a draft still waiting on its debounce, to the composer's owner as it
 * is now - before a view change makes someone else the owner.
 */
export function flushComposerDraft(): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (input && draftSaveTimeout !== undefined) saveDraftNow(input);
}

function showDraft(input: HTMLTextAreaElement, text: string): void {
  input.value = text;
  autoResizeTextarea(input);
  updateSendButtonState();
}

/**
 * A conversation starts loading: save the outgoing draft and show this
 * conversation's draft, so what the user types meanwhile is kept for it.
 */
export function beginDraftForLoadingConversation(convId: string): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (!input) return;
  if (draftSaveTimeout !== undefined) saveDraftNow(input);
  loadingDraftOwnerId = convId;
  showDraft(input, useStore.getState().getConversationDraft(convId));
}

/** A load ended without switching in (failed, or the user went elsewhere). */
export function endDraftForLoadingConversation(convId: string): void {
  if (loadingDraftOwnerId !== convId) return;
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (input && draftSaveTimeout !== undefined) saveDraftNow(input);
  loadingDraftOwnerId = null;
}

/**
 * Restore the persisted composer draft for a conversation (on switch-in).
 * Text typed while that same conversation loaded stays in the composer.
 */
export function restoreDraftForConversation(convId: string): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (!input) return;
  if (draftSaveTimeout !== undefined) saveDraftNow(input);
  const typedWhileLoading = loadingDraftOwnerId === convId;
  loadingDraftOwnerId = null;
  showDraft(input, typedWhileLoading ? input.value : useStore.getState().getConversationDraft(convId));
}

// UI-local (F2): a mode's own placeholder (the quick-action note), shown instead of the shell's
let modePlaceholder: string | null = null;

/** A saved conversation is open (a new chat is an unsaved `temp-` one). */
function isConversationOpen(state: { currentConversation: { id: string } | null }): boolean {
  const id = state.currentConversation?.id;
  return id !== undefined && !isTempConversation(id);
}

/** Show the shell's word: Message for a new chat, Reply under a conversation. */
function syncComposerPlaceholder(): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  if (!input) return;
  const shell = isConversationOpen(useStore.getState()) ? 'Reply' : 'Message';
  input.placeholder = modePlaceholder ?? shell;
}

/** Show a mode's own composer placeholder; null brings the shell's back. */
export function setComposerPlaceholder(text: string | null): void {
  modePlaceholder = text;
  syncComposerPlaceholder();
}

/** Keep the shell's placeholder in step with whether a conversation is open. */
function subscribePlaceholderToConversation(): void {
  useStore.subscribe(isConversationOpen, syncComposerPlaceholder, {
    fireImmediately: true,
  });
}

/**
 * Ensure the input area is visible.
 * This is a defensive function to recover from race conditions where the input
 * might be hidden when navigating between views (e.g., agents -> planner -> chat).
 */
export function ensureInputAreaVisible(): void {
  const inputArea = document.querySelector<HTMLDivElement>('.input-area');
  if (inputArea) {
    inputArea.classList.remove('hidden');
  }
  // Recalculate instead of force-showing: unconditionally removing
  // 'hidden' left the button floating over empty conversations
  checkScrollButtonVisibility();
}

/**
 * Hide the input area. Used by views that don't need a chat input (programs list, agents list).
 */
export function hideInputArea(): void {
  const inputArea = document.querySelector<HTMLDivElement>('.input-area');
  if (inputArea) {
    inputArea.classList.add('hidden');
  }
}

/** Whether the CURRENT conversation has an active streaming request. */
/** Stop was sent for the current conversation's turn and it has not ended yet. */
function isCurrentConversationStopping(): boolean {
  const state = useStore.getState();
  const currentConvId = state.currentConversation?.id;
  return currentConvId !== undefined && state.activeRequests.get(currentConvId)?.stopping === true;
}

/** A turn the Stop button can stop: any stream, a batch turn that sent a message. */
function isStoppable(request: { type: 'stream' | 'batch'; stoppable?: boolean } | undefined): boolean {
  return request?.type === 'stream' || request?.stoppable === true;
}

function hasActiveStreamForCurrentConversation(): boolean {
  const state = useStore.getState();
  const currentConvId = state.currentConversation?.id;
  return currentConvId !== undefined && isStoppable(state.activeRequests.get(currentConvId));
}

/**
 * Single driver for the send button's mode + enabled state.
 *
 * While the current conversation streams, the button is Stop only while
 * the composer is EMPTY - typing flips it back to Send, which routes to
 * mid-run steering (sendMessage's interject path). Attachments don't
 * steer, so pending files keep the button in Stop mode.
 */
// Set while a quick action is being composed inside the pill: the message
// has content (the action body) even when the note textarea is empty.
// UI-local (F2): the pill's quick-action content
let composerHasExternalContent = false;

export function setComposerHasExternalContent(value: boolean): void {
  composerHasExternalContent = value;
  updateSendButtonState();
}

export function updateSendButtonState(): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');
  const { pendingFiles, isLoading } = useStore.getState();

  if (!sendBtn) return;

  const hasContent = composerHasExternalContent || (input?.value.trim().length ?? 0) > 0;
  const hasFiles = pendingFiles.length > 0;

  const effectiveStop = hasActiveStreamForCurrentConversation() && !hasContent;
  if (effectiveStop !== isStopMode) {
    updateSendButtonMode(effectiveStop);
  }
  if (effectiveStop) {
    // A second Stop does nothing until the turn ends - say so
    const stopping = isCurrentConversationStopping();
    const label = stopping ? 'Stopping…' : 'Stop generating';
    sendBtn.disabled = stopping;
    sendBtn.title = label;
    sendBtn.setAttribute('aria-label', label);
  } else {
    sendBtn.disabled = isLoading || (!hasContent && !hasFiles);
  }
}

/**
 * Update send button to show send or stop icon based on streaming state
 */
function updateSendButtonMode(showStop: boolean): void {
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');
  if (!sendBtn) return;

  isStopMode = showStop;

  if (showStop) {
    // Switch to stop mode
    setIcon(sendBtn, STOP_ICON);
    sendBtn.classList.add('btn-stop');
    sendBtn.classList.remove('btn-send');
    log.debug('Send button switched to stop mode');
  } else {
    // Switch back to send mode
    setIcon(sendBtn, SEND_ICON);
    sendBtn.classList.remove('btn-stop');
    sendBtn.classList.add('btn-send');
    sendBtn.title = 'Send message';
    sendBtn.setAttribute('aria-label', 'Send message');
    // Re-check enabled state based on input content
    updateSendButtonState();
    log.debug('Send button switched to send mode');
  }
}

/**
 * Set input loading state
 */
export function setInputLoading(loading: boolean): void {
  const input = getElementById<HTMLTextAreaElement>('message-input');
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');

  if (input) {
    input.disabled = loading;
  }

  if (sendBtn) {
    sendBtn.disabled = loading;
    sendBtn.classList.toggle('loading', loading);
  }
}

/**
 * Render file preview area
 */
export function renderFilePreview(): void {
  const container = getElementById<HTMLDivElement>('file-preview');
  if (!container) return;

  const { pendingFiles } = useStore.getState();

  if (pendingFiles.length === 0) {
    container.classList.add('hidden');
    clearElement(container);
    return;
  }

  container.classList.remove('hidden');
  container.replaceChildren(...pendingFiles.map((file, index) => filePreviewItem(file, index)));
}

/**
 * A single file preview item
 */
function filePreviewItem(file: FileUpload, index: number): HTMLElement {
  const isImage = file.type.startsWith('image/');
  const remove = createIconButton(
    { class: 'file-preview-remove', 'data-remove-index': String(index), 'aria-label': `Remove ${file.name}`, title: `Remove ${file.name}` },
    CLOSE_ICON
  );

  if (isImage && file.previewUrl) {
    // Image preview: the thumbnail tells photos apart; the name is for screen readers
    return createElement('div', { class: 'file-preview-item file-preview-image', 'data-index': String(index) }, [
      createElement('img', { src: file.previewUrl, alt: '' }),
      createElement('span', { class: 'file-preview-name visually-hidden' }, [file.name]),
      remove,
    ]);
  }

  // Document preview - show icon and filename
  return createElement('div', { class: 'file-preview-item file-preview-doc', 'data-index': String(index) }, [
    createIconElement('file-preview-icon', getFileIcon(file.type), 'div'),
    createElement('span', { class: 'file-preview-name' }, [file.name]),
    remove,
  ]);
}

/**
 * Show upload progress as a ring on the send/stop button.
 * Rendering progress on the button (instead of a strip above the input)
 * avoids any layout shift in the input area when an upload starts/ends.
 * @param indeterminate - Set when no progress events are available (the
 *   streaming path uploads via fetch): shows the spin instead of a 0% ring
 */
export function showUploadProgress(indeterminate = false): void {
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');
  if (!sendBtn) return;

  sendBtn.classList.add('uploading');
  if (indeterminate) {
    sendBtn.classList.add('processing');
    sendBtn.setAttribute('aria-label', 'Uploading');
  } else {
    updateUploadProgress(0);
  }
}

/**
 * Hide upload progress ring and restore the button's normal appearance
 */
export function hideUploadProgress(): void {
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');
  if (!sendBtn) return;

  sendBtn.classList.remove('uploading', 'processing');
  sendBtn.style.removeProperty('--progress');
  sendBtn.setAttribute('aria-label', sendBtn.title || 'Send message');
}

/**
 * Update upload progress ring
 * @param progress - Progress value from 0 to 100; at 100 the ring switches
 *   to an indeterminate spin while the server processes the upload
 */
export function updateUploadProgress(progress: number): void {
  const sendBtn = getElementById<HTMLButtonElement>('send-btn');
  if (!sendBtn) return;

  sendBtn.style.setProperty('--progress', `${progress}%`);
  sendBtn.classList.toggle('processing', progress >= 100);
  sendBtn.setAttribute(
    'aria-label',
    progress < 100 ? `Uploading ${progress}%` : 'Processing upload'
  );
}

/**
 * Rich text (a web page, a Google Doc, an email) lands as markdown at the
 * cursor. Returns false for clipboard HTML without formatting, which the
 * browser pastes as plain text.
 */
function pasteRichTextAsMarkdown(e: ClipboardEvent, clipboardData: DataTransfer): boolean {
  const target = e.target;
  if (!(target instanceof HTMLTextAreaElement)) return false;
  const markdown = htmlToMarkdown(clipboardData.getData?.('text/html') ?? '');
  if (!markdown) return false;
  e.preventDefault();
  target.focus();
  // insertText keeps the paste on the undo stack; setRangeText where it is missing
  if (!document.execCommand?.('insertText', false, markdown)) {
    target.setRangeText(markdown, target.selectionStart, target.selectionEnd, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return true;
}

/**
 * The images on the clipboard. Screenshots are typically provided via
 * clipboardData.items (as DataTransferItems), not clipboardData.files, so
 * items come first; files are the fallback (drag-drop, some browsers).
 */
function clipboardImageFiles(clipboardData: DataTransfer): File[] {
  const imageFiles: File[] = [];
  for (const item of clipboardData.items ?? []) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const file = item.getAsFile();
    if (file) imageFiles.push(file);
  }
  if (imageFiles.length > 0) return imageFiles;
  return Array.from(clipboardData.files).filter((file) => file.type.startsWith('image/'));
}

/**
 * Handle paste event on the message input.
 * Extracts image files from clipboard and adds them to pending files; rich
 * text becomes markdown; plain text is handled normally by the browser.
 * Exported for testing.
 */
export function handlePaste(e: ClipboardEvent): void {
  const clipboardData = e.clipboardData;
  if (!clipboardData) return;

  const imageFiles = clipboardImageFiles(clipboardData);

  if (imageFiles.length === 0) {
    // No images: rich text as markdown, anything else the browser's text paste
    pasteRichTextAsMarkdown(e, clipboardData);
    return;
  }

  // Prevent default paste behavior for images
  // This stops the browser from inserting image data as text
  e.preventDefault();

  log.debug('Pasting images from clipboard', { count: imageFiles.length });

  // Generate meaningful names for pasted images
  const namedFiles = imageFiles.map((file) => {
    // Use timestamp-based name since clipboard images don't have filenames
    const extension = file.type.split('/')[1] || 'png';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const name = `screenshot-${timestamp}.${extension}`;

    // Create a new File with the generated name
    return new File([file], name, { type: file.type });
  });

  // Add to pending files using existing upload flow
  void addFilesToPending(namedFiles);
}