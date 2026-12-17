import { calendar } from '../../api/integrations';
import { ApiError } from '../../api/http';
import { initialCalendarChoice } from '../../state/slices/settings';
import { useStore } from '../../state/store';
import type { Calendar } from '../../types/api';
import { createElement } from '../../utils/dom';
import { createDisclosure } from '../Disclosure';
import { createLoadingLine } from '../PageParts';
import { renderConversationsList } from '../Sidebar';
import { toast } from '../Toast';
import { confirmDisconnect, hint, log, rerenderService, rowButton, serviceRow } from './shared';

export const CALENDAR_STATE_KEY = 'calendar-oauth-state';

/** The calendars to choose from and the chosen ones (store: settings slice). */
const choice = () => useStore.getState().calendarChoice;
const updateChoice = (changes: Partial<ReturnType<typeof choice>>): void =>
  useStore.getState().updateCalendarChoice(changes);

// A plain CSS colour from the server: #rgb, #rrggbb(aa) or rgb()/rgba() of numbers
const CSS_COLOR_PATTERN = /^(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\(\s*\d{1,3}(\s*,\s*\d{1,3}){2}(\s*,\s*(0|1|0?\.\d+))?\s*\))$/i;

/** The calendar's colour dot; none when the server's value is not a plain colour. */
function colorDot(color: string | null | undefined): HTMLElement | null {
  if (!color || !CSS_COLOR_PATTERN.test(color)) return null;
  const dot = createElement('span', { class: 'calendar-color-dot' });
  dot.style.backgroundColor = color;
  return dot;
}

/** What the user may do in a calendar of someone else's. */
const ACCESS_LABELS: Record<string, string> = {
  writer: 'Can edit',
  reader: 'View only',
  freeBusyReader: 'Free or busy only',
};

function calendarItem(cal: Calendar): HTMLElement {
  const main = cal.primary || cal.id === 'primary';
  const box = createElement('input', {
    type: 'checkbox',
    class: 'calendar-checkbox',
    'data-calendar-id': cal.id,
    ...(main || choice().selectedIds.includes(cal.id) ? { checked: '' } : {}),
    ...(main ? { disabled: '' } : {}), // the main calendar is always on
  });
  const note = main ? 'Main calendar, always on' : ACCESS_LABELS[cal.access_role];
  return createElement('label', { class: 'calendar-item', 'data-calendar-id': cal.id }, [
    box,
    colorDot(cal.background_color),
    createElement('span', { class: 'calendar-name' }, [cal.summary]),
    !!note && createElement('span', { class: 'field-hint' }, [note]),
  ]);
}

const countText = (n: number): string => (n === 1 ? '1 calendar' : `${n} calendars`);

/** Which calendars the planner and the assistant read, folded under the row. */
function calendarPicker(): HTMLElement | null {
  const { calendars, selectedIds, loading, error } = choice();
  if (loading) return createLoadingLine('Loading calendars…');
  if (error || !calendars) return null; // the row says so and offers Retry
  if (calendars.length === 0) return hint('This account has no calendars yet.');
  const save = rowButton('calendar-save', 'Save selection', (button) => void saveSelection(button), 'primary');
  save.disabled = true;
  const list = createElement('div', { class: 'calendar-list', role: 'group', 'aria-label': 'Calendars to show' }, calendars.map(calendarItem));
  const fold = createDisclosure(['Calendars shown'], [list, save], {
    detail: countText(selectedIds.length),
    className: 'calendar-picker',
  });
  list.addEventListener('change', () => {
    const picked = [...list.querySelectorAll<HTMLInputElement>('.calendar-checkbox')]
      .filter((box) => box.checked)
      .flatMap((box) => box.dataset.calendarId ?? []);
    updateChoice({ selectedIds: picked });
    save.disabled = picked.length === 0;
    const detail = fold.querySelector('.disclosure-detail');
    if (detail) detail.textContent = countText(picked.length);
  });
  return fold;
}

/** Fetch the user's calendars and the chosen ones into the row. */
export async function loadCalendarSelection(): Promise<void> {
  updateChoice({ loading: true });
  show();
  try {
    const [available, selected] = await Promise.all([calendar.listCalendars(), calendar.getSelectedCalendars()]);
    updateChoice({ calendars: available.calendars, error: null, selectedIds: selected.calendar_ids });
    log.debug('Calendars loaded', { available: available.calendars.length, selected: selected.calendar_ids.length });
  } catch (err) {
    log.error('Failed to fetch calendars', { error: err });
    // The saved selection stays as it is. The server's words say what to do
    // ("... Please reconnect.")
    updateChoice({
      calendars: [],
      error: err instanceof ApiError && err.message ? err.message : 'Couldn’t load your calendars.',
    });
  } finally {
    updateChoice({ loading: false });
    show();
  }
}

async function saveSelection(button: HTMLButtonElement): Promise<void> {
  const { calendars, selectedIds } = choice();
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    // The main calendar goes by the name "primary", not its own id
    const main = calendars?.find((cal) => cal.primary);
    await calendar.updateSelectedCalendars(selectedIds.map((id) => (main && id === main.id ? 'primary' : id)));
    toast.success(`Showing events from ${countText(selectedIds.length)}`);
    log.info('Calendar selection updated', { count: selectedIds.length });
  } catch (error) {
    log.error('Failed to save calendar selection', { error });
    toast.error('Couldn’t save your calendars. Try again.');
    button.disabled = false;
  }
  button.textContent = 'Save selection';
}

/** Off to Google's own sign-in page; oauth.ts finishes when it comes back. */
async function connect(button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  button.textContent = 'Opening Google…';
  try {
    const { auth_url, state } = await calendar.getAuthUrl();
    sessionStorage.setItem(CALENDAR_STATE_KEY, state);
    window.location.href = auth_url;
  } catch (error) {
    log.error('Failed to start Google Calendar OAuth', { error });
    toast.error('Google sign-in is unavailable. Try again later.');
    show();
  }
}

async function disconnect(): Promise<void> {
  if (!(await confirmDisconnect('Google Calendar'))) return;
  try {
    await calendar.disconnect();
    const store = useStore.getState();
    store.setIntegrationStatus('calendar', {
      connected: false,
      calendar_email: null,
      connected_at: null,
      needs_reconnect: false,
    });
    store.updateCalendarChoice(initialCalendarChoice());
    show();
    // The sidebar's Planner entry goes with it
    if (store.user) {
      store.setUser({ ...store.user, calendar_connected: false });
      renderConversationsList();
    }
    toast.success('Google Calendar disconnected');
    log.info('Google Calendar disconnected');
  } catch (error) {
    log.error('Failed to disconnect Google Calendar', { error });
    toast.error('Couldn’t disconnect Google Calendar. Try again.');
  }
}

function show(): void {
  rerenderService('calendar', renderCalendarRow());
}

export function renderCalendarRow(): HTMLElement {
  const status = useStore.getState().integrationStatuses.calendar;
  const row = { id: 'calendar', name: 'Google Calendar' };
  if (status === null) {
    return serviceRow({ ...row, state: 'unknown', status: 'Couldn’t check the connection.' });
  }
  const expired = status.connected && status.needs_reconnect;
  const disconnectButton = rowButton('calendar-disconnect', 'Disconnect', () => void disconnect());
  if (status.connected && !expired) {
    const { error } = choice();
    const retry = rowButton('calendar-retry', 'Retry', () => void loadCalendarSelection());
    retry.setAttribute('aria-label', 'Retry loading calendars');
    return serviceRow({
      ...row,
      state: 'connected',
      status: 'Connected',
      detail: error ?? (['Events and free time', status.calendar_email].filter(Boolean).join(' · ')),
      actions: error ? [retry, disconnectButton] : [disconnectButton],
      body: calendarPicker(),
    });
  }
  return serviceRow({
    ...row,
    state: expired ? 'attention' : 'off',
    status: expired ? 'Sign in again to see your events.' : 'Not connected',
    detail: 'Events and free time',
    actions: [
      rowButton('calendar-connect', expired ? 'Reconnect Google' : 'Connect', (b) => void connect(b), 'primary'),
      ...(expired ? [disconnectButton] : []),
    ],
  });
}
