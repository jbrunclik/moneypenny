/** Which code moves the message list on this device: the session engine, unless the old one was chosen here. */
import { KEYBOARD_BUILD_MARKER } from '../config';

const ENGINE_KEY = 'scrollEngine';
const OLD_ENGINE = 'old';

/** Whether this device runs the session engine (everyone's since Dec 17 2026). */
export function isSessionEngineOn(): boolean {
  try {
    return localStorage.getItem(ENGINE_KEY) !== OLD_ENGINE;
  } catch {
    return true; // storage blocked: the engine everyone else has
  }
}

/** Takes effect when the app starts again: one page load has one engine. */
export function setSessionEngine(on: boolean): void {
  if (on) localStorage.removeItem(ENGINE_KEY);
  else localStorage.setItem(ENGINE_KEY, OLD_ENGINE);
}

/** The layout code this page runs, for the device checks and field reports. */
export function layoutBuildMarker(): string {
  return isSessionEngineOn() ? `${KEYBOARD_BUILD_MARKER}-session` : KEYBOARD_BUILD_MARKER;
}
