import { garmin } from '../../api/integrations';
import { useStore } from '../../state/store';
import type { GarminStatus } from '../../types/api';
import { toast } from '../Toast';
import { confirmDisconnect, log, rerenderService, rowButton, serviceRow, signInForm } from './shared';

const DISCONNECTED: GarminStatus = { connected: false, connected_at: null, needs_reconnect: false };

/** The status and whether the login waits for a code (store: settings slice). */
function setGarmin(status: GarminStatus | null, mfaRequired: boolean): void {
  const store = useStore.getState();
  store.setIntegrationStatus('garmin', status);
  store.setGarminMfaRequired(mfaRequired);
}

/**
 * Credentials kept in memory while we wait for the MFA code: the backend runs
 * one full login per request (no cross-request state), so they go again with
 * the code. Dropped once the code is accepted or the step is cancelled. Kept
 * here, out of the shared store, so the password lives only as long as that.
 */
// UI-local (F2): the password must not reach the shared store
let pendingCredentials: { email: string; password: string } | null = null;
// UI-local (F2): the sign-in form is open
let signingIn = false;

/** Adopt a freshly fetched status and drop any half-finished sign-in. */
export function resetGarminState(status: GarminStatus | null): void {
  setGarmin(status, false);
  pendingCredentials = null;
  signingIn = false;
}

function show(): void {
  rerenderService('garmin', renderGarminRow());
}

function openSignIn(): void {
  signingIn = true;
  show();
  document.getElementById('garmin-email')?.focus();
}

function closeSignIn(): void {
  signingIn = false;
  pendingCredentials = null;
  useStore.getState().setGarminMfaRequired(false);
  show();
}

function connected(): void {
  resetGarminState({ connected: true, connected_at: new Date().toISOString(), needs_reconnect: false });
  show();
  toast.success('Garmin connected');
  log.info('Garmin connected');
}

function codeForm(): HTMLFormElement {
  return signInForm({
    className: 'garmin-code',
    intro: 'Garmin sent you a verification code. Look in your email or authenticator app.',
    fields: [{ id: 'garmin-code', label: 'Verification code', type: 'text', autocomplete: 'one-time-code', maxLength: 10 }],
    submitLabel: 'Verify',
    busyLabel: 'Verifying…',
    missing: 'Enter the code from Garmin.',
    failed: 'That code did not work. Try again.',
    onSubmit: async ([code = '']) => {
      if (!pendingCredentials) {
        closeSignIn();
        openSignIn();
        return;
      }
      await garmin.submitMfa(pendingCredentials.email, pendingCredentials.password, code);
      connected();
    },
    onCancel: closeSignIn,
  });
}

function credentialsForm(): HTMLFormElement {
  return signInForm({
    className: 'garmin-sign-in',
    fields: [
      { id: 'garmin-email', label: 'Garmin email', type: 'email', autocomplete: 'email' },
      { id: 'garmin-password', label: 'Garmin password', type: 'password', autocomplete: 'current-password' },
    ],
    note: 'Your password is used to sign in once and is never stored.',
    submitLabel: useStore.getState().integrationStatuses.garmin?.needs_reconnect ? 'Reconnect Garmin' : 'Connect Garmin',
    busyLabel: 'Connecting…',
    missing: 'Enter both your email and your password.',
    failed: 'Couldn’t connect to Garmin. Check your email and password.',
    onSubmit: async ([email = '', password = '']) => {
      const result = await garmin.connect(email, password);
      if (!result.mfa_required) {
        connected();
        return;
      }
      pendingCredentials = { email, password };
      useStore.getState().setGarminMfaRequired(true);
      show();
      document.getElementById('garmin-code')?.focus();
    },
    onCancel: closeSignIn,
  });
}

async function disconnect(): Promise<void> {
  if (!(await confirmDisconnect('Garmin'))) return;
  try {
    await garmin.disconnect();
    resetGarminState({ ...DISCONNECTED });
    show();
    toast.success('Garmin disconnected');
    log.info('Garmin disconnected');
  } catch (error) {
    log.error('Failed to disconnect Garmin', { error });
    toast.error('Couldn’t disconnect Garmin. Try again.');
  }
}

export function renderGarminRow(): HTMLElement {
  const { integrationStatuses, garminMfaRequired } = useStore.getState();
  const status = integrationStatuses.garmin;
  const row = { id: 'garmin', name: 'Garmin' };
  if (status === null) {
    return serviceRow({ ...row, state: 'unknown', status: 'Couldn’t check the connection.' });
  }
  const expired = status.connected && status.needs_reconnect;
  const body = garminMfaRequired ? codeForm() : signingIn ? credentialsForm() : null;
  const disconnectButton = rowButton('garmin-disconnect', 'Disconnect', () => void disconnect());
  if (status.connected && !expired) {
    return serviceRow({
      ...row,
      state: 'connected',
      status: 'Connected',
      detail: 'Training, sleep and recovery',
      actions: [disconnectButton],
    });
  }
  return serviceRow({
    ...row,
    state: expired ? 'attention' : 'off',
    status: expired ? 'Sign in again to sync workouts.' : 'Not connected',
    detail: 'Training, sleep and recovery',
    actions: body
      ? []
      : [
          rowButton('garmin-connect', expired ? 'Reconnect Garmin' : 'Connect', openSignIn, 'primary'),
          ...(expired ? [disconnectButton] : []),
        ],
    body,
  });
}
