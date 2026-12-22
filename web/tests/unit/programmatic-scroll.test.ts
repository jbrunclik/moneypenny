/**
 * Programmatic scrolls: the owner of the list is told where to go, and its
 * scroll events count as ours until shortly after it arrived.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isProgrammaticScrollActive,
  programmaticScrollToBottom,
  programmaticScrollToElementTop,
  programmaticScrollToPosition,
} from '@/utils/programmatic-scroll';
import { setScrollOwner } from '@/utils/scroll-owner';
import { fakeScrollOwner } from './scroll-session/fake-owner';

describe('programmatic scroll', () => {
  let list: HTMLElement;
  /** Ends each scroll, in the order they were started */
  let done: (() => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    list = document.createElement('div');
    done = [];
  });

  afterEach(() => {
    vi.runOnlyPendingTimers(); // tokens left over
    vi.useRealTimers();
  });

  function owned(): ReturnType<typeof fakeScrollOwner> {
    const owner = fakeScrollOwner({
      follow: vi.fn((_smooth, onDone) => void done.push(onDone!)),
      goTo: vi.fn((_target, _block, _smooth, onDone) => void done.push(onDone!)),
    });
    setScrollOwner(list, owner);
    return owner;
  }

  it('tells the owner where to go', () => {
    const owner = owned();
    const target = document.createElement('div');
    programmaticScrollToBottom(list);
    programmaticScrollToElementTop(list, target);
    programmaticScrollToPosition(list, 120, false);
    expect(owner.follow).toHaveBeenCalledWith(false, expect.any(Function));
    expect(owner.goTo).toHaveBeenNthCalledWith(1, target, 'start', true, expect.any(Function));
    expect(owner.goTo).toHaveBeenNthCalledWith(2, 120, 'start', false, expect.any(Function));
  });

  it('counts as ours until shortly after it ends', () => {
    owned();
    programmaticScrollToBottom(list, true);
    vi.advanceTimersByTime(500);
    expect(isProgrammaticScrollActive()).toBe(true);
    done[0]!();
    // Its scroll events dispatch a frame later and still count as ours
    expect(isProgrammaticScrollActive()).toBe(true);
    vi.advanceTimersByTime(200);
    expect(isProgrammaticScrollActive()).toBe(false);
  });

  it('overlapping scrolls do not end each other early', () => {
    owned();
    programmaticScrollToBottom(list, true);
    programmaticScrollToPosition(list, 0);
    done[1]!();
    vi.advanceTimersByTime(500);
    expect(isProgrammaticScrollActive()).toBe(true);
    done[0]!();
    vi.advanceTimersByTime(200);
    expect(isProgrammaticScrollActive()).toBe(false);
  });

  it('one that never ends expires instead of muting user scrolls forever', () => {
    owned();
    programmaticScrollToBottom(list, true);
    vi.advanceTimersByTime(3100);
    expect(isProgrammaticScrollActive()).toBe(false);
  });

  it('does nothing for a list without an owner', () => {
    const owner = owned();
    programmaticScrollToBottom(document.createElement('div'));
    expect(owner.follow).not.toHaveBeenCalled();
    expect(isProgrammaticScrollActive()).toBe(false);
  });
});
