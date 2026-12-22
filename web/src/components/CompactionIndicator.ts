/**
 * Conversation compaction indicator.
 *
 * Long regular conversations are compacted before being sent to the model:
 * older messages are replaced by a running summary (see
 * src/agent/conversation_compaction.py). The full history stays visible in the
 * UI, so without this indicator nothing tells the user the model no longer
 * sees those messages verbatim.
 *
 * Surfaces:
 * - a header chip (desktop; phones list it in the More menu): "48/72 · ×4"
 * - a divider in #messages after the last summarized message, with the
 *   summarized messages dimmed (opacity only - no layout-affecting effects)
 * - a popup with the depth stats and the summary text the model sees
 */

import { costs } from '../api/costs';
import { COMPACTION_DEEP_GENERATION } from '../config';
import { useStore } from '../state/store';
import type { ConversationCompactionResponse } from '../types/api';
import { createElement, getElementById, setSanitizedHtml } from '../utils/dom';
import { COMPACTION_ICON, setIcon } from '../utils/icons';
import { renderMarkdown } from '../utils/markdown';
import type { SheetAction } from './ActionSheet';
import { openDialog } from './Dialog';
import { detailRows } from './PageParts';

const POPUP_ID = 'compaction-popup';
const CHIP_ID = 'conversation-compaction';
const DIVIDER_CLASS = 'compaction-divider';
const COMPACTED_CLASS = 'message--compacted';
const DEEP_CLASS = 'compaction--deep';

/** Last active status, only while it belongs to the open conversation */
// UI-local (F2): the open conversation's chip only, refetched on every switch
let currentStatus: ConversationCompactionResponse | null = null;

/** The cached status, dropped once another conversation is open */
function statusForOpenConversation(): ConversationCompactionResponse | null {
  if (currentStatus?.conversation_id !== useStore.getState().currentConversation?.id) {
    currentStatus = null;
  }
  return currentStatus;
}

function isDeep(status: ConversationCompactionResponse): boolean {
  return status.generation >= COMPACTION_DEEP_GENERATION;
}

function generationLabel(status: ConversationCompactionResponse): string {
  return `${status.generation_estimated ? '~' : ''}${status.generation}`;
}

function compactionDetails(status: ConversationCompactionResponse): HTMLElement[] {
  const verbatim = status.total_count - status.summarized_count;
  const passes = generationLabel(status);
  const lossNote = isDeep(status)
    ? 'The oldest messages have been condensed several times, so the summary may miss early details. ' +
      'Moneypenny can still search the original messages.'
    : 'A summary keeps the gist, not every detail. Moneypenny can still search the ' +
      'summarized messages for exact details.';
  const summary = createElement('div', { class: 'compaction-summary markdown-body' });
  if (status.summary) setSanitizedHtml(summary, renderMarkdown(status.summary));
  return [
    detailRows([
      ['Summarized', `${status.summarized_count} of ${status.total_count} messages`],
      ['Summary passes', `${passes}${status.generation_estimated ? ' (estimated)' : ''}`],
      ['Sent word for word', `last ${verbatim} messages`],
    ]),
    createElement('p', { class: `field-hint compaction-note${isDeep(status) ? ` ${DEEP_CLASS}` : ''}` }, [lossNote]),
    createElement('h4', { class: 'settings-group-title' }, ['What Moneypenny remembers']),
    summary,
  ];
}

function openCompaction(status: ConversationCompactionResponse): void {
  openDialog({ id: POPUP_ID, title: 'Summarized messages', body: compactionDetails(status), className: 'dialog-stack' });
}

function openCompactionPopup(): void {
  const status = statusForOpenConversation();
  if (status) openCompaction(status);
}

/** Delegated clicks on the chip and the divider */
export function initCompactionIndicator(): void {
  // Delegated: the desktop chip is re-created whenever the chat header
  // re-renders, and the divider whenever messages re-render.
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(`.chat-header-compaction, .${DIVIDER_CLASS}`)) {
      openCompactionPopup();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target as HTMLElement | null;
    if (target?.classList.contains(DIVIDER_CLASS)) {
      e.preventDefault();
      openCompactionPopup();
    }
  });
}

/** The chip as an entry of the chat's More menu (phones show no chips). */
export function compactionMenuAction(): SheetAction | null {
  const data = statusForOpenConversation();
  return data && { label: 'Summarized messages', icon: COMPACTION_ICON, onSelect: () => openCompaction(data) };
}

function renderChip(): void {
  const status = statusForOpenConversation();
  const chip = getElementById<HTMLElement>(CHIP_ID);
  if (!chip) return;
  if (!status) {
    chip.classList.add('hidden');
    chip.textContent = '';
    return;
  }
  chip.classList.remove('hidden');
  chip.classList.toggle(DEEP_CLASS, isDeep(status));
  setIcon(chip, COMPACTION_ICON);
  chip.append(
    createElement('span', { class: 'compaction-chip-counts' }, [`${status.summarized_count}/${status.total_count} · `]),
    createElement('span', {}, [`×${generationLabel(status)}`])
  );
  const label =
    `${status.summarized_count} of ${status.total_count} messages are summarized for the model ` +
    `(${generationLabel(status)} summary passes)`;
  chip.title = label;
  chip.setAttribute('aria-label', label);
}

function buildDivider(status: ConversationCompactionResponse): HTMLElement {
  const divider = document.createElement('div');
  divider.className = DIVIDER_CLASS;
  divider.classList.toggle(DEEP_CLASS, isDeep(status));
  divider.setAttribute('role', 'button');
  divider.setAttribute('tabindex', '0');
  const label = createElement('span', { class: 'compaction-divider-label' });
  setIcon(label, COMPACTION_ICON);
  label.appendChild(
    createElement('span', {}, [
      `${status.summarized_count} messages above summarized`,
      createElement('span', { class: 'compaction-divider-detail' }, [' for the model']),
      ` · ×${generationLabel(status)} · View`,
    ])
  );
  divider.append(
    createElement('span', { class: 'compaction-divider-line' }),
    label,
    createElement('span', { class: 'compaction-divider-line' })
  );
  return divider;
}

/**
 * Clear the divider and dimming, then mark the open conversation's boundary
 * again.
 */
function replaceCompactionMarkers(container: HTMLElement): void {
  container.querySelectorAll(`.${DIVIDER_CLASS}`).forEach((el) => el.remove());
  container.querySelectorAll(`.${COMPACTED_CLASS}`).forEach((el) => {
    el.classList.remove(COMPACTED_CLASS);
  });

  const status = statusForOpenConversation();
  const boundary = status?.boundary_message_id
    ? container.querySelector<HTMLElement>(`.message[data-message-id="${status.boundary_message_id}"]`)
    : null;
  if (!status || !boundary) return;
  for (const el of container.querySelectorAll<HTMLElement>('.message')) {
    el.classList.add(COMPACTED_CLASS);
    if (el === boundary) break;
  }
  boundary.after(buildDivider(status));
}

/**
 * Place the divider after the boundary message and dim everything up to it.
 * Idempotent - safe to call after any (re-)render. The scroll session keeps
 * the reader's place when the divider goes in or moves.
 */
export function applyCompactionMarkers(container: HTMLElement | null = getElementById('messages')): void {
  if (container) replaceCompactionMarkers(container);
}

/**
 * Fetch and render the compaction state of a conversation (null clears it).
 * Refreshed wherever the conversation cost chip refreshes.
 */
export async function updateCompactionIndicator(convId: string | null): Promise<void> {
  if (!convId) {
    currentStatus = null;
    renderChip();
    applyCompactionMarkers();
    return;
  }

  let status: ConversationCompactionResponse | null;
  try {
    const response = await costs.getConversationCompaction(convId);
    status = response.active ? response : null;
  } catch {
    // Indicator is informational - hide it rather than surface an error
    status = null;
  }

  // The user may have switched conversations while the request was in flight
  if (useStore.getState().currentConversation?.id !== convId) return;
  currentStatus = status;
  renderChip();
  applyCompactionMarkers();
}
