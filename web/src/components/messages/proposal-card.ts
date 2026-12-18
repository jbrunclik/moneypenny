/**
 * Proposal cards under a reply: the one way Moneypenny asks for a yes
 * (docs/features/proposals.md). A pending card shows what will happen and a
 * button per option plus "Not now"; the server applies the chosen option
 * exactly as shown. A resolved card collapses to one line: the result, or
 * why it could not be done. Replying "yes" in the chat answers it too (the
 * server resolves it before the turn), so a card can change under the user;
 * decorating is idempotent and replaces cards in place.
 */
import { useStore } from '../../state/store';
import type { Proposal } from '../../types/api';
import { createElement } from '../../utils/dom';
import {
  CHECK_ICON,
  CHECKLIST_ICON,
  CLOCK_ICON,
  CLOSE_ICON,
  DELETE_ICON,
  ROBOT_ICON,
  SLIDERS_ICON,
  SPARKLES_ICON,
  WARNING_ICON,
  createIconElement,
  type IconHtml,
} from '../../utils/icons';
import { createLogger } from '../../utils/logger';
import { changeRows, evidenceList } from '../setup-change';
import { makeTimesEditable, type EditBlock } from './time-block-editor';
import { refreshReportLinks, renderResearchCard, stopResearchCountdowns } from './research-offer';

const log = createLogger('proposals');

const LIST_CLASS = 'proposal-list';
const CARD_CLASS = 'proposal-card';
const DECLINE_LABEL = 'Not now';
// Its options only answer: a pick is sent as the user's reply
const QUESTION_KIND = 'question';
const NOT_OPEN_TEXT = 'This card was already answered or is no longer open.';
const RETRY_TEXT = "Couldn't reach Moneypenny - try again.";

/** What the card's buttons do: api/proposals.ts, passed in at startup (F1). */
export interface ProposalActions {
  approve: (proposalId: string, choice: number) => Promise<Proposal>;
  decline: (proposalId: string) => Promise<Proposal>;
  /** Send text as the user's message (a question's pick); false when it could not go now */
  reply: (text: string) => Promise<boolean>;
  /** Another start or length for one block of a planner card */
  editBlock: EditBlock;
}

/** The pending card's icon tile, by kind (looked up at render: no import-time reads). */
function kindIcon(kind: string): IconHtml {
  if (kind === 'schedule_item' || kind === 'time_blocks') return CLOCK_ICON;
  if (kind === 'create_agent' || kind === 'agent_action') return ROBOT_ICON;
  if (kind === 'edit_agent') return SLIDERS_ICON;
  if (kind === 'deep_research') return SPARKLES_ICON;
  if (kind === 'chat_change') return DELETE_ICON;
  if (kind === 'question') return CHECKLIST_ICON;
  // The assistant tuning itself: the same mark as the Review buttons
  if (SETUP_KINDS.has(kind)) return SPARKLES_ICON;
  return CHECK_ICON;
}

/** The resolved line's icon, by state. */
function stateIcon(state: Proposal['state']): IconHtml {
  if (state === 'approved') return CHECK_ICON;
  if (state === 'declined') return CLOSE_ICON;
  if (state === 'failed') return WARNING_ICON;
  return CLOCK_ICON;
}

// UI-local (F2): injected by startup (F1)
let actions: ProposalActions | null = null;
/** The proposal each pending card shows (a question's pick needs its labels) */
const proposalsByCard = new WeakMap<HTMLElement, Proposal>();
const wired = new WeakSet<HTMLElement>();

// A setup change card lays these out itself: why under the title, the change
// as field rows, "Based on" as dated quotes, where it applies as a quiet note
const CHANGE_LABEL = 'Change';
const EVIDENCE_LABEL = 'Based on';
const WHY_LABEL = 'Why';
const SCOPE_LABEL = 'Applies to';
const SETUP_LABELS = [CHANGE_LABEL, EVIDENCE_LABEL, WHY_LABEL, SCOPE_LABEL];
const SETUP_KINDS = new Set(['program_setup', 'custom_instructions']);

function detailValue(proposal: Proposal, label: string): string {
  return proposal.details.find((row) => row.label === label)?.value ?? '';
}

/** A setup change card's body (null: not one, or filed before it had change rows). */
function setupChange(proposal: Proposal): HTMLElement[] | null {
  if (!proposal.changes?.length) return null;
  const why = detailValue(proposal, WHY_LABEL);
  const scope = detailValue(proposal, SCOPE_LABEL);
  const lines = detailValue(proposal, EVIDENCE_LABEL)
    .split('\n')
    .filter((line) => line.trim());
  return [
    ...(why ? [createElement('p', { class: 'proposal-card__why' }, [why])] : []),
    createElement('div', { class: 'proposal-card__change' }, [changeRows(proposal.changes)]),
    ...(lines.length ? [evidenceList(lines)] : []),
    ...(scope ? [createElement('p', { class: 'proposal-card__scope' }, [`${SCOPE_LABEL}: ${scope}`])] : []),
  ];
}

function details(proposal: Proposal): HTMLElement | null {
  const shownAsRows = proposal.changes?.length ? SETUP_LABELS : [];
  const rows = (proposal.details ?? []).filter((row) => !shownAsRows.includes(row.label));
  if (!rows.length) return null;
  return createElement(
    'dl',
    { class: 'proposal-card__details' },
    rows.map((row) =>
      createElement('div', { class: 'proposal-card__row' }, [
        createElement('dt', {}, [row.label]),
        createElement('dd', {}, [row.value]),
      ])
    )
  );
}

/** What the one option does, when it says so: where the change goes and what stays. */
function effectNote(proposal: Proposal): HTMLElement | null {
  const [option, ...others] = proposal.options;
  if (!option?.description || others.length) return null;
  return createElement('p', { class: 'proposal-card__scope' }, [option.description]);
}

function buttons(proposal: Proposal): HTMLElement {
  // A question's options are equals (no default), and a reply in the user's
  // own words is its way out - no Not now
  const question = proposal.kind === QUESTION_KIND;
  const choices = proposal.options.map((option, index) =>
    createElement(
      'button',
      {
        type: 'button',
        class: index === 0 && !question ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm',
        'data-proposal-choice': String(index),
        ...(option.description ? { title: option.description } : {}),
      },
      [option.label]
    )
  );
  const decline = createElement(
    'button',
    { type: 'button', class: 'btn btn-secondary btn-sm proposal-card__decline', 'data-proposal-decline': '' },
    [DECLINE_LABEL]
  );
  return createElement('div', { class: 'proposal-card__actions' }, question ? choices : [...choices, decline]);
}

/** A question's line: what was picked, or that the chat answered it. */
function questionOutcome(proposal: Proposal): string {
  if (proposal.state === 'approved') return `${proposal.summary} ${proposal.result ?? ''}`.trim();
  return `Answered in the chat - ${proposal.summary}`;
}

/** The one line a resolved card keeps. */
function outcomeText(proposal: Proposal): string {
  if (proposal.kind === QUESTION_KIND) return questionOutcome(proposal);
  switch (proposal.state) {
    case 'approved':
      return proposal.result || 'Done.';
    case 'failed':
      return `Couldn't do it: ${proposal.result || 'something went wrong.'}`;
    case 'declined':
      return `${DECLINE_LABEL} - ${proposal.summary}`;
    case 'applying':
      return `Setting it up - ${proposal.summary}`;
    default:
      return `Expired - ${proposal.summary}`;
  }
}

/** One card: pending (summary, details, buttons) or resolved (one line).
 *  A deep_research card's body is the plan editor (research-offer.ts). */
export function renderProposalCard(proposal: Proposal, options: { live?: boolean } = {}): HTMLElement {
  const research = proposal.kind === 'deep_research' ? renderResearchCard(proposal, options) : null;
  if (research) {
    research.dataset.proposalState = proposal.state;
    return research;
  }
  const card = createElement('div', {
    class: `${CARD_CLASS} ${CARD_CLASS}--${proposal.kind.replaceAll('_', '-')}`,
    'data-proposal-id': proposal.id,
    'data-proposal-state': proposal.state,
  });
  if (proposal.state !== 'pending') {
    card.classList.add(`${CARD_CLASS}--resolved`, `${CARD_CLASS}--${proposal.state}`);
    card.append(
      createIconElement('proposal-card__state-icon', stateIcon(proposal.state)),
      createElement('span', { class: 'proposal-card__outcome' }, [outcomeText(proposal)])
    );
    return card;
  }
  proposalsByCard.set(card, proposal);
  const rows = details(proposal);
  if (rows && proposal.blocks && actions) {
    makeTimesEditable(rows, proposal.blocks, {
      proposalId: proposal.id,
      edit: actions.editBlock,
      onChanged: (changed) => replaceCard(card, changed),
    });
  }
  card.append(
    createElement('div', { class: 'proposal-card__header' }, [
      createIconElement('proposal-card__icon', kindIcon(proposal.kind)),
      createElement('span', { class: 'proposal-card__summary' }, [proposal.summary]),
    ]),
    ...(setupChange(proposal) ?? []),
    ...[rows, effectNote(proposal)].filter((n): n is HTMLElement => n !== null),
    buttons(proposal)
  );
  return card;
}

/** Whether a card on screen still says what the server has: its times may be edited on another device. */
function showsProposal(card: HTMLElement, proposal: Proposal): boolean {
  if (card.dataset.proposalState !== proposal.state) return false;
  const shown = proposalsByCard.get(card);
  return !shown?.blocks || JSON.stringify(shown.blocks) === JSON.stringify(proposal.blocks);
}

/** Render (or replace) a reply's cards under its text; none removes the list.
 *  `live`: the reply just arrived (an explicitly requested research run counts down). */
export function decorateProposals(
  messageEl: HTMLElement,
  message: { id: string; proposals?: Proposal[] | null },
  options: { live?: boolean } = {}
): void {
  const shown = message.proposals ?? [];
  let list = messageEl.querySelector<HTMLElement>(`.${LIST_CLASS}`);
  if (!shown.length) {
    list?.remove();
    return;
  }
  if (!list) {
    const content = messageEl.querySelector('.message-content');
    if (!content) return;
    list = createElement('div', { class: LIST_CLASS });
    content.insertAdjacentElement('afterend', list);
  }
  // A card whose answer did not change keeps its element: a sync re-decorating
  // the reply must not rebuild an editor someone is typing in
  const onScreen = new Map(
    [...list.querySelectorAll<HTMLElement>(`:scope > [data-proposal-id]`)].map((card) => [card.dataset.proposalId, card])
  );
  const cards = shown.map((proposal) => {
    const kept = onScreen.get(proposal.id);
    return kept && showsProposal(kept, proposal) ? kept : renderProposalCard(proposal, options);
  });
  // Nothing changed: leave the list alone. replaceChildren takes even a kept
  // card out and back, which loses a click pressed across it (Start did
  // nothing, Dec 18 2026) and the focus of a box being typed in
  const current = [...list.children];
  const unchanged = cards.length === current.length && cards.every((card, i) => card === current[i]);
  if (!unchanged) list.replaceChildren(...cards);
  refreshReportLinks(list);
}

/** Keep the store's copy of the reply's cards in step with the screen. */
function storeOutcome(messageEl: HTMLElement, updated: Proposal): void {
  const convId = useStore.getState().currentConversation?.id;
  const messageId = messageEl.dataset.messageId;
  if (!convId || !messageId) return;
  const message = useStore.getState().getMessages(convId).find((m) => m.id === messageId);
  const proposals = (message?.proposals ?? []).map((p) => (p.id === updated.id ? updated : p));
  useStore.getState().updateMessage(convId, messageId, { proposals });
}

function replaceCard(card: HTMLElement, updated: Proposal): void {
  const messageEl = card.closest<HTMLElement>('.message');
  card.replaceWith(renderProposalCard(updated));
  if (messageEl) storeOutcome(messageEl, updated);
}

function showOutcome(card: HTMLElement, updated: Proposal): void {
  replaceCard(card, updated);
  // Lists that summarise cards (the Agents page) refresh on it
  document.dispatchEvent(new CustomEvent('proposal:resolved', { detail: updated }));
}

function showError(card: HTMLElement, error: unknown): void {
  const { status, details } = error as { status?: number; details?: { proposal?: Proposal } };
  if (status === 409 && details?.proposal) {
    showOutcome(card, details.proposal); // the other device's (or typed) answer
    return;
  }
  if (status === 409) {
    card.querySelector('.proposal-card__error')?.remove();
    showNotOpen(card);
    return;
  }
  for (const button of card.querySelectorAll<HTMLButtonElement>('button')) button.disabled = false;
  card.querySelector('.proposal-card__error')?.remove();
  card.append(createElement('p', { class: 'proposal-card__error', role: 'alert' }, [RETRY_TEXT]));
}

/** A question's pick: shown at once, then sent as the user's message (which
 *  answers the card on the server); the card comes back when it could not go. */
/** Whether a card sits under the conversation's newest assistant message
 *  (the only reply whose cards a message can still answer). */
function onLatestReply(card: HTMLElement): boolean {
  const store = useStore.getState();
  const convId = store.currentConversation?.id;
  const messageId = card.closest<HTMLElement>('.message')?.dataset.messageId;
  if (!convId || !messageId) return true;
  const latest = [...store.getMessages(convId)].reverse().find((m) => m.role === 'assistant');
  return !latest || latest.id === messageId;
}

function showNotOpen(card: HTMLElement): void {
  card.querySelector('.proposal-card__actions')?.remove();
  card.querySelector('.proposal-card__note')?.remove();
  card.append(createElement('p', { class: 'proposal-card__note' }, [NOT_OPEN_TEXT]));
}

async function reply(card: HTMLElement, proposal: Proposal, choice: number): Promise<void> {
  const label = proposal.options[choice]?.label;
  if (!actions || !label) return;
  if (!onLatestReply(card)) {
    // Answered meanwhile (another device moved the chat on): no new turn
    showNotOpen(card);
    return;
  }
  stopResearchCountdowns(); // the pick answers or expires every card on the reply
  const picked = { ...proposal, state: 'approved' as const, chosen: choice, result: label };
  showOutcome(card, picked);
  let sent = false;
  try {
    sent = await actions.reply(label);
  } finally {
    const shown = document.querySelector<HTMLElement>(`.${CARD_CLASS}[data-proposal-id="${proposal.id}"]`);
    if (!sent && shown) showOutcome(shown, proposal);
  }
}

async function answer(card: HTMLElement, choice: number | null): Promise<void> {
  const id = card.dataset.proposalId;
  if (!actions || !id) return;
  for (const button of card.querySelectorAll<HTMLButtonElement>('button')) button.disabled = true;
  try {
    const updated = choice === null ? await actions.decline(id) : await actions.approve(id, choice);
    showOutcome(card, updated);
  } catch (error) {
    log.warn('Answering a proposal failed', { proposalId: id, error: String(error) });
    showError(card, error);
  }
}

function onClick(event: Event): void {
  const target = event.target as HTMLElement | null;
  const button = target?.closest<HTMLButtonElement>('button');
  const card = button?.closest<HTMLElement>(`.${CARD_CLASS}`);
  if (!button || !card || button.disabled) return;
  if (button.dataset.proposalChoice !== undefined) {
    const proposal = proposalsByCard.get(card);
    const choice = Number(button.dataset.proposalChoice);
    if (proposal?.kind === QUESTION_KIND) void reply(card, proposal, choice);
    else void answer(card, choice);
  } else if (button.dataset.proposalDecline !== undefined) {
    void answer(card, null);
  }
}

/** Cards answered elsewhere (a typed answer resolved on the server): every
 *  copy on screen shows the outcome, and the store follows. */
export function showAnsweredProposals(answered: Proposal[]): void {
  for (const proposal of answered) {
    for (const card of document.querySelectorAll<HTMLElement>(`.${CARD_CLASS}[data-proposal-id="${proposal.id}"]`)) {
      showOutcome(card, proposal);
    }
  }
}

/** Wire the cards' buttons (event delegation on the messages list). */
export function initProposalCards(
  cardActions: ProposalActions,
  container = document.getElementById('messages')
): void {
  actions = cardActions;
  if (!container || wired.has(container)) return;
  wired.add(container);
  container.addEventListener('click', onClick);
}
