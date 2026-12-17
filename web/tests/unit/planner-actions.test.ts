import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlannerDashboard, PlannerEvent } from '@/types/api';

const { setEventOwner, sendAppMessage } = vi.hoisted(() => ({ setEventOwner: vi.fn(), sendAppMessage: vi.fn() }));
vi.mock('@/api/planner', () => ({ planner: { setEventOwner } }));
vi.mock('@/core/messaging', () => ({ sendAppMessage }));

import { askForTime, chooseOwner, planNextWeek, withOwners } from '@/core/planner-actions';
import { useStore } from '@/state/store';

const members = [
  { id: 'u1', name: 'Eva' },
  { id: 'u2', name: 'Petr' },
];
const event = (id: string, owner_ids: string[] = [], owner_is_usual = false): PlannerEvent =>
  ({ id, summary: id, calendar_id: 'family', calendar_summary: 'Family', members, owner_ids, owner_is_usual }) as PlannerEvent;
const dashboard = (...events: PlannerEvent[]): PlannerDashboard =>
  ({ days: [{ date: '2026-12-17', day_name: 'Today', events, tasks: [] }], overdue_tasks: [] }) as unknown as PlannerDashboard;
const owners = (d: PlannerDashboard): Array<string[] | undefined> => d.days[0]!.events.map((e) => e.owner_ids);

const reload = vi.fn();

beforeEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  useStore.getState().setPlannerDashboard(dashboard(event('play'), event('trip', ['u1'])));
});

const pick = (label: string): void =>
  [...document.querySelectorAll<HTMLElement>('.action-sheet-item')].find((item) => item.textContent.trim() === label)!.click();

describe('planner actions', () => {
  it('asks in the chat for time for a task or a day', () => {
    askForTime({ task: 'Taxes' });
    askForTime({ day: 'Tomorrow' });
    planNextWeek();
    expect(sendAppMessage.mock.calls).toEqual([['Find time for “Taxes”'], ['Plan tomorrow'], ['Plan next week']]);
  });

  it('asks for the repair of one reserved time with its reason, or of a day', () => {
    askForTime({ fix: { ...event('Taxes'), needs_change: 'Overlaps Dentist, 14:00–15:00' } });
    askForTime({ fix: { ...event('Trip'), needs_change: 'Task is done', task_done: true } });
    askForTime({ fixDay: 'Today' });
    expect(sendAppMessage.mock.calls).toEqual([
      ['Fix the time reserved for “Taxes”: Overlaps Dentist, 14:00–15:00'],
      ['“Trip” is done: release the time reserved for it'],
      ['Fix the plan for today'],
    ]);
  });

  it('reads the day again when the answer can free or fill reserved time', async () => {
    setEventOwner.mockResolvedValue(undefined);
    useStore.getState().setPlannerDashboard(dashboard(event('play'), { ...event('Taxes'), task_id: 't1' }));
    chooseOwner(event('play'), document.body, vi.fn(), reload);
    pick('Petr');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('shows the choice at once and saves it on the event', async () => {
    const show = vi.fn();
    setEventOwner.mockResolvedValue(undefined);
    chooseOwner(event('play'), document.body, show, reload);
    pick('Petr');
    await vi.waitFor(() =>
      expect(setEventOwner).toHaveBeenCalledWith({ calendar_id: 'family', event_id: 'play', owner_ids: ['u2'], usual: false })
    );
    expect(owners(show.mock.calls[0]![0] as PlannerDashboard)).toEqual([['u2'], ['u1']]);
  });

  it('puts the old answer back when it could not be saved', async () => {
    const show = vi.fn();
    setEventOwner.mockRejectedValue(new Error('You can only view this calendar, not change it.'));
    chooseOwner(event('play'), document.body, show, reload);
    pick('Petr');
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    expect(owners(show.mock.calls[1]![0] as PlannerDashboard)).toEqual([[], ['u1']]);
  });

  it('a usual person also gets the events nobody was named on', () => {
    const after = withOwners(dashboard(event('a'), event('b', ['u1'], true), event('c', ['u1'])), event('a'), ['u2'], true, 'u1');
    expect(owners(after)).toEqual([['u2'], ['u2'], ['u1']]);
    expect(after.days[0]!.events.map((e) => e.owner_is_usual)).toEqual([false, true, false]);
    expect(after.days[0]!.events[0]!.takes_my_time).toBe(false);
  });
});
