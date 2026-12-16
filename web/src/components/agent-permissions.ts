/**
 * What an agent may do with each connection: a choice per connection, and what
 * that choice means. Only tools that need a permission are here; searching,
 * reading pages and the like are always available.
 */
import type { UserSettings } from '../types/api';
import { createElement } from '../utils/dom';

const ALL_TOOLS_GRANT = '*';
const WRITE_SUFFIX = ':write';

type Level = 'none' | 'use' | 'write';

interface Connection {
  id: string;
  name: string;
  /** The level that lets it in, and what it then does */
  use: { label: string; hint: string };
  /** A further level: it changes things without asking */
  write?: { label: string; hint: string };
}

const CONNECTIONS: Connection[] = [
  {
    id: 'todoist',
    name: 'Todoist',
    use: { label: 'Ask me first', hint: 'Reads your tasks. Asks before it adds or changes any.' },
    write: { label: 'No need to ask', hint: 'Reads, adds and changes your tasks on its own.' },
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar',
    use: { label: 'Ask me first', hint: 'Reads your calendar. Asks before it adds or changes any event.' },
    write: { label: 'No need to ask', hint: 'Reads, adds and changes events on its own.' },
  },
  { id: 'garmin_connect', name: 'Garmin', use: { label: 'Read only', hint: 'Reads your sleep, readiness and activities.' } },
  { id: 'whatsapp', name: 'WhatsApp', use: { label: 'Can write to me', hint: 'Sends you its results on WhatsApp.' } },
  { id: 'trigger_agent', name: 'Other agents', use: { label: 'Can start them', hint: 'Hands tasks to your other agents.' } },
];

export interface PermissionsField {
  element: HTMLElement;
  /** The grants to save; undefined leaves an agent with every tool as it is */
  grants: () => string[] | undefined;
  /** The connections it may use (what the prompt improver writes about) */
  tools: () => string[];
}

function levelIn(grants: string[], { id, write }: Connection): Level {
  const all = grants.includes(ALL_TOOLS_GRANT);
  if (write && (all || grants.includes(`${id}${WRITE_SUFFIX}`))) return 'write';
  return all || grants.includes(id) ? 'use' : 'none';
}

function connectionRow(connection: Connection, level: Level, onChange: () => void): { row: HTMLElement; select: HTMLSelectElement } {
  const { id, name, use, write } = connection;
  const option = (value: Level, label: string): HTMLOptionElement =>
    createElement('option', { value, ...(value === level ? { selected: '' } : {}) }, [label]);
  const select = createElement('select', { id: `agent-permission-${id}`, class: 'field-input', 'data-tool': id, 'aria-describedby': `agent-permission-${id}-hint` }, [
    option('none', 'No access'),
    option('use', use.label),
    ...(write ? [option('write', write.label)] : []),
  ]);
  const hint = createElement('span', { class: 'field-hint', id: `agent-permission-${id}-hint` });
  const showHint = (): void => {
    hint.textContent = select.value === 'write' ? (write?.hint ?? '') : select.value === 'use' ? use.hint : '';
  };
  select.addEventListener('change', () => {
    showHint();
    onChange();
  });
  showHint();
  return { row: createElement('div', { class: 'agent-permission' }, [createElement('label', { class: 'field-label', for: select.id }, [name]), select, hint]), select };
}

/** WhatsApp shows only when it is set up and the user gave their number. */
export function createPermissionsField(grants: string[], settings: UserSettings | null): PermissionsField {
  const shown = CONNECTIONS.filter(({ id }) => id !== 'whatsapp' || (settings?.whatsapp_available && settings.whatsapp_phone));
  const shownIds = new Set(shown.map(({ id }) => id));
  // What the choices cannot show (set by talking or an approval) is kept on save
  const hidden = grants.filter((grant) => grant !== ALL_TOOLS_GRANT && !shownIds.has(grant.replace(WRITE_SUFFIX, '')));
  const everyTool = grants.includes(ALL_TOOLS_GRANT);
  let touched = false;
  const rows = shown.map((connection) =>
    connectionRow(connection, levelIn(grants, connection), () => {
      touched = true;
    })
  );
  const tools = (): string[] => rows.filter(({ select }) => select.value !== 'none').map(({ select }) => select.dataset.tool ?? '');
  return {
    element: createElement('div', { class: 'agent-permissions' }, [
      createElement('h4', { class: 'field-label' }, ['Permissions']),
      everyTool &&
        createElement('p', { class: 'field-hint' }, ['It can use every tool, also ones not listed here. Changing a choice limits it to these.']),
      ...rows.map(({ row }) => row),
    ]),
    tools,
    grants: () => {
      if (everyTool && !touched) return undefined;
      const writes = rows.filter(({ select }) => select.value === 'write').map(({ select }) => `${select.dataset.tool}${WRITE_SUFFIX}`);
      return [...tools(), ...writes, ...hidden];
    },
  };
}
