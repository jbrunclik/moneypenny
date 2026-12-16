/**
 * When an agent runs: by hand only, at a time every day or every week, or in
 * the user's own words ("weekdays at 9:00", also a cron). What was understood
 * shows under it as the next run; until it is, there is nothing to save.
 */
import { SCHEDULE_PARSE_DELAY_MS } from '../config';
import { createElement } from '../utils/dom';
import { describeCron, isValidCron, nextCronRun, parseScheduleText, simpleSchedule, toCron } from '../utils/cron';
import { CLOCK_ICON, createIconElement } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { formatMoment, zoneCity } from '../utils/relative-time';

const log = createLogger('agent-schedule');

type Mode = 'manual' | 'daily' | 'weekly' | 'custom';

const MODES: [Mode, string][] = [
  ['manual', 'Manual'],
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['custom', 'Custom'],
];
const WEEKDAYS: [number, string][] = [
  [1, 'Monday'],
  [2, 'Tuesday'],
  [3, 'Wednesday'],
  [4, 'Thursday'],
  [5, 'Friday'],
  [6, 'Saturday'],
  [0, 'Sunday'],
];
const DEFAULT_TIME = '09:00';
const DEFAULT_WEEKDAY = 1;
const UNRESOLVED = 'Schedule unresolved. Enter a day and time, like Friday at 17:00.';

/** Reads what the browser cannot (api/assist.ts): a cron, or null */
type ScheduleReader = (text: string) => Promise<string | null>;

export interface ScheduleField {
  element: HTMLElement;
  /** '' runs by hand only; null while the words are not understood. Waits for a reading under way. */
  value: () => Promise<string | null>;
  /** Show why it cannot be saved */
  showError: () => void;
  /** The time zone changed: the next run is another moment */
  update: () => void;
}

interface ScheduleFieldOptions {
  cron: string;
  timeZone: () => string;
  read: ScheduleReader;
  /** Runs with what is now set (the cron, or null), for the cron shown elsewhere */
  onChange: (cron: string | null) => void;
}

function startMode(cron: string): Mode {
  if (!cron) return 'manual';
  const simple = simpleSchedule(cron);
  if (!simple) return 'custom';
  if (!simple.weekdays) return 'daily';
  return simple.weekdays.length === 1 ? 'weekly' : 'custom';
}

function labelled(label: string, input: HTMLElement): HTMLElement {
  return createElement('div', { class: 'field' }, [createElement('label', { class: 'field-label', for: input.id }, [label]), input]);
}

/** The fields the modes show: a time, a weekday, and the user's own words. */
function createInputs(cron: string, mode: Mode): { time: HTMLInputElement; day: HTMLSelectElement; words: HTMLInputElement } {
  const simple = simpleSchedule(cron);
  const time = createElement('input', { type: 'time', id: 'agent-time', class: 'field-input', value: simple?.time ?? DEFAULT_TIME });
  const day = createElement(
    'select',
    { id: 'agent-day', class: 'field-input' },
    WEEKDAYS.map(([value, label]) =>
      createElement('option', { value: String(value), ...(value === (simple?.weekdays?.[0] ?? DEFAULT_WEEKDAY) ? { selected: '' } : {}) }, [label])
    )
  );
  const words = createElement('input', {
    type: 'text',
    id: 'agent-custom-schedule',
    class: 'field-input',
    autocomplete: 'off',
    placeholder: 'Friday at 17:00',
    'aria-label': 'When it runs, in your words',
    'aria-describedby': 'agent-next-run',
    value: mode === 'custom' ? describeCron(cron) : '',
  });
  return { time, day, words };
}

function createModes(): HTMLElement {
  return createElement(
    'div',
    { class: 'segments', role: 'group', 'aria-labelledby': 'agent-schedule-label' },
    MODES.map(([value, label]) => createElement('button', { type: 'button', class: 'segment', 'data-mode': value }, [label]))
  );
}

/** The next run in words, on the agent's own clock. */
function nextRun(next: Date, zone: string): Node[] {
  return [
    createIconElement('agent-next-run-icon', CLOCK_ICON),
    createElement('span', {}, ['Next run · ', createElement('strong', {}, [formatMoment(next, zone)]), ` · ${zoneCity(zone)}`]),
  ];
}

export function createScheduleField({ cron, timeZone, read, onChange }: ScheduleFieldOptions): ScheduleField {
  let mode = startMode(cron);
  let resolved: string | null = cron;
  let reading: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const { time, day, words } = createInputs(cron, mode);
  const fields = createElement('div', { class: 'agent-when' });
  const preview = createElement('p', { class: 'agent-next-run', id: 'agent-next-run', 'aria-live': 'polite' });
  const segments = createModes();

  const say = (content: string | Node[], error = false): void => {
    preview.classList.toggle('field-error', error);
    preview.replaceChildren(...(typeof content === 'string' ? [content] : content));
  };

  const showNextRun = (): void => {
    if (mode === 'manual') return say('Runs only when you press Run now.');
    if (resolved === null) return say(reading || !words.value.trim() ? 'For example: weekdays at 9:00' : UNRESOLVED);
    const zone = timeZone();
    const next = nextCronRun(resolved, zone);
    if (next) say(nextRun(next, zone));
    else say('This schedule never comes.', true);
  };

  const set = (value: string | null): void => {
    resolved = value;
    showNextRun();
    onChange(value);
  };

  /** Ask the server about words the browser does not know; an edit meanwhile wins. */
  const readWords = (): void => {
    clearTimeout(timer);
    const text = words.value.trim();
    if (mode !== 'custom' || !text || resolved !== null || reading) return;
    say('Reading the schedule…');
    reading = read(text)
      .catch((error: unknown) => {
        log.warn('Failed to read the schedule', { error });
        return null;
      })
      .then((found) => {
        reading = null;
        if (words.value.trim() !== text) return readWords(); // edited meanwhile
        if (mode !== 'custom') return;
        set(found && isValidCron(found) ? found : null);
        if (resolved === null) say(UNRESOLVED, true);
      });
  };

  const onFields = (): void => {
    clearTimeout(timer);
    if (mode === 'manual') return set('');
    if (mode === 'custom') {
      set(parseScheduleText(words.value));
      if (resolved === null && words.value.trim()) timer = setTimeout(readWords, SCHEDULE_PARSE_DELAY_MS);
      return;
    }
    set(time.value ? toCron({ time: time.value, weekdays: mode === 'weekly' ? [Number(day.value)] : null }) : null);
  };

  const showMode = (): void => {
    for (const button of segments.querySelectorAll<HTMLElement>('.segment')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
    if (mode === 'custom') fields.replaceChildren(words);
    else fields.replaceChildren(...(mode === 'weekly' ? [labelled('Day', day)] : []), ...(mode === 'manual' ? [] : [labelled('Time', time)]));
  };

  segments.addEventListener('click', (e) => {
    const next = (e.target as HTMLElement).closest<HTMLElement>('.segment')?.dataset.mode as Mode | undefined;
    if (!next || next === mode) return;
    // Custom starts from what was set
    if (next === 'custom' && resolved) words.value = describeCron(resolved);
    mode = next;
    showMode();
    onFields();
  });
  for (const input of [time, day, words]) input.addEventListener('input', onFields);
  words.addEventListener('blur', readWords);
  words.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    readWords();
  });

  showMode();
  showNextRun();
  return {
    element: createElement('div', { class: 'agent-schedule' }, [
      createElement('h4', { class: 'field-label', id: 'agent-schedule-label' }, ['Schedule']),
      segments,
      fields,
      preview,
    ]),
    update: showNextRun,
    showError: () => {
      say(mode === 'custom' ? UNRESOLVED : 'Choose a time for the next run.', true);
      (mode === 'custom' ? words : time).focus();
    },
    value: async () => {
      readWords();
      while (reading) await reading;
      return resolved;
    },
  };
}
