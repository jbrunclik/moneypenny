/**
 * The gesture steps of the device checks, outside a device: what they report
 * when there is nothing to measure (the real gestures need an iPhone).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GESTURE_SCENARIOS } from '@/core/device-checks/gesture-scenarios';
import type { DeviceCheckContext } from '@/core/device-checks/scenarios';
import { scrollDebug } from '@/utils/dom';
import { _resetScrollWriteStats, writeScrollTop } from '@/utils/scroll-writes';
import { DEVICE_CHECK_ARTIFACT_TIMEOUT_MS } from '@/config';

const [flick, artifact] = GESTURE_SCENARIOS;

function context(container: HTMLElement): DeviceCheckContext & { texts: string[] } {
  const texts: string[] = [];
  return {
    container,
    signal: new AbortController().signal,
    askTap: () => Promise.resolve(),
    instruct(text) {
      texts.push(text);
      return { update: (next: string) => texts.push(next), hide: () => texts.push('(hidden)') };
    },
    shared: { turnEl: null, keyboardShown: false },
    texts,
  };
}

beforeEach(() => {
  _resetScrollWriteStats();
  document.body.innerHTML = '<div id="messages"></div>';
});

afterEach(() => {
  vi.useRealTimers();
});

describe('gesture steps', () => {
  it('run in order: the flick, then the artifact', () => {
    expect(GESTURE_SCENARIOS.map((s) => [s.id, s.requires])).toEqual([
      ['older-messages-flick', 'touch'],
      ['artifact-resize-scroll', 'touch'],
    ]);
  });

  it('the flick is skipped when the chat has no older messages to load', async () => {
    const outcome = await flick!.run(context(document.getElementById('messages')!));
    expect(outcome).toMatchObject({ status: 'skipped', notes: ['no older messages to load'] });
  });

  it('the artifact step reports an error when the test card is missing', async () => {
    const outcome = await artifact!.run(context(document.getElementById('messages')!));
    expect(outcome).toMatchObject({ status: 'error', notes: ['the test card is not in the list'] });
  });

  it('the artifact step says what to do and judges the corrections made meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    const container = document.getElementById('messages')!;
    container.innerHTML = '<div class="artifact-card"><iframe></iframe></div>';
    // A tall list whose scroll writes are ignored, like iOS mid-coast
    Object.defineProperty(container, 'scrollHeight', { value: 5000 });
    Object.defineProperty(container, 'clientHeight', { value: 800 });
    Object.defineProperty(container, 'scrollTop', { get: () => 0, set: () => undefined });
    const ctx = context(container);
    const running = artifact!.run(ctx);
    // A correction during the countdown that the browser ignored (jsdom keeps scrollTop at 0)
    await vi.advanceTimersByTimeAsync(1500);
    // - and the session never got to make up
    writeScrollTop(container, 400, { onDropped: () => scrollDebug('session-owed', { px: 400, gesture: true }) });
    await vi.advanceTimersByTimeAsync(DEVICE_CHECK_ARTIFACT_TIMEOUT_MS + 10_000);
    const outcome = await running;

    expect(ctx.texts[0]).toBe('Scroll slowly up and down, until this ends');
    expect(ctx.texts).toContain('(hidden)');
    expect(outcome.status).toBe('failed');
    expect(outcome.measurements).toMatchObject({ verified: 1, dropped: 1, owed_px: 400, paid_px: 0 });
  });

  it('counts the corrections made while the list moves', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    const container = document.getElementById('messages')!;
    container.innerHTML = '<div class="artifact-card"><iframe></iframe></div>';
    Object.defineProperty(container, 'scrollHeight', { value: 5000 });
    Object.defineProperty(container, 'clientHeight', { value: 800 });
    container.scrollTop = 0;
    const running = artifact!.run(context(container));
    await vi.advanceTimersByTimeAsync(1500);
    for (const top of [400, 800, 400]) {
      container.scrollTop += 7; // the reader's own scroll, just before
      container.dispatchEvent(new Event('scroll'));
      writeScrollTop(container, top);
      await vi.advanceTimersByTimeAsync(50); // checked on the next frame
    }
    // Three are enough: it ends long before its limit
    await vi.advanceTimersByTimeAsync(5000);
    const outcome = await running;
    expect(outcome).toMatchObject({ status: 'passed', measurements: { verified: 3, mid_motion: 3 } });
  });

  it('corrections that all came with the list at rest read "not tested", not passed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame'] });
    const container = document.getElementById('messages')!;
    container.innerHTML = '<div class="artifact-card"><iframe></iframe></div>';
    Object.defineProperty(container, 'scrollHeight', { value: 5000 });
    Object.defineProperty(container, 'clientHeight', { value: 800 });
    container.scrollTop = 0;
    const running = artifact!.run(context(container));
    await vi.advanceTimersByTimeAsync(1500);
    for (const top of [400, 800, 400]) {
      writeScrollTop(container, top);
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(5000);
    const outcome = await running;
    expect(outcome).toMatchObject({ status: 'skipped', measurements: { verified: 3, mid_motion: 0 } });
    expect(outcome.notes[0]).toMatch(/^not tested/);
  });
});
