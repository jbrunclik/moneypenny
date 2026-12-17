/**
 * The planner's top bar: Today and Planner chat jump within the page, More
 * holds what acts on it.
 */
import { showActionSheet } from '../components/ActionSheet';
import { renderChatHeader } from '../components/ChatHeader';
import { showConfirm } from '../components/Modal';
import { createElement, getElementById } from '../utils/dom';
import { CALENDAR_ICON, CHAT_ICON, DELETE_ICON, MORE_ICON, REFRESH_ICON, createIconButton, createIconElement } from '../utils/icons';
import { programmaticScrollToPosition } from '../utils/programmatic-scroll';

interface PlannerHeaderActions {
  /** Null without both Todoist and Calendar: there is nothing to plan */
  onPlanNextWeek: (() => void) | null;
  onRefresh: () => void;
  onClearChat: () => void;
}

/** Bring an element's top to where the first message stands, or go to the very top. */
function scrollTo(target: HTMLElement | null): void {
  const container = getElementById('messages');
  if (!container) return;
  const inset = parseFloat(getComputedStyle(container).scrollPaddingTop) || 0;
  const top = target ? target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - inset : 0;
  programmaticScrollToPosition(container, Math.max(0, top));
}

async function clearChat(onClearChat: () => void): Promise<void> {
  const confirmed = await showConfirm({
    title: 'Clear planner chat?',
    message: 'Today’s planner messages will be deleted. Your calendar and tasks stay as they are.',
    confirmLabel: 'Clear chat',
    danger: true,
  });
  if (confirmed) onClearChat();
}

export function renderPlannerHeader({ onPlanNextWeek, onRefresh, onClearChat }: PlannerHeaderActions): void {
  const today = createElement('button', { type: 'button', class: 'btn chat-header-link' }, ['Today']);
  today.addEventListener('click', () => scrollTo(null));

  const chat = createElement('button', { type: 'button', class: 'btn chat-header-link planner-chat-link', 'aria-label': 'Jump to planner chat' }, [
    createIconElement('chat-header-link-icon', CHAT_ICON),
    createElement('span', {}, ['Planner chat']),
  ]);
  chat.addEventListener('click', () => scrollTo(document.querySelector('.planner-chat-divider')));

  const more = createIconButton(
    { class: 'btn-icon chat-header-more', title: 'More', 'aria-label': 'More planner actions', 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => {
    showActionSheet(
      'Planner',
      [
        ...(onPlanNextWeek ? [{ label: 'Plan next week', icon: CALENDAR_ICON, onSelect: onPlanNextWeek }] : []),
        { label: 'Refresh planner', icon: REFRESH_ICON, onSelect: onRefresh },
        { label: 'Clear planner chat', icon: DELETE_ICON, danger: true, startsGroup: true, onSelect: () => void clearChat(onClearChat) },
      ],
      { anchor: more }
    );
  });

  renderChatHeader({ title: 'Planner', extraClass: 'chat-header--planner', actions: [today, chat, more] });
}
