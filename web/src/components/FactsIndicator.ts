/**
 * Conversation facts indicator.
 *
 * The agent keeps a short list of facts the user settled in this conversation
 * (corrections, decisions, things already done) and sees it with every turn
 * (src/api/helpers/conversation_facts.py). The list is read-only here: the
 * user changes a fact by saying so in the chat.
 *
 * Surfaces: a header chip (desktop chat header + mobile header) with the
 * count, and a popup listing the facts.
 */

import { conversations } from '../api/conversations';
import { useStore } from '../state/store';
import type { ConversationFactsResponse } from '../types/api';
import { createElement, getElementById } from '../utils/dom';
import { FACTS_ICON, setIcon } from '../utils/icons';
import type { SheetAction } from './ActionSheet';
import { openDialog } from './Dialog';

const POPUP_ID = 'facts-popup';
const CHIP_CLASS = 'chat-header-facts';
const CHIP_ID = 'conversation-facts';

/** The open conversation's facts; null when it has none to show */
// UI-local (F2): the open conversation's chip only, refetched on every switch
let current: ConversationFactsResponse | null = null;

function factsForOpenConversation(): ConversationFactsResponse | null {
  if (current?.conversation_id !== useStore.getState().currentConversation?.id) {
    current = null;
  }
  return current;
}

/** Read-only: the user changes a fact by saying so in the chat. */
function openFacts(data: ConversationFactsResponse): void {
  const items = data.facts.map((fact) =>
    createElement('li', {}, [
      createElement('span', { class: 'detail-text' }, [
        createElement('span', { class: 'field-hint' }, [fact.key]),
        createElement('span', {}, [fact.text]),
      ]),
    ])
  );
  openDialog({
    id: POPUP_ID,
    title: 'Facts in this chat',
    className: 'dialog-stack',
    body: [
      createElement('p', { class: 'field-hint' }, ['Settled in this chat. Moneypenny sees them with every message.']),
      createElement('ul', { class: 'detail-list' }, items),
      createElement('p', { class: 'field-hint' }, ['To change a fact, tell Moneypenny in the chat.']),
    ],
  });
}

/** Delegated clicks on the chip */
export function initFactsIndicator(): void {
  // Delegated: the desktop chip is re-created whenever the chat header re-renders
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const data = factsForOpenConversation();
    if (data && target?.closest(`.${CHIP_CLASS}`)) openFacts(data);
  });
}

/** The chip as an entry of the chat's More menu (phones show no chips). */
export function factsMenuAction(): SheetAction | null {
  const data = factsForOpenConversation();
  return data && { label: `Facts (${data.facts.length})`, icon: FACTS_ICON, onSelect: () => openFacts(data) };
}

function renderChip(): void {
  const data = factsForOpenConversation();
  const chip = getElementById<HTMLElement>(CHIP_ID);
  if (!chip) return;
  if (!data) {
    chip.classList.add('hidden');
    chip.textContent = '';
    return;
  }
  chip.classList.remove('hidden');
  setIcon(chip, FACTS_ICON);
  chip.append(createElement('span', {}, [String(data.facts.length)]));
  const label = `${data.facts.length} ${data.facts.length === 1 ? 'fact' : 'facts'} settled in this chat`;
  chip.title = label;
  chip.setAttribute('aria-label', label);
}

/**
 * Fetch and render the facts of a conversation (null clears them).
 * Refreshed wherever the conversation cost chip refreshes.
 */
export async function updateFactsIndicator(convId: string | null): Promise<void> {
  if (!convId) {
    current = null;
    renderChip();
    return;
  }

  let data: ConversationFactsResponse | null;
  try {
    const response = await conversations.getFacts(convId);
    data = response.enabled && response.facts.length > 0 ? response : null;
  } catch {
    // Informational - hide it rather than surface an error
    data = null;
  }

  // The user may have switched conversations while the request was in flight
  if (useStore.getState().currentConversation?.id !== convId) return;
  current = data;
  renderChip();
}
