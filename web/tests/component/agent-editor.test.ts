/**
 * Agent editor: the form reflects the agent being edited, and Save
 * validates the name and schedule, then sends exactly the filled fields
 * (keeping unrestricted tool access unrestricted unless changed).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  overview: vi.fn(),
  settingsGet: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  parseSchedule: vi.fn(),
  enhancePrompt: vi.fn(),
  showConfirm: vi.fn(),
}));

vi.mock('@/api/assist', () => ({ aiAssist: { parseSchedule: api.parseSchedule, enhancePrompt: api.enhancePrompt } }));
vi.mock('@/api/jobs', () => ({
  jobs: { create: api.create, update: api.update, delete: api.delete, overview: api.overview },
}));
vi.mock('@/api/settings', () => ({ settings: { get: api.settingsGet } }));
vi.mock('@/components/Toast', () => ({ toast: { success: api.toastSuccess, error: api.toastError } }));
vi.mock('@/components/Modal', () => ({ showConfirm: api.showConfirm }));

import { useStore } from '@/state/store';
import { showAgentEditor } from '@/components/AgentEditor';
import type { JobDetail } from '@/types/api';

function agent(extra: Partial<JobDetail> = {}): JobDetail {
  return {
    id: 'a1',
    name: 'Watcher',
    description: 'Checks things',
    instructions: 'Be brief',
    schedule: '0 9 * * 1-5',
    timezone: 'Europe/Prague',
    enabled: false,
    fresh_context: false,
    grants: ['todoist'],
    model: 'm2',
    budget_usd: 1.5,
    ...extra,
  } as unknown as JobDetail;
}

const dialog = () => document.getElementById('agent-editor') as HTMLElement;
const field = <T extends HTMLElement>(sel: string) => dialog().querySelector<T>(sel) as T;
const set = (sel: string, value: string) => {
  const input = field<HTMLInputElement>(sel);
  input.value = value;
  for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
};
const save = () => field<HTMLButtonElement>('.agent-save').click();
const frequency = () => field('.segment[aria-pressed="true"]')?.textContent?.trim();
const pick = (label: string) =>
  [...dialog().querySelectorAll<HTMLElement>('.segment')].find((el) => el.textContent?.trim() === label)?.click();
const permissions = () =>
  Object.fromEntries([...dialog().querySelectorAll<HTMLSelectElement>('.agent-permission select')].map((el) => [el.dataset.tool, el.value]));

/** Open the editor; resolves once the form is on screen, with the editor's eventual result. */
async function open(...args: Parameters<typeof showAgentEditor>): Promise<{ result: ReturnType<typeof showAgentEditor> }> {
  const result = showAgentEditor(...args);
  await vi.waitFor(() => expect(dialog()?.querySelector('.agent-form')).toBeTruthy());
  return { result };
}

/** What Save sent for an edited agent. */
async function saved(): Promise<Record<string, unknown>> {
  save();
  await vi.waitFor(() => expect(api.update).toHaveBeenCalled());
  return api.update.mock.calls[0]?.[1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.resetAllMocks();
  document.body.replaceChildren();
  api.settingsGet.mockResolvedValue({ whatsapp_available: false, whatsapp_phone: null });
  api.update.mockResolvedValue(agent());
  useStore.setState({
    models: [
      { id: 'm1', description: 'Model One', short_name: 'One' },
      { id: 'm2', description: 'Model Two', short_name: 'Two' },
    ] as never,
    defaultModel: 'm1',
  });
});

describe('the form', () => {
  it('shows the agent being edited', async () => {
    await open(agent());

    expect(dialog().querySelector('h3')?.textContent).toBe('Edit agent');
    expect(field<HTMLInputElement>('#agent-name').value).toBe('Watcher');
    expect(field<HTMLInputElement>('#agent-description').value).toBe('Checks things');
    expect(field<HTMLTextAreaElement>('#agent-instructions').value).toBe('Be brief');
    expect(frequency()).toBe('Custom');
    expect(field<HTMLInputElement>('#agent-custom-schedule').value).toBe('Weekdays at 09:00');
    expect(field('.agent-cron').textContent).toBe('0 9 * * 1-5');
    expect(field<HTMLSelectElement>('#agent-timezone').value).toBe('Europe/Prague');
    expect(field<HTMLSelectElement>('#agent-model').value).toBe('m2');
    expect(field<HTMLInputElement>('#agent-budget').value).toBe('1.5');
    expect(permissions()).toEqual({ todoist: 'use', google_calendar: 'none', garmin_connect: 'none', trigger_agent: 'none' });
    expect(field<HTMLInputElement>('#agent-fresh-context').checked).toBe(false);
    expect(field<HTMLInputElement>('#agent-enabled').checked).toBe(false);
    expect(field('.agent-delete')).not.toBeNull();
    expect(field('.agent-save').textContent).toBe('Save changes');
  });

  it('starts a new agent with defaults and the cursor in its instructions', async () => {
    await open();

    expect(dialog().querySelector('h3')?.textContent).toBe('New agent');
    expect(frequency()).toBe('Manual');
    expect(field<HTMLSelectElement>('#agent-model').value).toBe('m1');
    expect(field<HTMLInputElement>('#agent-fresh-context').checked).toBe(true);
    expect(field<HTMLInputElement>('#agent-enabled').checked).toBe(true);
    expect(new Set(Object.values(permissions()))).toEqual(new Set(['none']));
    expect(field('.agent-delete')).toBeNull();
    expect(field<HTMLDetailsElement>('.agent-advanced').open).toBe(false);
    expect(document.activeElement).toBe(field('#agent-instructions'));
  });

  it('leaves out the model when only one is offered', async () => {
    useStore.setState({ models: [{ id: 'm1', description: 'Model One', short_name: 'One' }] as never });
    await open(agent());
    expect(field('#agent-model')).toBeNull();
    expect(await saved()).not.toHaveProperty('model');
  });

  it('offers WhatsApp once it is set up', async () => {
    api.settingsGet.mockResolvedValue({ whatsapp_available: true, whatsapp_phone: '+420' });
    await open(agent());
    expect(permissions()).toHaveProperty('whatsapp', 'none');
  });

  it('improves the instructions in place', async () => {
    api.enhancePrompt.mockResolvedValue({ enhanced_prompt: 'Be very brief.' });
    await open(agent());
    field('.agent-improve').click();
    await vi.waitFor(() => expect(field<HTMLTextAreaElement>('#agent-instructions').value).toBe('Be very brief.'));
    expect(api.enhancePrompt).toHaveBeenCalledWith('Be brief', 'Watcher', ['todoist']);
  });
});

describe('the schedule', () => {
  it('is a time every day, or one day a week', async () => {
    await open(agent({ schedule: null as never }));
    pick('Daily');
    set('#agent-time', '06:30');
    expect(field('.agent-cron').textContent).toBe('30 6 * * *');
    expect(field('#agent-next-run').textContent?.trim()).toMatch(/^Next run · .*06:30 · Prague$/);
    pick('Weekly');
    set('#agent-day', '5');
    expect((await saved()).schedule).toBe('30 6 * * 5');
  });

  it('in your own words is read here when it is plain', async () => {
    await open(agent({ schedule: '0 9 * * *' }));
    pick('Custom');
    set('#agent-custom-schedule', 'every Friday at 18:00');
    expect((await saved()).schedule).toBe('0 18 * * 5');
    expect(api.parseSchedule).not.toHaveBeenCalled();
  });

  it('asks the server what other words mean', async () => {
    api.parseSchedule.mockResolvedValue({ cron: '0 7 1 * *' });
    await open(agent({ schedule: '0 9 * * *' }));
    pick('Custom');
    set('#agent-custom-schedule', 'prvního v měsíci v 7');
    expect((await saved()).schedule).toBe('0 7 1 * *');
    expect(api.parseSchedule).toHaveBeenCalledWith('prvního v měsíci v 7', 'Europe/Prague');
  });

  it('words nobody understands are not saved', async () => {
    api.parseSchedule.mockResolvedValue({ cron: null });
    await open(agent());
    pick('Custom');
    set('#agent-custom-schedule', 'whenever');
    save();
    await vi.waitFor(() => expect(field('#agent-next-run').classList.contains('field-error')).toBe(true));
    expect(api.update).not.toHaveBeenCalled();
  });
});

describe('what it may do', () => {
  it('asks first, or not', async () => {
    await open(agent({ grants: ['todoist', 'todoist:write'] }));
    expect(permissions().todoist).toBe('write');
    set('#agent-permission-todoist', 'use');
    set('#agent-permission-google_calendar', 'write');
    expect((await saved()).grants).toEqual(['todoist', 'google_calendar', 'google_calendar:write']);
  });

  it('keeps unrestricted access as it is until a choice changes', async () => {
    await open(agent({ grants: ['*'] }));
    expect(permissions().todoist).toBe('write');
    expect(await saved()).not.toHaveProperty('grants');
  });

  it('sends the choices once unrestricted access is changed', async () => {
    await open(agent({ grants: ['*'] }));
    set('#agent-permission-todoist', 'none');
    const { grants } = await saved();
    expect(grants).not.toContain('todoist');
    expect(grants).toContain('google_calendar:write');
  });

  it('keeps what the choices cannot show', async () => {
    await open(agent({ grants: ['todoist', 'manage_memory', 'garmin_workout:write', 'whatsapp'] }));
    expect((await saved()).grants).toEqual(['todoist', 'manage_memory', 'garmin_workout:write', 'whatsapp']);
  });
});

describe('saving', () => {
  it('requires a name, and instructions for a schedule', async () => {
    await open();
    save();
    await vi.waitFor(() => expect(field('#agent-name-error').textContent).toBe('Enter an agent name.'));
    expect(document.activeElement).toBe(field('#agent-name'));
    set('#agent-name', 'New');
    expect(field('#agent-name-error').textContent).toBe('');

    pick('Daily');
    save();
    await vi.waitFor(() => expect(field('#agent-instructions').getAttribute('aria-invalid')).toBe('true'));
    expect(api.create).not.toHaveBeenCalled();
  });

  it('creates an agent with only the filled fields', async () => {
    const created = agent({ id: 'new' });
    api.create.mockResolvedValue(created);
    const { result } = await open();
    set('#agent-name', '  New  ');
    set('#agent-budget', '2');
    set('#agent-permission-todoist', 'use');
    save();

    await expect(result).resolves.toBe(created);
    expect(api.create).toHaveBeenCalledWith({
      name: 'New',
      timezone: expect.any(String),
      model: 'm1',
      budget_usd: 2,
      enabled: true,
      fresh_context: true,
      grants: ['todoist'],
    });
    expect(api.toastSuccess).toHaveBeenCalledWith('Agent created');
  });

  it("turns a chat item's draft into the agent that replaces it", async () => {
    api.create.mockResolvedValue(agent({ id: 'new' }));
    const { result } = await open(undefined, {
      name: 'School job board',
      instructions: 'Check the board\n\nStop when: a teacher job is posted',
      schedule: '30 9 * * *',
      timezone: 'Europe/Prague',
      grants: ['web_search', 'fetch_url', 'research'],
      fresh_context: false,
      replaces_item_id: 'item-1',
    });
    expect(dialog().querySelector('h3')?.textContent).toBe('Make it an agent');
    save();
    await result;
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'School job board', schedule: '30 9 * * *', replaces_item_id: 'item-1' })
    );
  });

  it('clears what was emptied', async () => {
    await open(agent());
    pick('Manual');
    set('#agent-budget', '');
    set('#agent-description', '');
    const sent = await saved();
    expect([sent.schedule, sent.budget_usd, sent.description]).toEqual([null, null, null]);
  });

  it('stays open after a failed save', async () => {
    api.update.mockRejectedValue(new Error('down'));
    await open(agent());
    save();
    await vi.waitFor(() => expect(api.toastError).toHaveBeenCalledWith('Could not save the agent. Try again.'));
    await vi.waitFor(() => expect(field<HTMLButtonElement>('.agent-save').disabled).toBe(false));
    expect(field('.agent-save').textContent).toBe('Save changes');
  });

  it('closes with nothing on Cancel', async () => {
    const { result } = await open(agent());
    [...dialog().querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Cancel')?.click();
    await expect(result).resolves.toBeNull();
  });
});

describe('deleting', () => {
  it('asks first', async () => {
    api.showConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { result } = await open(agent());
    field('.agent-delete').click();
    await vi.waitFor(() => expect(api.showConfirm).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Watcher', danger: true })));
    expect(api.delete).not.toHaveBeenCalled();
    field('.agent-delete').click();
    await expect(result).resolves.toBe('deleted');
    expect(api.delete).toHaveBeenCalledWith('a1');
  });
});
