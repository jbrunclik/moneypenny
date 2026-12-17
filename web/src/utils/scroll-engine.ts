/** Which code moves the message list on this device, until the new one is proven on a phone. */
import { KEYBOARD_BUILD_MARKER } from '../config';

const ENGINE_KEY = 'scrollEngine';

/** Whether this device runs the session engine (off unless turned on here). */
export function isSessionEngineOn(): boolean {
  try {
    return localStorage.getItem(ENGINE_KEY) === 'session';
  } catch {
    return false; // storage blocked: the engine everyone else has
  }
}

/** Takes effect when the app starts again: one page load has one engine. */
export function setSessionEngine(on: boolean): void {
  if (on) localStorage.setItem(ENGINE_KEY, 'session');
  else localStorage.removeItem(ENGINE_KEY);
}

/** The layout code this page runs, for the device checks and field reports. */
export function layoutBuildMarker(): string {
  return isSessionEngineOn() ? `${KEYBOARD_BUILD_MARKER}-session` : KEYBOARD_BUILD_MARKER;
}
