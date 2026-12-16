/**
 * The agents' top bar: New agent on the page, and in an agent's chat the way
 * back, Run now and a More menu with what acts on the whole chat.
 */
import { showActionSheet } from '../components/ActionSheet';
import { createNewAgentButton } from '../components/NewAgentButton';
import { renderChatHeader } from '../components/ChatHeader';
import { useStore } from '../state/store';
import { EDIT_ICON, MORE_ICON, PLAY_ICON, SETTINGS_ICON, createIconButton, createIconElement } from '../utils/icons';
import { createElement } from '../utils/dom';
import { chatCostNote, chatInfoActions } from './chat-info';

export function renderAgentsHeader(onCreate: () => void): void {
  renderChatHeader({ title: 'Agents', actions: [createNewAgentButton(onCreate, 'btn chat-header-link chat-header-create')] });
}

interface AgentHeaderActions {
  onBack: () => void;
  onRun: () => void;
  onEdit: () => void;
  /** Settings manages it, not the editor */
  builtIn: boolean;
}

export function renderAgentHeader(name: string, { onBack, onRun, onEdit, builtIn }: AgentHeaderActions): void {
  const run = createElement('button', { type: 'button', class: 'btn chat-header-link chat-header-create agent-run', 'aria-label': 'Run now' }, [
    createIconElement('chat-header-link-icon', PLAY_ICON),
    createElement('span', {}, ['Run now']),
  ]);
  run.addEventListener('click', onRun);

  const more = createIconButton(
    { type: 'button', class: 'btn-icon chat-header-more', title: 'More', 'aria-label': 'More agent actions', 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => {
    const info = chatInfoActions();
    const edit = builtIn ? { label: 'Change in Settings', icon: SETTINGS_ICON } : { label: 'Edit agent', icon: EDIT_ICON };
    showActionSheet(name, [...info, { ...edit, startsGroup: info.length > 0, onSelect: onEdit }], {
      anchor: more,
      note: chatCostNote(useStore.getState().currentConversation?.id),
    });
  });
  renderChatHeader({ title: name, onBack, actions: [run, more] });
}
