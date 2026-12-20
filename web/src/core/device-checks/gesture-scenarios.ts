/**
 * Device checks that need the user's own gesture: iOS momentum scrolling
 * only follows a real flick, so these ask for one and measure whether the
 * one-shot scroll corrections made meanwhile landed (utils/scroll-writes.ts;
 * TODO "Scroll: iOS dropped writes" and "Artifact frame scroll stability").
 */
import { MS_PER_SECOND } from '../../constants';
import { useStore } from '../../state/store';
import type { DeviceCheckMeasurements } from '../../types/api';
import {
  DEVICE_CHECK_ARTIFACT_CORRECTIONS,
  DEVICE_CHECK_ARTIFACT_RESIZE_MS,
  DEVICE_CHECK_ARTIFACT_TIMEOUT_MS,
  DEVICE_CHECK_FLICK_TIMEOUT_MS,
  DEVICE_CHECK_REST_TIMEOUT_MS,
  DEVICE_CHECK_SETTLE_MS,
  LOAD_OLDER_MESSAGES_THRESHOLD_PX,
} from '../../config';
import { addScrollDebugListener } from '../../utils/dom';
import { scrollOwner } from '../../utils/scroll-owner';
import {
  scrollWriteStats,
  trackScrollMotion,
  type ScrollWriteSource,
  type ScrollWriteStats,
} from '../../utils/scroll-writes';
import { evaluateScrollWrites } from './evaluate';
import { waitForStable, waitUntil } from './measure';
import type { DeviceCheckContext, DeviceCheckScenario, ScenarioOutcome } from './scenarios';

const ARTIFACT_SHORT_PX = 124;
const ARTIFACT_TALL_PX = 364;

/** Who corrects the position here: the session engine makes every correction under its own name. */
function corrector(container: HTMLElement, source: ScrollWriteSource): ScrollWriteSource {
  return scrollOwner(container) ? 'session' : source;
}

/** The change in one source's counts between two snapshots. */
function delta(before: ScrollWriteStats, after: ScrollWriteStats): ScrollWriteStats {
  return {
    writes: after.writes - before.writes,
    verified: after.verified - before.verified,
    midMotion: after.midMotion - before.midMotion,
    retries: after.retries - before.retries,
    retriesLanded: after.retriesLanded - before.retriesLanded,
    dropped: after.dropped - before.dropped,
    // The running maximum: only this step's when it dropped any
    maxMissPx: after.dropped > before.dropped ? after.maxMissPx : 0,
    last: after.writes > before.writes ? after.last : null,
  };
}

function writeMeasurements(d: ScrollWriteStats): DeviceCheckMeasurements {
  return {
    writes: d.writes,
    verified: d.verified,
    mid_motion: d.midMotion,
    retries: d.retries,
    retries_landed: d.retriesLanded,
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
  noWritesNote: string,
  unpaidPx?: number
): ScenarioOutcome {
  const d = delta(before, scrollWriteStats()[source]);
  const measurements = { ...writeMeasurements(d), ...extra };
  if (d.verified === 0) return { status: 'skipped', measurements, notes: [noWritesNote] };
  const verdict = evaluateScrollWrites(unpaidPx === undefined ? d : { ...d, unpaidPx });
  // iOS drops writes only mid-coast: a pass with none then proves nothing
  if (verdict.status === 'passed' && d.midMotion === 0) {
    return {
      status: 'skipped',
      measurements,
      notes: [`not tested: none of the ${d.verified} corrections came while the list was moving`],
    };
  }
  const madeUp = d.dropped > 0 ? [`${d.dropped} dropped, made up once the list rested`] : [];
  return { status: verdict.status, measurements, notes: verdict.status === 'passed' ? madeUp : verdict.failures };
}

/** Letters of the step's timeline (`trace`): what the session engine did, and when. */
const TRACE_CODES: Record<string, string> = {
  'session-owed': 'o',
  'session-rest-check': 'c',
  'session-rest': 'r',
  'session-pay': 'p',
  'session-enter': 'e',
};
const TRACE_MAX_CHARS = 200;

/**
 * Where making up a dropped correction stops, if it does: how many the
 * session engine booked (and how many of those with no scroll counted yet),
 * how often the list came to rest (with no scroll counted) and paid. The
 * trace lists each of those with its time in tenths of a second since the
 * step began; `|` marks the end of the scrolling. After it, the scroll
 * events, how far they moved the list and how often its height changed
 * tell a reader still scrolling from a list that moves by itself.
 */
function countMakeUps(container: HTMLElement): {
  endScrolling: () => void;
  isStill: () => boolean;
  stop: () => DeviceCheckMeasurements;
} {
  const counts = {
    owed_booked: 0,
    owed_booked_idle: 0,
    owed_px: 0,
    rests: 0,
    rests_idle: 0,
    pays: 0,
    paid_px: 0,
    scrolls_after: 0,
    travel_after_px: 0,
    height_changes_after: 0,
  };
  const startedAt = performance.now();
  let trace = '';
  let isScrollingOver = false;
  const mark = (code: string): void => {
    trace += `${code}${Math.round((performance.now() - startedAt) / 100)} `;
  };
  let lastScrollAt = performance.now();
  let lastTop = container.scrollTop;
  let lastHeight = container.scrollHeight;
  const onScroll = (): void => {
    lastScrollAt = performance.now();
    const { scrollTop, scrollHeight } = container;
    if (isScrollingOver) {
      counts.scrolls_after++;
      counts.travel_after_px += Math.round(Math.abs(scrollTop - lastTop));
      if (scrollHeight !== lastHeight) counts.height_changes_after++;
    }
    lastTop = scrollTop;
    lastHeight = scrollHeight;
  };
  container.addEventListener('scroll', onScroll, { passive: true });
  const stopListening = addScrollDebugListener((event, data) => {
    const code = TRACE_CODES[event];
    if (code) mark(code);
    if (event === 'session-owed') {
      counts.owed_booked++;
      counts.owed_px += Number(data.px);
      if (data.gesture === false) counts.owed_booked_idle++;
    } else if (event === 'session-rest') {
      counts.rests++;
      if (data.gesture === false) counts.rests_idle++;
    } else if (event === 'session-pay') {
      counts.pays++;
      counts.paid_px += Number(data.px);
    }
  });
  return {
    endScrolling: () => {
      isScrollingOver = true;
      mark('|');
    },
    isStill: () => performance.now() - lastScrollAt >= DEVICE_CHECK_SETTLE_MS,
    stop: () => {
      stopListening();
      container.removeEventListener('scroll', onScroll);
      mark('.');
      // The end matters most: keep the last of a long trace
      return { ...counts, trace: trace.trim().slice(-TRACE_MAX_CHARS) };
    },
  };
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
    const stopTracking = trackScrollMotion(ctx.container);
    const instruction = ctx.instruct('Flick towards older messages, and keep scrolling while they load');
    const loadedIds = (): number => useStore.getState().getMessages(conversationId).length;
    const countBefore = loadedIds();
    let loaded: boolean;
    try {
      loaded = await waitUntil(() => loadedIds() > countBefore, DEVICE_CHECK_FLICK_TIMEOUT_MS, ctx.signal);
      instruction.update('Hold still…');
      await settle(ctx);
    } finally {
      stopTracking();
      instruction.hide();
    }
    return judge(
      source,
      before,
      { older_loaded: loaded },
      loaded ? 'older messages loaded, but nothing had to be corrected' : 'the top of the list was not reached in time'
    );
  },
};

/**
 * Resizes the artifact each time the list moves while the frame is above the
 * screen, as if the frame had reported a new height (artifact-host.ts). From
 * here, not from the frame: iOS stops a frame nobody sees, timers included.
 */
function resizeWhileScrolling(container: HTMLElement, frame: HTMLIFrameElement): () => void {
  let isTall = false;
  let last = -Infinity;
  const onScroll = (): void => {
    const now = performance.now();
    if (now - last < DEVICE_CHECK_ARTIFACT_RESIZE_MS) return;
    if (frame.getBoundingClientRect().bottom > container.getBoundingClientRect().top) return;
    last = now;
    isTall = !isTall;
    const height = isTall ? ARTIFACT_TALL_PX : ARTIFACT_SHORT_PX;
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'mp:height', height } }));
  };
  container.addEventListener('scroll', onScroll, { passive: true });
  return () => container.removeEventListener('scroll', onScroll);
}

const artifactResizeScroll: DeviceCheckScenario = {
  id: 'artifact-resize-scroll',
  title: 'Artifact resizes while you scroll',
  requires: 'touch',
  async run(ctx) {
    // The fixture's artifact (src/api/helpers/device_checks.py)
    const frame = ctx.container.querySelector<HTMLIFrameElement>('.artifact-card iframe');
    if (!frame) return { status: 'error', measurements: {}, notes: ['the test card is not in the list'] };
    // Start a screen below it: scrolling either way keeps it above the screen
    const offset = frame.getBoundingClientRect().bottom - ctx.container.getBoundingClientRect().top;
    ctx.container.scrollTop += offset + ctx.container.clientHeight;
    await settle(ctx);
    const source = corrector(ctx.container, 'artifact-resize');
    const before = scrollWriteStats()[source];
    const makeUps = countMakeUps(ctx.container);
    const instruction = ctx.instruct('Scroll slowly up and down, until this ends');
    // First: the scroll that resizes the frame counts as motion for its correction
    const stopTracking = trackScrollMotion(ctx.container);
    const stop = resizeWhileScrolling(ctx.container, frame);
    let counts: DeviceCheckMeasurements;
    let rested: boolean;
    try {
      try {
        await waitUntil(
          () => scrollWriteStats()[source].verified - before.verified >= DEVICE_CHECK_ARTIFACT_CORRECTIONS,
          DEVICE_CHECK_ARTIFACT_TIMEOUT_MS,
          ctx.signal
        );
      } finally {
        stop();
        stopTracking();
        makeUps.endScrolling();
      }
      // The list rests in here: what it made up counts
      instruction.update('Hold still…');
      rested = await waitUntil(makeUps.isStill, DEVICE_CHECK_REST_TIMEOUT_MS, ctx.signal);
      await settle(ctx);
    } finally {
      instruction.hide();
      counts = makeUps.stop();
    }
    if (!rested) {
      const seconds = DEVICE_CHECK_REST_TIMEOUT_MS / MS_PER_SECOND;
      const note = `the list never stood still within ${seconds} s of the scrolling (${counts.scrolls_after} scroll events, ${counts.travel_after_px}px moved)`;
      return { status: 'failed', measurements: { ...counts, rested: false }, notes: [note] };
    }
    // Only the session engine books what a drop owes; the old one has no make-up
    const unpaidPx = source === 'session' ? Number(counts.owed_px) - Number(counts.paid_px) : undefined;
    return judge(source, before, counts, 'the list did not move below the test card', unpaidPx);
  },
};

/** Run after the keyboard steps (the keyboard is closed by then). */
export const GESTURE_SCENARIOS: readonly DeviceCheckScenario[] = [olderMessagesFlick, artifactResizeScroll];
