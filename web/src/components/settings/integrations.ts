import { createElement } from '../../utils/dom';
import {
  isLocationSharingEnabled,
  requestLocationFix,
  setLocationSharingEnabled,
} from '../../utils/location';
import { createDisclosure } from '../Disclosure';
import { switchRow } from '../form-parts';
import { toast } from '../Toast';
import { renderCalendarRow } from './calendar';
import { renderGarminRow } from './garmin';
import { renderRouvyRow } from './rouvy';
import { hint, settingsGroup } from './shared';
import { renderTodoistRow } from './todoist';

const LOCATION_PROBLEMS = {
  unsupported: 'This browser does not share its location.',
  denied: 'Location is blocked. Allow it for this site in your browser settings, then try again.',
  unavailable: 'Your device couldn’t tell where it is. Check that location services are on.',
  timeout: 'Finding your location took too long. Try again.',
} as const;

/**
 * Location sharing applies at once, on this device only. Turning it on asks
 * for a fix right away, so the browser's question (and a refusal) comes now,
 * not when a message is sent.
 */
function locationRow(): HTMLElement {
  const { element, input } = switchRow(
    'location-sharing-enabled',
    isLocationSharingEnabled(),
    'Share this device’s location',
    'For suggestions near you and routes. Sent with your messages, never stored.'
  );
  input.addEventListener('change', () => {
    setLocationSharingEnabled(input.checked);
    if (!input.checked) return;
    void requestLocationFix().then((result) => {
      if (result.ok) {
        toast.success('Location sharing is on');
        return;
      }
      toast.error(LOCATION_PROBLEMS[result.reason]);
      setLocationSharingEnabled(false);
      input.checked = false;
    });
  });
  return element;
}

export function renderIntegrationsSection(): HTMLElement[] {
  return [
    settingsGroup('Connected services', [
      createElement('ul', { class: 'service-list' }, [
        renderGarminRow(),
        renderCalendarRow(),
        renderTodoistRow(),
        renderRouvyRow(),
      ]),
      createDisclosure(['What Moneypenny can change'], [
        hint('In a chat, Moneypenny adds or changes your tasks, events and workouts when you ask for it.'),
        hint('An agent that runs on its own can do so only if you allowed it in that agent’s permissions.'),
      ]),
    ]),
    settingsGroup('Location', [locationRow()], 'location'),
  ];
}
