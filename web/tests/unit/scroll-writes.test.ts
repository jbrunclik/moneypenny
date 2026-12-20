import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetScrollWriteStats,
  scrollCompensationPx,
  scrollWriteStats,
  trackScrollMotion,
  writeScrollTop,
} from '@/utils/scroll-writes';
import { SCROLL_WRITE_MOVING_MS } from '@/config';

/** A scroll container whose writes land, or are dropped like iOS mid-coast. */
function fakeList(options: { drops?: boolean; scrollTop?: number; scrollHeight?: number; clientHeight?: number } = {}) {
  let top = options.scrollTop ?? 500;
  const el = {
    get scrollTop() {
      return top;
    },
    set scrollTop(value: number) {
      if (!options.drops) top = value;
    },
    scrollHeight: options.scrollHeight ?? 5000,
    clientHeight: options.clientHeight ?? 800,
    /** The list keeps coasting between frames */
    coast(px: number) {
      top += px;
    },
  };
  return el;
}

let frames: FrameRequestCallback[] = [];
function nextFrame(): void {
  const run = frames;
  frames = [];
  run.forEach((cb) => cb(0));
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  _resetScrollWriteStats();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('writeScrollTop', () => {
  it('writes the position and counts a write that landed', () => {
    const list = fakeList();
    writeScrollTop(list as unknown as HTMLElement, 900, 'pagination-prepend');
    expect(list.scrollTop).toBe(900);
    nextFrame();

    const stats = scrollWriteStats()['pagination-prepend'];
    expect(stats.writes).toBe(1);
    expect(stats.dropped).toBe(0);
  });

  it('counts a write iOS dropped, with how far it missed', () => {
    const list = fakeList({ drops: true });
    writeScrollTop(list as unknown as HTMLElement, 900, 'pagination-prepend');
    nextFrame();

    const stats = scrollWriteStats()['pagination-prepend'];
    expect(stats.dropped).toBe(1);
    expect(stats.maxMissPx).toBe(400);
    expect(stats.last).toEqual({ fromPx: 500, targetPx: 900, actualPx: 500, landed: false, moving: false });
  });

  it('a write that landed while the list kept coasting still counts as landed', () => {
    const list = fakeList();
    writeScrollTop(list as unknown as HTMLElement, 900, 'artifact-resize');
    list.coast(-40);
    nextFrame();

    expect(scrollWriteStats()['artifact-resize'].dropped).toBe(0);
  });

  it('a dropped write during a coast is still caught', () => {
    const list = fakeList({ drops: true });
    writeScrollTop(list as unknown as HTMLElement, 900, 'artifact-resize');
    list.coast(-40);
    nextFrame();

    expect(scrollWriteStats()['artifact-resize'].dropped).toBe(1);
  });

  it('judges against the position the browser could reach (clamped to the end)', () => {
    const list = fakeList({ scrollTop: 4100, scrollHeight: 5000, clientHeight: 800 });
    writeScrollTop(list as unknown as HTMLElement, 4300, 'thinking-toggle');
    nextFrame();

    expect(scrollWriteStats()['thinking-toggle'].dropped).toBe(0);
  });

  it('ignores writes too small to tell apart from a coast', () => {
    const list = fakeList({ drops: true });
    writeScrollTop(list as unknown as HTMLElement, 501, 'image-growth');
    nextFrame();

    expect(scrollWriteStats()['image-growth']).toMatchObject({ writes: 1, verified: 0, dropped: 0 });
  });

  it('returns a copy: later writes do not change an earlier snapshot', () => {
    const before = scrollWriteStats();
    writeScrollTop(fakeList() as unknown as HTMLElement, 900, 'pagination-prepend');
    nextFrame();

    expect(before['pagination-prepend'].writes).toBe(0);
  });
});

describe('trackScrollMotion', () => {
  /** A real element (it takes listeners) with a position that writes and coasts move */
  function trackedList(): HTMLElement & { coast(px: number): void } {
    const el = document.createElement('div');
    let top = 500;
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => (top = v), configurable: true });
    Object.defineProperty(el, 'scrollHeight', { value: 5000 });
    Object.defineProperty(el, 'clientHeight', { value: 800 });
    return Object.assign(el, {
      coast(px: number): void {
        top += px;
        el.dispatchEvent(new Event('scroll'));
      },
    });
  }

  let now = 1000;
  beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });

  it('marks a write made while the list was still moving', () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    list.coast(-30);
    now += SCROLL_WRITE_MOVING_MS / 2;
    writeScrollTop(list, 900, 'pagination-prepend');
    nextFrame();
    stop();

    const stats = scrollWriteStats()['pagination-prepend'];
    expect(stats.midMotion).toBe(1);
    expect(stats.last?.moving).toBe(true);
  });

  it('a write after the list came to rest is not mid-motion', () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    list.coast(-30);
    now += SCROLL_WRITE_MOVING_MS * 2;
    for (let i = 0; i < 12; i++) nextFrame(); // the frames of that time
    writeScrollTop(list, 900, 'pagination-prepend');
    nextFrame();
    stop();

    expect(scrollWriteStats()['pagination-prepend']).toMatchObject({ verified: 1, midMotion: 0 });
  });

  it('on a slow page, a move in the last frame still counts though it is longer ago than the window', () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    list.coast(-30);
    now += SCROLL_WRITE_MOVING_MS * 1.5;
    nextFrame(); // one long frame
    writeScrollTop(list, 900, 'pagination-prepend');
    nextFrame();
    stop();

    expect(scrollWriteStats()['pagination-prepend'].midMotion).toBe(1);
  });

  it("a write's own scroll event is not motion", () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    writeScrollTop(list, 900, 'pagination-prepend');
    list.dispatchEvent(new Event('scroll')); // the browser reports the write itself
    now += 10;
    writeScrollTop(list, 300, 'pagination-prepend');
    nextFrame();
    stop();

    expect(scrollWriteStats()['pagination-prepend'].midMotion).toBe(0);
  });

  it('allows for the coast: a write that landed is not taken for a drop when the list moves as far by the next frame', () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    // Coasting up 60px a frame
    for (let i = 0; i < 3; i++) {
      list.coast(-60);
      now += 16;
    }
    writeScrollTop(list, list.scrollTop + 50, 'session'); // a 50px correction
    now += 16;
    list.coast(-60); // the coast goes on from where the write put it
    nextFrame();
    stop();

    expect(scrollWriteStats().session).toMatchObject({ verified: 1, midMotion: 1, dropped: 0 });
  });

  it('still catches a drop during a fast coast', () => {
    const list = trackedList();
    const stop = trackScrollMotion(list);
    for (let i = 0; i < 3; i++) {
      list.coast(-60);
      now += 16;
    }
    const before = list.scrollTop;
    writeScrollTop(list, before + 50, 'session');
    list.scrollTop = before; // iOS ignored it
    now += 16;
    list.coast(-60);
    nextFrame();
    stop();

    expect(scrollWriteStats().session).toMatchObject({ verified: 1, dropped: 1 });
  });

  it('stops listening once stopped', () => {
    const list = trackedList();
    trackScrollMotion(list)();
    list.coast(-30);
    writeScrollTop(list, 900, 'pagination-prepend');
    nextFrame();

    expect(scrollWriteStats()['pagination-prepend'].midMotion).toBe(0);
  });
});

describe('scrollCompensationPx', () => {
  it('adds up the moves made here, so a listener can take them off', () => {
    const list = fakeList();
    writeScrollTop(list as unknown as HTMLElement, 900, 'pagination-prepend');
    writeScrollTop(list as unknown as HTMLElement, 850, 'thinking-toggle');
    expect(scrollCompensationPx()).toBe(350);
  });
});
