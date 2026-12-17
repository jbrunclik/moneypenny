/**
 * The row of actions under a message, and the menu behind its More button.
 */

import { showActionSheet, type SheetAction } from '../ActionSheet';
import { openImageGenPopup } from '../ImageGenPopup';
import { openMessageCostPopup } from '../MessageCostPopup';
import { openSourcesPopup } from '../SourcesPopup';
import { createLogger } from '../../utils/logger';
import {
  SOURCES_ICON,
  SPARKLES_ICON,
  COST_ICON,
  CONTINUE_ICON,
  DELETE_ICON,
  EDIT_ICON,
  LINK_ICON,
  PIN_ICON,
  REFRESH_ICON,
  SPEAKER_ICON,
  STOP_ICON,
  MORE_ICON,
  COPY_ICON,
  createIconButton,
} from '../../utils/icons';
import { createElement } from '../../utils/dom';
import { formatMessageTime } from './utils';
import type { Source, GeneratedImage } from '../../types/api';

const log = createLogger('messages');

/**
 * The message's id now: a button rendered while it was sending outlives its
 * temporary id.
 */
function currentMessageId(button: HTMLElement): string | null {
  const id = button.closest<HTMLElement>('.message')?.dataset.messageId;
  if (!id) log.error('Message action without a message', { button: button.className });
  return id || null;
}

/** Dispatched as document events: core owns the flows, and imports this module through render. */
function dispatchForMessage(name: string, button: HTMLElement): void {
  const messageId = currentMessageId(button);
  if (messageId) document.dispatchEvent(new CustomEvent(name, { detail: { messageId } }));
}

function deleteMessage(button: HTMLElement): void {
  const messageId = currentMessageId(button);
  if (messageId) window.dispatchEvent(new CustomEvent('message:delete', { detail: { messageId } }));
}

/** Start reading aloud, or stop it. */
function toggleSpeech(button: HTMLElement, language: string | undefined): void {
  const messageId = currentMessageId(button);
  if (messageId) window.dispatchEvent(new CustomEvent('message:speak', { detail: { messageId, language } }));
}

interface MessageMenuOptions {
  role: 'user' | 'assistant';
  createdAt: string | undefined;
  generatedImages: GeneratedImage[];
  language: string | undefined;
  /** The user wrote it, not the app for them */
  typed: boolean;
}

function replyActions(button: HTMLElement, { generatedImages, language }: MessageMenuOptions): SheetAction[] {
  const messageId = currentMessageId(button) ?? '';
  const row = button.closest('.message');
  const actions: SheetAction[] = [];
  // Running an earlier turn again would orphan what follows; the What's new chat only reads
  const canRerun = row?.classList.contains('message--latest-assistant') && !document.body.classList.contains('read-only-chat');
  if (canRerun) {
    actions.push(
      { label: 'Regenerate', icon: REFRESH_ICON, onSelect: () => dispatchForMessage('message:regenerate', button) },
      { label: 'Continue', icon: CONTINUE_ICON, onSelect: () => dispatchForMessage('message:continue', button) }
    );
  }
  if (typeof speechSynthesis !== 'undefined') {
    const isSpeaking = row?.querySelector('.message-speak-btn.speaking') != null;
    actions.push({
      label: isSpeaking ? 'Stop reading' : 'Read aloud',
      icon: isSpeaking ? STOP_ICON : SPEAKER_ICON,
      onSelect: () => toggleSpeech(button, language),
    });
  }
  if (generatedImages.length > 0) {
    actions.push({
      label: 'Image details',
      icon: SPARKLES_ICON,
      onSelect: () => void openImageGenPopup(generatedImages, messageId),
    });
  }
  actions.push({ label: 'Copy link', icon: LINK_ICON, onSelect: () => dispatchForMessage('message:copy-link', button) });
  actions.push({ label: 'Message cost', icon: COST_ICON, onSelect: () => void openMessageCostPopup(messageId) });
  return actions;
}

function ownMessageActions(button: HTMLElement, { typed }: MessageMenuOptions): SheetAction[] {
  if (!typed) return []; // its text is a saved prompt or a button's
  const actions: SheetAction[] = [
    { label: 'Edit and resend', icon: EDIT_ICON, onSelect: () => dispatchForMessage('message:edit', button) },
  ];
  if (document.body.classList.contains('has-quick-actions')) {
    actions.push({
      label: 'Save as quick action',
      icon: PIN_ICON,
      onSelect: () => dispatchForMessage('message:save-quick-action', button),
    });
  }
  return actions;
}

/** Everything beyond copy, feedback and sources: one named menu, decided when it opens. */
function openMessageMenu(button: HTMLElement, options: MessageMenuOptions): void {
  const isReply = options.role === 'assistant';
  const actions = isReply ? replyActions(button, options) : ownMessageActions(button, options);
  showActionSheet(
    isReply ? 'Reply' : 'Your message',
    [
      ...actions,
      {
        label: 'Delete',
        icon: DELETE_ICON,
        danger: true,
        startsGroup: actions.length > 0,
        onSelect: () => deleteMessage(button),
      },
    ],
    { caption: options.createdAt ? formatMessageTime(options.createdAt) : undefined, anchor: button }
  );
}

/** What the answer read: always in sight, with how many. */
function sourcesButton(sources: Source[]): HTMLElement {
  const button = createIconButton(
    { class: 'message-sources-btn', title: `View sources (${sources.length})` },
    SOURCES_ICON
  );
  button.append(createElement('span', { class: 'message-sources-count' }, [String(sources.length)]));
  button.addEventListener('click', () => openSourcesPopup(sources));
  return button;
}

/** Shown only while the message is read aloud (tts.ts marks it): one tap to stop. */
function stopSpeakingButton(language: string | undefined): HTMLElement {
  const button = createIconButton({ class: 'message-speak-btn', title: 'Stop reading' }, STOP_ICON);
  button.addEventListener('click', () => toggleSpeech(button, language));
  return button;
}

/** The row under a message: copy, its sources, and a menu with the rest. */
export function createMessageActions(
  createdAt: string | undefined,
  sources: Source[] | null | undefined,
  generatedImages: GeneratedImage[] | null | undefined,
  role: 'user' | 'assistant',
  language?: string | null,
  { typed = true }: { typed?: boolean } = {}
): HTMLElement {
  const options = { role, createdAt, generatedImages: generatedImages ?? [], language: language ?? undefined, typed };
  const more = createIconButton(
    { class: 'message-more-btn', title: 'More actions', 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => openMessageMenu(more, options));
  return createElement('div', { class: 'message-actions' }, [
    createIconButton({ class: 'message-copy-btn', title: 'Copy message' }, COPY_ICON),
    sources?.length ? sourcesButton(sources) : null,
    role === 'assistant' ? stopSpeakingButton(options.language) : null,
    more,
  ]);
}
