import { rouvy } from '../../api/integrations';
import { useStore } from '../../state/store';
import type { RouvyStatus } from '../../types/api';
import { toast } from '../Toast';
import { confirmDisconnect, log, rerenderService, rowButton, serviceRow, signInForm } from './shared';

// UI-local (F2): the sign-in form is open
let signingIn = false;

/** Adopt a freshly fetched status (store: settings slice) and close the sign-in. */
export function resetRouvyState(status: RouvyStatus | null): void {
  useStore.getState().setIntegrationStatus('rouvy', status);
  signingIn = false;
}

function show(): void {
  rerenderService('rouvy', renderRouvyRow());
}

function toggleSignIn(open: boolean): void {
  signingIn = open;
  show();
  if (open) document.getElementById('rouvy-email')?.focus();
}

/** Sign in (ROUVY has no code step). */
function credentialsForm(): HTMLFormElement {
  return signInForm({
    className: 'rouvy-sign-in',
    fields: [
      { id: 'rouvy-email', label: 'ROUVY email', type: 'email', autocomplete: 'email' },
      { id: 'rouvy-password', label: 'ROUVY password', type: 'password', autocomplete: 'current-password' },
    ],
    note: 'Your password is stored encrypted, so the connection can renew itself.',
    submitLabel: 'Connect ROUVY',
    busyLabel: 'Connecting…',
    missing: 'Enter both your email and your password.',
    failed: 'Couldn’t connect to ROUVY. Check your email and password.',
    onSubmit: async ([email = '', password = '']) => {
      await rouvy.connect(email, password);
      resetRouvyState({ connected: true, connected_at: new Date().toISOString(), needs_reconnect: false });
      show();
      toast.success('ROUVY connected');
      log.info('Rouvy connected');
    },
    onCancel: () => toggleSignIn(false),
  });
}

async function disconnect(): Promise<void> {
  if (!(await confirmDisconnect('ROUVY'))) return;
  try {
    await rouvy.disconnect();
    resetRouvyState({ connected: false, connected_at: null, needs_reconnect: false });
    show();
    toast.success('ROUVY disconnected');
    log.info('Rouvy disconnected');
  } catch (error) {
    log.error('Failed to disconnect Rouvy', { error });
    toast.error('Couldn’t disconnect ROUVY. Try again.');
  }
}

export function renderRouvyRow(): HTMLElement {
  const status = useStore.getState().integrationStatuses.rouvy;
  const row = { id: 'rouvy', name: 'ROUVY' };
  if (status === null) {
    return serviceRow({ ...row, state: 'unknown', status: 'Couldn’t check the connection.' });
  }
  const expired = status.connected && status.needs_reconnect;
  const disconnectButton = rowButton('rouvy-disconnect', 'Disconnect', () => void disconnect());
  if (status.connected && !expired) {
    return serviceRow({
      ...row,
      state: 'connected',
      status: 'Connected',
      detail: 'Indoor training sessions',
      actions: [disconnectButton],
    });
  }
  return serviceRow({
    ...row,
    state: expired ? 'attention' : 'off',
    status: expired ? 'Sign in again to send workouts.' : 'Not connected',
    detail: 'Indoor training sessions',
    actions: signingIn
      ? []
      : [
          rowButton('rouvy-connect', expired ? 'Reconnect ROUVY' : 'Connect', () => toggleSignIn(true), 'primary'),
          ...(expired ? [disconnectButton] : []),
        ],
    body: signingIn ? credentialsForm() : null,
  });
}
