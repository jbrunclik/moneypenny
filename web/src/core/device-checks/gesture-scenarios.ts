/**
 * Device checks that need the user's own gesture: iOS momentum scrolling
 * only follows a real flick, so these ask for one and measure whether the
 * one-shot scroll corrections made meanwhile landed (utils/scroll-writes.ts;
 * TODO "Scroll: iOS dropped writes" and "Artifact frame scroll stability").
 */
import { useStore } from '../../state/store';
import type { DeviceCheckMeasurements } from '../../types/api';
import {
  DEVICE_CHECK_ARTIFACT_CORRECTIONS,
  DEVICE_CHECK_ARTIFACT_TIMEOUT_MS,
  DEVICE_CHECK_FLICK_TIMEOUT_MS,
  LOAD_OLDER_MESSAGES_THRESHOLD_PX,
} from '../../config';
import { scrollOwner } from '../../utils/scroll-owner';
import { scrollWriteStats, type ScrollWriteSource, type ScrollWriteStats } from '../../utils/scroll-writes';
import { evaluateScrollWrites } from './evaluate';
import { waitForStable, waitUntil } from './measure';
import type { DeviceCheckContext, DeviceCheckScenario, ScenarioOutcome } from './scenarios';

/** Who corrects the position here: the session engine makes every correction under its own name. */
function corrector(container: HTMLElement, source: ScrollWriteSource): ScrollWriteSource {
  return scrollOwner(container) ? 'session' : source;
}

/** The change in one source's counts between two snapshots. */
function delta(before: ScrollWriteStats, after: ScrollWriteStats): ScrollWriteStats {
  return {
    writes: after.writes - before.writes,
    verified: after.verified - before.verified,
    dropped: after.dropped - before.dropped,
    maxMissPx: after.maxMissPx,
    last: after.writes > before.writes ? after.last : null,
  };
}

function writeMeasurements(d: ScrollWriteStats): DeviceCheckMeasurements {
  return {
    writes: d.writes,
    verified: d.verified,
    dropped: d.dropped,
    max_miss_px: d.maxMissPx,
    last_from_px: d.last?.fromPx ?? null,
    last_target_px: d.last?.targetPx ?? null,
    last_actual_px: d.last?.actualPx ?? null,
  };
}

/** Judge the corrections one source made during the gesture. */
function judge(
  source: ScrollWriteSource,
  before: ScrollWriteStats,
  extra: DeviceCheckMeasurements,
  noWritesNote: string
): ScenarioOutcome {
  const d = delta(before, scrollWriteStats()[source]);
  const measurements = { ...writeMeasurements(d), ...extra };
  if (d.verified === 0) return { status: 'skipped', measurements, notes: [noWritesNote] };
  const verdict = evaluateScrollWrites(d);
  return { status: verdict.status, measurements, notes: verdict.failures };
}

async function settle(ctx: DeviceCheckContext): Promise<void> {
  await waitForStable(() => ctx.container.scrollHeight, ctx.signal);
  await waitForStable(() => ctx.container.scrollTop, ctx.signal);
}

const olderMessagesFlick: DeviceCheckScenario = {
  id: 'older-messages-flick',
  title: 'Older messages load during a flick',
  requires: 'touch',
  async run(ctx) {
    const conversationId = useStore.getState().currentConversation?.id ?? '';
    const hadOlder = useStore.getState().getMessagesPagination(conversationId)?.hasOlder === true;
    if (!hadOlder) return { status: 'skipped', measurements: {}, notes: ['no older messages to load'] };
    // A couple of screens from the top: one hard flick coasts into the load threshold
    ctx.container.scrollTop = LOAD_OLDER_MESSAGES_THRESHOLD_PX + 2 * ctx.container.clientHeight;
    await settle(ctx);
    const source = corrector(ctx.container, 'pagination-prepend');
    const before = scrollWriteStats()[source];
    const instruction = ctx.instruct('Flick towards older messages, until they load');
    const loadedIds = (): number => useStore.getState().getMessages(conversationId).length;
    const countBefore = loadedIds();
    const loaded = await waitUntil(() => loadedIds() > countBefore, DEVICE_CHECK_FLICK_TIMEOUT_MS, ctx.signal);
    instruction.update('Hold still…');
    await settle(ctx);
    instruction.hide();
    return judge(
      source,
      before,
      { older_loaded: loaded },
      loaded ? 'older messages loaded, but nothing had to be corrected' : 'the top of the list was not reached in time'
    );
  },
};

/** The fixture's resizing artifact (src/api/helpers/device_checks.py). */
function artifactCard(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('.artifact-card');
}

const artifactResizeScroll: DeviceCheckScenario = {
  id: 'artifact-resize-scroll',
  title: 'Artifact resizes while you scroll',
  requires: 'touch',
  async run(ctx) {
    const card = artifactCard(ctx.container);
    if (!card) return { status: 'error', measurements: {}, notes: ['the test card is not in the list'] };
    // Start with the card in the middle of the screen, where the user can find it
    const offset = card.getBoundingClientRect().top - ctx.container.getBoundingClientRect().top;
    ctx.container.scrollTop += offset - ctx.container.clientHeight / 3;
    await settle(ctx);
    const source = corrector(ctx.container, 'artifact-resize');
    const before = scrollWriteStats()[source];
    const instruction = ctx.instruct('Push the blue card up off the screen and back, until this ends');
    await waitUntil(
      () => scrollWriteStats()[source].verified - before.verified >= DEVICE_CHECK_ARTIFACT_CORRECTIONS,
      DEVICE_CHECK_ARTIFACT_TIMEOUT_MS,
      ctx.signal
    );
    instruction.hide();
    await settle(ctx);
    return judge(source, before, {}, 'the card never changed height above the screen');
  },
};

/** Run after the keyboard steps (the keyboard is closed by then). */
export const GESTURE_SCENARIOS: readonly DeviceCheckScenario[] = [olderMessagesFlick, artifactResizeScroll];
