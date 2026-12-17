import { todoist } from '../../api/integrations';
import { useStore } from '../../state/store';
import { renderConversationsList } from '../Sidebar';
import { toast } from '../Toast';
import { confirmDisconnect, log, rerenderService, rowButton, serviceRow } from './shared';

export const TODOIST_STATE_KEY = 'todoist-oauth-state';

/** Off to Todoist's own sign-in page; oauth.ts finishes when it comes back. */
async function connect(button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  button.textContent = 'Opening Todoist…';
  try {
    const { auth_url, state } = await todoist.getAuthUrl();
    // Checked when the user returns
    sessionStorage.setItem(TODOIST_STATE_KEY, state);
    window.location.href = auth_url;
  } catch (error) {
    log.error('Failed to start Todoist OAuth', { error });
    toast.error('Todoist sign-in is unavailable. Try again later.');
    show();
  }
}

async function disconnect(): Promise<void> {
  if (!(await confirmDisconnect('Todoist'))) return;
  try {
    await todoist.disconnect();
    const store = useStore.getState();
    store.setIntegrationStatus('todoist', {
      connected: false,
      todoist_email: null,
      connected_at: null,
      needs_reconnect: false,
    });
    show();
    // The sidebar's Planner entry goes with it
    if (store.user) {
      store.setUser({ ...store.user, todoist_connected: false });
      renderConversationsList();
    }
    toast.success('Todoist disconnected');
    log.info('Todoist disconnected');
  } catch (error) {
    log.error('Failed to disconnect Todoist', { error });
    toast.error('Couldn’t disconnect Todoist. Try again.');
  }
}

function show(): void {
  rerenderService('todoist', renderTodoistRow());
}

export function renderTodoistRow(): HTMLElement {
  const status = useStore.getState().integrationStatuses.todoist;
  const row = { id: 'todoist', name: 'Todoist' };
  if (status === null) {
    return serviceRow({ ...row, state: 'unknown', status: 'Couldn’t check the connection.' });
  }
  const expired = status.connected && status.needs_reconnect;
  const disconnectButton = rowButton('todoist-disconnect', 'Disconnect', () => void disconnect());
  if (status.connected && !expired) {
    return serviceRow({
      ...row,
      state: 'connected',
      status: 'Connected',
      detail: ['Tasks and due dates', status.todoist_email].filter(Boolean).join(' · '),
      actions: [disconnectButton],
    });
  }
  return serviceRow({
    ...row,
    state: expired ? 'attention' : 'off',
    status: expired ? 'Sign in again to see your tasks.' : 'Not connected',
    detail: 'Tasks and due dates',
    actions: [
      rowButton('todoist-connect', expired ? 'Reconnect Todoist' : 'Connect', (b) => void connect(b), 'primary'),
      ...(expired ? [disconnectButton] : []),
    ],
  });
}
