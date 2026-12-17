/**
 * What the agenda's own controls do: ask for time for a task or a day, and
 * say who takes care of a shared event.
 */
import { planner } from '../api/planner';
import { showActionSheet, type SheetAction } from '../components/ActionSheet';
import { toast } from '../components/Toast';
import { useStore } from '../state/store';
import { CHECK_ICON, USERS_ICON, USER_ICON, type IconHtml } from '../utils/icons';
import { createLogger } from '../utils/logger';
import { sendAppMessage } from './messaging';
import type { PlannerDashboard, PlannerEvent } from '../types/api';

const log = createLogger('planner-actions');

/** Ask the planner chat for time; its answer is a card to approve. */
export function askForTime(what: { task: string } | { day: string }): void {
  const text = 'task' in what ? `Find time for “${what.task}”` : `Plan ${what.day.toLowerCase()}`;
  void sendAppMessage(text);
}

const sameOwners = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

/** The dashboard with the new owners on it, before Google has answered. */
export function withOwners(
  dashboard: PlannerDashboard,
  target: PlannerEvent,
  owners: string[],
  usual: boolean,
  userId: string | undefined
): PlannerDashboard {
  const changed = (event: PlannerEvent): PlannerEvent => {
    const isTarget = event.id === target.id && event.calendar_id === target.calendar_id;
    const followsUsual =
      usual && event.calendar_id === target.calendar_id && (event.owner_is_usual || !event.owner_ids?.length);
    if (!isTarget && !followsUsual) return event;
    return {
      ...event,
      owner_ids: owners,
      owner_is_usual: !isTarget,
      takes_my_time: !!userId && owners.includes(userId),
    };
  };
  return { ...dashboard, days: dashboard.days.map((day) => ({ ...day, events: day.events.map(changed) })) };
}

/**
 * The menu of people who can take care of a shared event.
 * @param show - Draws a dashboard in place of the one on screen
 */
export function chooseOwner(event: PlannerEvent, anchor: Element, show: (dashboard: PlannerDashboard) => void): void {
  const members = event.members ?? [];
  const everyone = members.map((member) => member.id);
  const set = (owners: string[], usual: boolean): void => void setOwner(event, owners, usual, show);
  const current = event.owner_ids?.length ? event.owner_ids : everyone;
  const choices: SheetAction[] = [...members.map((m) => ({ name: m.name, ids: [m.id] })), { name: 'Everyone', ids: everyone, icon: USERS_ICON }].map(
    ({ name, ids, icon = USER_ICON }: { name: string; ids: string[]; icon?: IconHtml }) => ({
      label: name,
      icon: sameOwners(current, ids) ? CHECK_ICON : icon,
      onSelect: () => set(ids, false),
    })
  );
  const usually: SheetAction[] = members.map((member, index) => ({
    label: `Usually ${member.name} in ${event.calendar_summary ?? 'this calendar'}`,
    icon: USER_ICON,
    startsGroup: index === 0,
    onSelect: () => set([member.id], true),
  }));
  showActionSheet(`Who takes care of “${event.summary}”?`, [...choices, ...usually], {
    anchor,
    note: 'Everyone sharing the calendar sees it in their planner.',
  });
}

async function setOwner(
  event: PlannerEvent,
  owners: string[],
  usual: boolean,
  show: (dashboard: PlannerDashboard) => void
): Promise<void> {
  const store = useStore.getState();
  const before = store.plannerDashboard;
  if (!before || !event.calendar_id) return;
  show(withOwners(before, event, owners, usual, store.user?.id));
  try {
    await planner.setEventOwner({ calendar_id: event.calendar_id, event_id: event.id, owner_ids: owners, usual });
  } catch (error) {
    log.error('Failed to save who takes care of an event', { error });
    show(before);
    toast.error(error instanceof Error && error.message ? error.message : 'Could not save who takes care of it.');
  }
}
