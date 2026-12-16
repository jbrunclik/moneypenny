/**
 * A user message the app sent on the user's behalf (Look it up, Continue, a
 * quick action...) renders as a quiet row instead of a typed bubble: what it
 * did, and a ↑ link back to where it came from. What the user put in
 * themselves (answers, a note, files) stays a bubble under the row.
 */
import { CLAIM_FLASH_MS } from '../../config';
import { useStore } from '../../state/store';
import type { Message, MessageAction } from '../../types/api';
import { createElement, prefersReducedMotion } from '../../utils/dom';
import {
  BOLT_ICON,
  CALENDAR_ICON,
  CHECKLIST_ICON,
  CONTINUE_ICON,
  SEARCH_ICON,
  SPARKLES_ICON,
  setIcon,
  type IconHtml,
} from '../../utils/icons';
import { createMessageActions } from './actions';
import { applySendState } from './send-state';

const ROW_CLASS = 'message--action';
const wired = new WeakSet<HTMLElement>();

/** How an action's row reads: what it did, and where it came from. */
interface RowView {
  icon: IconHtml;
  text: string;
  /** The message it came from, and what its ↑ link says */
  source?: { id: string | null; label: string };
}

const FROM_ANSWER = 'from the answer above ↑';

function researchText(action: Extract<MessageAction, { type: 'deep_research' }>): string {
  const parts = ['Deep research started', `${action.items} ${action.items === 1 ? 'question' : 'questions'}`];
  if (action.minutes) parts.push(`~${action.minutes}\u00a0min`); // NBSP: "~5 min" never splits across lines
  return parts.join(' · ');
}

function rowView(action: MessageAction): RowView {
  switch (action.type) {
    case 'verify_claim':
      return {
        icon: SEARCH_ICON,
        text: `Looking up “${action.quote}”`,
        source: { id: action.source_message_id, label: FROM_ANSWER },
      };
    case 'deep_research':
      return {
        icon: SPARKLES_ICON,
        text: researchText(action),
        source: { id: action.offer_message_id, label: 'from the offer above ↑' },
      };
    case 'continue':
      return { icon: CONTINUE_ICON, text: 'Continued', source: { id: action.source_message_id, label: FROM_ANSWER } };
    case 'quick_action':
      return { icon: BOLT_ICON, text: `${action.label} · quick action` };
    case 'artifact':
      return {
        icon: SPARKLES_ICON,
        text: `Sent from “${action.title}”`,
        source: { id: action.source_message_id, label: FROM_ANSWER },
      };
    case 'quiz_answers':
      return {
        icon: CHECKLIST_ICON,
        text: 'Quiz answers',
        source: { id: action.source_message_id, label: 'from the quiz above ↑' },
      };
    case 'planner_start':
      return { icon: CALENDAR_ICON, text: 'Planning session started' };
  }
}

/** The action in a few words (its row, the sidebar preview). */
export function actionText(action: MessageAction): string {
  return rowView(action).text;
}

/** The source is linkable only when it is a loaded message of this conversation. */
function sourceLoaded(id: string | null): boolean {
  if (!id) return false;
  const convId = useStore.getState().currentConversation?.id;
  return Boolean(convId && useStore.getState().getMessages(convId).some((m) => m.id === id));
}

/**
 * What a row shows in full under its label: the user's own part (a quick
 * action's answers and note, quiz answers) or the text an artifact sent.
 * Null for an action whose text is only an instruction to the model.
 */
function shownContent(message: Message, action: MessageAction): string | null {
  switch (action.type) {
    case 'quick_action':
      return message.content.slice(action.prompt_length).trim();
    case 'artifact':
    case 'quiz_answers':
      return message.content;
    default:
      return null;
  }
}

function sourceLink(action: MessageAction, source: RowView['source']): HTMLButtonElement | null {
  if (!source?.id || !sourceLoaded(source.id)) return null;
  const link = createElement('button', { type: 'button', class: 'action-row__link action-row__source' }, [source.label]);
  link.dataset.sourceId = source.id;
  if (action.type === 'verify_claim' && action.claim_index !== null) link.dataset.claim = String(action.claim_index);
  return link;
}

/** "Show prompt" and the saved prompt it opens. */
function promptToggle(prompt: string): { toggle: HTMLButtonElement; prompt: HTMLElement } {
  const promptEl = createElement('div', { class: 'action-row__prompt' }, [prompt]);
  promptEl.hidden = true;
  const toggle = createElement(
    'button',
    { type: 'button', class: 'action-row__link action-row__toggle', 'aria-expanded': 'false' },
    ['Show prompt']
  );
  toggle.addEventListener('click', () => {
    promptEl.hidden = !promptEl.hidden;
    toggle.textContent = promptEl.hidden ? 'Show prompt' : 'Hide prompt';
    toggle.setAttribute('aria-expanded', String(!promptEl.hidden));
  });
  return { toggle, prompt: promptEl };
}

interface ActionRowOptions {
  animate?: boolean | undefined;
  /** Renders text and files as a message bubble (render.ts's own) */
  renderBody?: (message: Message) => HTMLElement;
}

export function addActionRowToUI(message: Message, container: HTMLElement, options?: ActionRowOptions): void {
  const action = message.action;
  if (!action) return;
  const messageEl = document.createElement('div');
  messageEl.className = `message user ${ROW_CLASS}`;
  messageEl.dataset.messageId = message.id;
  if (options?.animate) {
    messageEl.classList.add('message--entering');
    messageEl.addEventListener('animationend', () => messageEl.classList.remove('message--entering'), { once: true });
  }

  const view = rowView(action);
  const wrapper = createElement('div', { class: 'message-content-wrapper' });
  const icon = createElement('span', { class: 'action-row__icon' });
  setIcon(icon, view.icon);
  const rowEl = createElement('div', { class: 'action-row' }, [
    icon,
    createElement('span', { class: 'action-row__text' }, [view.text]),
  ]);
  const link = sourceLink(action, view.source);
  if (link) rowEl.append(link);
  wrapper.append(rowEl);

  if (action.type === 'quick_action') {
    const { toggle, prompt } = promptToggle(message.content.slice(0, action.prompt_length));
    rowEl.append(toggle);
    wrapper.append(prompt);
  }
  const content = shownContent(message, action);
  if (content !== null) {
    if ((content || message.files?.length) && options?.renderBody) {
      wrapper.append(options.renderBody({ ...message, content }));
    }
    wrapper.append(createMessageActions(message.id, message.created_at, null, null, 'user', null, { typed: false }));
  }
  applySendState(messageEl, wrapper, message.id, message.status);
  messageEl.appendChild(wrapper);
  container.appendChild(messageEl);
}

/** A sent message turned out to be an action (a typed yes that started a
 *  research run): its bubble becomes the action row, as after a reload. One
 *  sent as an action already is its row. */
export function replaceWithActionRow(message: Message): void {
  const bubble = document.querySelector<HTMLElement>(`.message.user:not(.${ROW_CLASS})[data-message-id="${message.id}"]`);
  if (!bubble || !message.action) return;
  const holder = document.createElement('div');
  addActionRowToUI(message, holder);
  if (holder.firstElementChild) bubble.replaceWith(holder.firstElementChild);
}

/** Scroll to an element and flash it for CLAIM_FLASH_MS. */
export function flashElement(target: HTMLElement, flashClass: string): void {
  target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  target.classList.add(flashClass);
  window.setTimeout(() => target.classList.remove(flashClass), CLAIM_FLASH_MS);
}

function onClick(e: Event): void {
  const link = (e.target as Element).closest<HTMLButtonElement>('.action-row__source');
  if (!link?.dataset.sourceId) return;
  const source = document.querySelector<HTMLElement>(`.message[data-message-id="${link.dataset.sourceId}"]`);
  if (!source) return;
  const claim = link.dataset.claim ? source.querySelector<HTMLElement>(`[data-claim="${link.dataset.claim}"]`) : null;
  if (claim) flashElement(claim, 'claim--flash');
  else flashElement(source, 'message--flash');
}

/** Delegated ↑ links on the message list (call once it exists). */
export function initActionRows(container = document.getElementById('messages')): void {
  if (!container || wired.has(container)) return;
  wired.add(container);
  container.addEventListener('click', onClick);
}
