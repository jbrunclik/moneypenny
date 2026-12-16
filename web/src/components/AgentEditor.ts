/**
 * The agent editor: a new agent, a chat's check becoming one, or an agent's
 * settings. What it should do comes first, then when and with what; the rest
 * is under Advanced. Styles: components/form.css, agents.css.
 */
import { ApiError } from '../api/http';
import { aiAssist } from '../api/assist';
import { jobs } from '../api/jobs';
import { settings } from '../api/settings';
import { useStore } from '../state/store';
import type { AgentDraft, CreateJobRequest, JobDetail, UpdateJobRequest, UserSettings } from '../types/api';
import { createElement } from '../utils/dom';
import { SPARKLES_ICON, createIconElement } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { zoneCity } from '../utils/relative-time';
import { openDialog } from './Dialog';
import { createDisclosure } from './Disclosure';
import { showConfirm } from './Modal';
import { toast } from './Toast';
import { createPermissionsField, type PermissionsField } from './agent-permissions';
import { createScheduleField, type ScheduleField } from './agent-schedule';

const log = createLogger('agent-editor');

const DIALOG_ID = 'agent-editor';
const INSTRUCTIONS_ROWS = '5';

/** What the form opens with: the agent being edited, a chat item's draft, or nothing. */
type FormStart = Partial<
  Pick<
    JobDetail,
    'name' | 'description' | 'instructions' | 'schedule' | 'timezone' | 'enabled' | 'fresh_context' | 'grants' | 'model' | 'budget_usd'
  >
>;

const TIME_ZONES = [
  'Europe/Prague',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Australia/Sydney',
  'UTC',
];

interface Field<T extends HTMLElement> {
  element: HTMLElement;
  input: T;
  /** '' clears it */
  setError: (text: string) => void;
}

function field<T extends HTMLElement>(label: string, input: T, { hint, action }: { hint?: string; action?: HTMLElement } = {}): Field<T> {
  const error = createElement('p', { class: 'field-error', id: `${input.id}-error`, role: 'alert' });
  input.setAttribute('aria-describedby', error.id);
  const head = createElement('label', { class: 'field-label', for: input.id }, [label]);
  const setError = (text: string): void => {
    error.textContent = text;
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };
  input.addEventListener('input', () => setError(''));
  return {
    input,
    setError,
    element: createElement('div', { class: 'field' }, [
      action ? createElement('div', { class: 'agent-field-head' }, [head, action]) : head,
      input,
      !!hint && createElement('span', { class: 'field-hint' }, [hint]),
      error,
    ]),
  };
}

function textarea(attributes: Record<string, string>, value: string): HTMLTextAreaElement {
  const el = createElement('textarea', { class: 'field-input', ...attributes });
  el.value = value;
  return el;
}

function textInput(attributes: Record<string, string>, value: string): HTMLInputElement {
  return createElement('input', { type: 'text', class: 'field-input', autocomplete: 'off', ...attributes, value });
}

function select(id: string, options: [value: string, label: string][], value: string): HTMLSelectElement {
  return createElement(
    'select',
    { id, class: 'field-input' },
    options.map(([option, label]) => createElement('option', { value: option, ...(option === value ? { selected: '' } : {}) }, [label]))
  );
}

/** A switch with what it means beside it. */
function switchRow(id: string, checked: boolean, label: string, hint: string): { element: HTMLElement; input: HTMLInputElement } {
  const input = createElement('input', { type: 'checkbox', role: 'switch', id, class: 'switch-input', ...(checked ? { checked: '' } : {}) });
  const element = createElement('label', { class: 'switch-row', for: id }, [
    createElement('span', { class: 'switch-text' }, [label, createElement('span', { class: 'field-hint' }, [hint])]),
    input,
  ]);
  return { element, input };
}

/** What most agents never need: a fold with everything else there is to set. */
function advancedFields(start: FormStart): {
  element: HTMLElement;
  zone: HTMLSelectElement;
  cron: HTMLElement;
  values: () => {
    description: string;
    model: string | undefined;
    budget: number | undefined;
    timezone: string;
    enabled: boolean;
    freshContext: boolean;
  };
} {
  const { models, defaultModel } = useStore.getState();
  const zoneNow = start.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const description = field('Description', textInput({ id: 'agent-description', placeholder: 'A note for yourself' }, start.description ?? ''));
  // With one model to run on there is nothing to choose
  const model =
    models.length > 1
      ? field('Model', select('agent-model', models.map((m) => [m.id, m.short_name]), start.model || defaultModel))
      : null;
  const zones = TIME_ZONES.includes(zoneNow) ? TIME_ZONES : [zoneNow, ...TIME_ZONES];
  const zone = field('Time zone', select('agent-timezone', zones.map((z) => [z, zoneCity(z)]), zoneNow));
  const budget = field(
    'Daily limit in USD',
    createElement('input', {
      type: 'number',
      id: 'agent-budget',
      class: 'field-input',
      min: '0',
      step: '0.01',
      inputmode: 'decimal',
      placeholder: 'No limit',
      value: start.budget_usd != null ? String(start.budget_usd) : '',
    }),
    { hint: 'It stops running for the day once it has cost this much.' }
  );
  const cron = createElement('code', { class: 'agent-cron' });
  const fresh = switchRow(
    'agent-fresh-context',
    start.fresh_context ?? true,
    'Start each run fresh',
    'It does not see its earlier runs. Cheaper; turn it off when runs build on each other.'
  );
  const enabled = switchRow('agent-enabled', start.enabled ?? true, 'On schedule', 'Turn it off to pause the agent.');
  return {
    zone: zone.input,
    cron,
    element: createDisclosure(
      ['Advanced'],
      [
        ...(model ? [model.element] : []),
        zone.element,
        budget.element,
        description.element,
        createElement('div', { class: 'agent-cron-row' }, [createElement('span', { class: 'field-label' }, ['Cron']), cron]),
        enabled.element,
        fresh.element,
      ],
      { className: 'agent-advanced' }
    ),
    values: () => ({
      description: description.input.value.trim(),
      model: model?.input.value,
      budget: budget.input.value.trim() ? parseFloat(budget.input.value) : undefined,
      timezone: zone.input.value || 'UTC',
      enabled: enabled.input.checked,
      freshContext: fresh.input.checked,
    }),
  };
}

/** "Improve": the instructions rewritten clearer, in place. */
function improveButton(instructions: () => HTMLTextAreaElement, name: () => string, permissions: () => PermissionsField): HTMLButtonElement {
  const button = createElement('button', { type: 'button', class: 'btn btn-link btn-sm agent-improve' }, [
    createIconElement('agent-improve-icon', SPARKLES_ICON),
    createElement('span', {}, ['Improve']),
  ]);
  const improve = async (): Promise<void> => {
    const input = instructions();
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    const label = button.lastElementChild;
    button.disabled = true;
    if (label) label.textContent = 'Improving…';
    try {
      const result = await aiAssist.enhancePrompt(text, name() || 'Agent', permissions().tools());
      if (result.enhanced_prompt) {
        input.value = result.enhanced_prompt;
        input.dispatchEvent(new Event('input'));
      } else {
        toast.error(result.error || 'Could not improve it.');
      }
    } catch (error) {
      log.error('Failed to improve the instructions', { error });
      toast.error('Could not improve it. Try again later.');
    } finally {
      button.disabled = false;
      if (label) label.textContent = 'Improve';
    }
  };
  button.addEventListener('click', () => void improve());
  return button;
}

/** The cron an agent's own words mean, from the server; null when it is not clear. */
async function readSchedule(text: string, timeZone: string): Promise<string | null> {
  return (await aiAssist.parseSchedule(text, timeZone)).cron ?? null;
}

/**
 * The optional fields as sent: a filled one as is; an emptied one null on
 * edit (cleared) and left out for a new agent.
 */
function clearable(isEdit: boolean, fields: Record<string, string | number | undefined>): Record<string, string | number | null> {
  const sent: Record<string, string | number | null> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== '') sent[key] = value;
    else if (isEdit) sent[key] = null;
  }
  return sent;
}

interface AgentForm {
  element: HTMLElement;
  /** The request body, or null with the first problem shown in its field */
  read: () => Promise<CreateJobRequest | UpdateJobRequest | null>;
}

function createForm(start: FormStart, isEdit: boolean, userSettings: UserSettings | null): AgentForm {
  const advanced = advancedFields(start);
  const permissions = createPermissionsField(start.grants ?? [], userSettings);
  const name = field('Name', textInput({ id: 'agent-name', placeholder: 'Morning overview' }, start.name ?? ''));
  const instructionsInput = textarea(
    { id: 'agent-instructions', rows: INSTRUCTIONS_ROWS, placeholder: 'What should it do, and what should it tell you?' },
    start.instructions ?? ''
  );
  const instructions = field('Instructions', instructionsInput, {
    action: improveButton(() => instructionsInput, () => name.input.value.trim(), () => permissions),
  });
  const showCron = (cron: string | null): void => {
    advanced.cron.textContent = cron === null ? 'Not resolved' : cron || 'None';
  };
  const schedule: ScheduleField = createScheduleField({
    cron: start.schedule ?? '',
    timeZone: () => advanced.zone.value,
    read: (text) => readSchedule(text, advanced.zone.value),
    onChange: showCron,
  });
  showCron(start.schedule ?? '');
  advanced.zone.addEventListener('change', schedule.update);

  const read: AgentForm['read'] = async () => {
    const cron = await schedule.value();
    const problems: [boolean, () => void][] = [
      [!instructionsInput.value.trim() && cron !== '', () => {
        instructions.setError('Enter instructions before scheduling this agent.');
        instructionsInput.focus();
      }],
      [!name.input.value.trim(), () => {
        name.setError('Enter an agent name.');
        name.input.focus();
      }],
      [cron === null, schedule.showError],
    ];
    const problem = problems.find(([wrong]) => wrong);
    if (problem) {
      problem[1]();
      return null;
    }
    const { description, model, budget, timezone, enabled, freshContext } = advanced.values();
    const grants = permissions.grants();
    return {
      name: name.input.value.trim(),
      ...clearable(isEdit, { description, instructions: instructionsInput.value.trim(), schedule: cron ?? '', budget_usd: budget }),
      timezone,
      ...(model ? { model } : {}),
      enabled,
      fresh_context: freshContext,
      ...(grants ? { grants } : {}),
    };
  };
  return {
    read,
    element: createElement('div', { class: 'agent-form' }, [
      instructions.element,
      name.element,
      schedule.element,
      permissions.element,
      advanced.element,
    ]),
  };
}

async function confirmDelete(agent: JobDetail): Promise<boolean> {
  const confirmed = await showConfirm({
    title: 'Delete this agent?',
    subject: agent.name,
    message: 'Its chat and the record of its runs go with it.',
    confirmLabel: 'Delete agent',
    danger: true,
  });
  if (!confirmed) return false;
  await jobs.delete(agent.id);
  return true;
}

/** Why the server refused (a name already taken, say), or that it could not be reached. */
function failureText(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.status === 400 ? error.message : fallback;
}

/** Resolves with the saved agent, 'deleted', or null when closed without either. */
export async function showAgentEditor(agent?: JobDetail, draft?: AgentDraft): Promise<JobDetail | 'deleted' | null> {
  let userSettings: UserSettings | null = null;
  try {
    userSettings = await settings.get();
  } catch (error) {
    log.warn('Failed to fetch user settings for the agent editor', { error }); // WhatsApp is then not offered
  }
  const form = createForm(agent ?? draft ?? {}, !!agent, userSettings);

  return new Promise((resolve) => {
    let result: JobDetail | 'deleted' | null = null;
    const saveLabel = agent ? 'Save changes' : 'Create agent';
    const save = createElement('button', { type: 'button', class: 'btn btn-primary btn-sm agent-save' }, [saveLabel]);
    const cancel = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm' }, ['Cancel']);
    const remove = !!agent && createElement('button', { type: 'button', class: 'btn btn-sm dialog-footer-aside agent-delete' }, ['Delete']);

    const submit = async (): Promise<void> => {
      if (save.disabled) return;
      save.disabled = true;
      try {
        const data = await form.read();
        if (!data) return;
        save.textContent = 'Saving…';
        result = agent
          ? await jobs.update(agent.id, data)
          : await jobs.create({ ...(data as CreateJobRequest), ...(draft ? { replaces_item_id: draft.replaces_item_id } : {}) });
        toast.success(agent ? 'Agent updated' : 'Agent created');
        dialog.close();
      } catch (error) {
        log.error('Failed to save the agent', { error });
        toast.error(failureText(error, 'Could not save the agent. Try again.'));
      } finally {
        save.disabled = false;
        save.textContent = saveLabel;
      }
    };
    const dialog = openDialog({
      id: DIALOG_ID,
      className: 'agent-editor',
      title: agent ? 'Edit agent' : draft ? 'Make it an agent' : 'New agent',
      body: [form.element],
      footer: [...(remove ? [remove] : []), cancel, save],
      onClose: () => resolve(result),
    });
    save.addEventListener('click', () => void submit());
    cancel.addEventListener('click', dialog.close);
    form.element.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
    });
    if (agent && remove) {
      const onDelete = async (): Promise<void> => {
        try {
          if (!(await confirmDelete(agent))) return;
          result = 'deleted';
          toast.success('Agent deleted');
          dialog.close();
        } catch (error) {
          log.error('Failed to delete the agent', { error });
          toast.error('Could not delete the agent. Try again.');
        }
      };
      remove.addEventListener('click', () => void onDelete());
    }
    if (!agent) form.element.querySelector<HTMLElement>('#agent-instructions')?.focus();
  });
}
