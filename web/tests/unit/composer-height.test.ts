/**
 * Unit tests for the composer-height publisher (--composer-height).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanupComposerHeight, initComposerHeight } from '@/core/composer-height';
import { setScrollOwner, type ScrollOwner } from '@/utils/scroll-owner';
import { fakeScrollOwner } from './scroll-session/fake-owner';

function getVar(): string {
  return document.documentElement.style.getPropertyValue('--composer-height');
}

describe('composer height', () => {
  let inputArea: HTMLDivElement;

  beforeEach(() => {
    document.body.innerHTML = '<div class="input-area"></div>';
    inputArea = document.querySelector('.input-area') as HTMLDivElement;
    // jsdom has no layout - stub the rects. No .input-container child here, so
    // the pill falls back to inputArea; footprint = bottom - top = 72.
    vi.spyOn(inputArea, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 72,
      height: 72,
    } as DOMRect);
  });

  afterEach(() => {
    cleanupComposerHeight();
  });

  it('publishes the composer height on init', () => {
    initComposerHeight();
    expect(getVar()).toBe('72px');
  });

  it('does nothing when there is no composer', () => {
    document.body.innerHTML = '';
    initComposerHeight();
    expect(getVar()).toBe('');
  });

  it('clears the variable on cleanup', () => {
    initComposerHeight();
    expect(getVar()).toBe('72px');
    cleanupComposerHeight();
    expect(getVar()).toBe('');
  });
});

describe('composer height and the message list', () => {
  let inputArea: HTMLDivElement;
  let rect: { top: number; bottom: number; height: number };
  let resizeCallback: (() => void) | null;
  let owner: ScrollOwner;

  beforeEach(() => {
    document.body.innerHTML = '<div id="messages"></div><div class="input-area"></div>';
    inputArea = document.querySelector('.input-area') as HTMLDivElement;
    rect = { top: 0, bottom: 72, height: 72 };
    vi.spyOn(inputArea, 'getBoundingClientRect').mockImplementation(() => rect as DOMRect);
    resizeCallback = null;
    // jsdom has no ResizeObserver - capture the callback so a test can fire it
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resizeCallback = cb;
        }
        observe(): void {}
        disconnect(): void {}
      }
    );
    owner = fakeScrollOwner();
    setScrollOwner(document.getElementById('messages')!, owner);
  });

  afterEach(() => {
    cleanupComposerHeight();
    vi.unstubAllGlobals();
  });

  it('tells the list its room changed, only when it did', () => {
    initComposerHeight();
    vi.mocked(owner.reconcile).mockClear();
    resizeCallback?.(); // same height
    expect(owner.reconcile).not.toHaveBeenCalled();

    rect = { top: 0, bottom: 120, height: 120 };
    vi.mocked(owner.reconcile).mockImplementation(() => {
      // The new height is in place by then: it is what the list measures
      expect(getVar()).toBe('120px');
    });
    resizeCallback?.();
    expect(owner.reconcile).toHaveBeenCalledTimes(1);
  });
});
