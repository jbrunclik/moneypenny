/**
 * The planner poll reports a deletion and a reset (last_reset changed) -
 * only while the planner is shown, never for the first poll's baseline.
 * Its new messages come through the change log like any open chat's
 * (sync-manager.test.ts). A failed poll is swallowed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const plannerApi = vi.hoisted(() => ({ sync: vi.fn() }));

vi.mock('@/api/planner', () => ({ planner: plannerApi }));

import { PlannerSync } from '@/sync/planner-sync';
import type { SyncManagerCallbacks } from '@/sync/sync-state';
import { useStore } from '@/state/store';

function callbacks(): SyncManagerCallbacks & Record<string, ReturnType<typeof vi.fn>> {
  return {
    onConversationsUpdated: vi.fn(),
    onCurrentConversationDeleted: vi.fn(),
    onCurrentConversationExternalUpdate: vi.fn(),
    onPlannerDeleted: vi.fn(),
    onPlannerReset: vi.fn(),
  };
}

function plannerAnswer(messageCount: number, lastReset: string | null = null) {
  return { conversation: { message_count: messageCount, last_reset: lastReset } };
}

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ isPlannerView: true, currentConversation: null });
});

describe('PlannerSync', () => {
  let cb: ReturnType<typeof callbacks>;
  let sync: PlannerSync;

  beforeEach(() => {
    cb = callbacks();
    sync = new PlannerSync(cb);
  });

  async function poll(answer: unknown): Promise<void> {
    plannerApi.sync.mockResolvedValueOnce(answer);
    await sync.sync();
  }

  it('takes the first poll as the baseline', async () => {
    await poll(plannerAnswer(4, 't1'));
    expect(cb.onPlannerReset).not.toHaveBeenCalled();
  });

  it('stays quiet about a reset when the planner is not shown', async () => {
    await poll(plannerAnswer(4, 't1'));
    useStore.setState({ isPlannerView: false });
    await poll(plannerAnswer(0, 't2'));
    expect(cb.onPlannerReset).not.toHaveBeenCalled();
  });

  it('reports a reset in another tab', async () => {
    await poll(plannerAnswer(4, 't1'));
    await poll(plannerAnswer(0, 't2'));
    expect(cb.onPlannerReset).toHaveBeenCalledTimes(1);
  });

  it('reports a deletion once, only after the planner existed', async () => {
    await poll({ conversation: null });
    expect(cb.onPlannerDeleted).not.toHaveBeenCalled();

    await poll(plannerAnswer(4));
    await poll({ conversation: null });
    await poll({ conversation: null });
    expect(cb.onPlannerDeleted).toHaveBeenCalledTimes(1);
  });

  it('a load makes the next reset marker its own', async () => {
    await poll(plannerAnswer(4, 't1'));
    sync.noteLoaded();
    await poll(plannerAnswer(0, 't2'));
    expect(cb.onPlannerReset).not.toHaveBeenCalled();
  });

  it('a load counts as the planner existing (a deletion before the first poll)', async () => {
    sync.noteLoaded();
    await poll({ conversation: null });
    expect(cb.onPlannerDeleted).toHaveBeenCalledTimes(1);
  });

  it('clear() forgets the baseline', async () => {
    await poll(plannerAnswer(4, 't1'));
    sync.clear();
    await poll({ conversation: null });
    await poll(plannerAnswer(0, 't2'));
    expect(cb.onPlannerDeleted).not.toHaveBeenCalled();
    expect(cb.onPlannerReset).not.toHaveBeenCalled();
  });

  it('swallows a failed poll', async () => {
    plannerApi.sync.mockRejectedValueOnce(new Error('offline'));
    await expect(sync.sync()).resolves.toBeUndefined();
  });
});
