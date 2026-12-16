/**
 * What a chat has gathered, as menu items: its schedules, facts and
 * compaction (phones have no room for their chips), and what it has cost.
 */
import type { SheetAction } from '../components/ActionSheet';
import { compactionMenuAction } from '../components/CompactionIndicator';
import { factsMenuAction } from '../components/FactsIndicator';
import { schedulesMenuAction } from '../components/ScheduleIndicator';
import { getOpenChatCost } from './toolbar';

export function chatInfoActions(): SheetAction[] {
  return [schedulesMenuAction(), factsMenuAction(), compactionMenuAction()].filter((action) => action !== null);
}

export function chatCostNote(conversationId: string | undefined): string | undefined {
  const cost = conversationId ? getOpenChatCost(conversationId) : null;
  return cost ? `This chat has cost ${cost}` : undefined;
}
