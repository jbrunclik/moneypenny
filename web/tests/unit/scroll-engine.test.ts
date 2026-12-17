import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEYBOARD_BUILD_MARKER } from '@/config';
import { isSessionEngineOn, layoutBuildMarker, setSessionEngine } from '@/utils/scroll-engine';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the scroll engine switch', () => {
  it('is on until turned off here, and names itself in the reports', () => {
    expect(isSessionEngineOn()).toBe(true);
    expect(layoutBuildMarker()).toBe(`${KEYBOARD_BUILD_MARKER}-session`);
    setSessionEngine(false);
    expect(isSessionEngineOn()).toBe(false);
    expect(layoutBuildMarker()).toBe(KEYBOARD_BUILD_MARKER);
    setSessionEngine(true);
    expect(isSessionEngineOn()).toBe(true);
  });

  it('stays on for a device that turned it on before it was the default', () => {
    localStorage.setItem('scrollEngine', 'session');
    expect(isSessionEngineOn()).toBe(true);
  });

  it('is on when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      clear: () => undefined,
    });
    expect(isSessionEngineOn()).toBe(true);
  });
});
