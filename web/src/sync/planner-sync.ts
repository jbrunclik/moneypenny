/**
 * Planner sync: a reset or deletion made in another tab. New messages come
 * through the change-log sync like any open chat's (change-log-merge.ts,
 * other_changes); a reset swaps the planner's dashboard too, so it reloads
 * the view rather than merging.
 */

import { planner as plannerApi } from '../api/planner';
import { useStore } from '../state/store';
import { createLogger } from '../utils/logger';
import type { SyncManagerCallbacks } from './sync-state';

const log = createLogger('sync');

export class PlannerSync {
  /** Whether the planner existed at the last poll (or load): a deletion needs one. */
  private exists = false;

  /** Tracks planner last reset timestamp for reset detection. */
  private lastReset: string | null = null;

  constructor(private readonly callbacks: SyncManagerCallbacks) {}

  /** Poll the planner's state and report what changed while it is shown. */
  async sync(): Promise<void> {
    try {
      const response = await plannerApi.sync();
      if (!response.conversation) {
        this.handleMissing();
        return;
      }
      this.detectReset(response.conversation.last_reset);
      this.exists = true;
      this.lastReset = response.conversation.last_reset;
    } catch (error) {
      log.warn('Planner sync failed', { error });
      // Don't throw - syncing is best-effort
    }
  }

  /** Planner doesn't exist yet, or was deleted (it existed before). */
  private handleMissing(): void {
    if (!this.exists) return;
    if (useStore.getState().isPlannerView) {
      log.info('Planner conversation was deleted externally');
      this.callbacks.onPlannerDeleted?.();
    }
    this.exists = false;
    this.lastReset = null;
  }

  /** The last_reset timestamp changed: reset in another tab. */
  private detectReset(lastReset: string | null): void {
    if (!this.lastReset || lastReset === this.lastReset) return;
    if (useStore.getState().isPlannerView) {
      log.info('Planner conversation was reset externally');
      this.callbacks.onPlannerReset?.();
    }
  }

  /**
   * The planner view loaded: it exists, and the next poll's new last_reset
   * is this device's own (it just loaded, possibly auto-reset, or reset the
   * planner itself) - not "reset in another tab", whose reload would
   * re-render over the running analysis.
   */
  noteLoaded(): void {
    this.exists = true;
    this.lastReset = null;
  }

  clear(): void {
    this.exists = false;
    this.lastReset = null;
  }
}
