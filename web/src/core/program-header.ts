/**
 * The programs' top bar: New program on the list, and in a program's chat the
 * way back and a More menu with what acts on the whole chat.
 */
import type { ProgramNamespace } from '../api/programs';
import { showActionSheet } from '../components/ActionSheet';
import { renderChatHeader } from '../components/ChatHeader';
import { showConfirm } from '../components/Modal';
import { createNewProgramButton, type Program } from '../components/ProgramsPage';
import { useStore } from '../state/store';
import { CLEAR_ICON, MORE_ICON, REFRESH_ICON, SLIDERS_ICON, createIconButton, type IconHtml } from '../utils/icons';
import { chatCostNote, chatInfoActions } from './chat-info';

/** A program chat can start over; a tutor calls it the next lesson. */
const RESTART: Record<ProgramNamespace, { label: string; icon: IconHtml; title: string; message: string; confirmLabel: string; danger: boolean }> = {
  sports: {
    label: 'Clear chat',
    icon: CLEAR_ICON,
    title: 'Clear this chat?',
    message: 'All its messages will be deleted. Your goals and progress are kept.',
    confirmLabel: 'Clear chat',
    danger: true,
  },
  language: {
    label: 'New lesson',
    icon: REFRESH_ICON,
    title: 'Start a new lesson?',
    message: 'The messages here will be cleared. Your vocabulary and level are kept.',
    confirmLabel: 'Start lesson',
    danger: false,
  },
};

export function renderProgramsHeader(title: string, onCreate: (() => void) | null): void {
  renderChatHeader({ title, actions: onCreate ? [createNewProgramButton(onCreate, 'btn chat-header-link chat-header-create')] : [] });
}

interface ProgramHeaderActions {
  onBack: () => void;
  onRestart: () => void;
  onQuickActions: () => void;
}

export function renderProgramHeader(namespace: ProgramNamespace, program: Program, { onBack, onRestart, onQuickActions }: ProgramHeaderActions): void {
  const restart = RESTART[namespace];
  const confirmRestart = async (): Promise<void> => {
    const { title, message, confirmLabel, danger } = restart;
    if (await showConfirm({ title, message, confirmLabel, danger })) onRestart();
  };
  const more = createIconButton(
    { type: 'button', class: 'btn-icon chat-header-more', title: 'More', 'aria-label': 'More program actions', 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => {
    const info = chatInfoActions();
    showActionSheet(
      program.name,
      [
        ...info,
        { label: 'Edit quick actions', icon: SLIDERS_ICON, startsGroup: info.length > 0, onSelect: onQuickActions },
        { label: restart.label, icon: restart.icon, danger: restart.danger, startsGroup: true, onSelect: () => void confirmRestart() },
      ],
      { anchor: more, note: chatCostNote(useStore.getState().currentConversation?.id) }
    );
  });
  renderChatHeader({ title: program.name, emoji: program.emoji, onBack, actions: [more] });
}
