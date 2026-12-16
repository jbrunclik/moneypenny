/**
 * What the next message (or the whole chat) is set to, as chips inside the
 * message box: web search and image generation for one message, incognito
 * until it is turned off. The switches themselves are in the box's options
 * menu (core/toolbar.ts); a chip's close button presses its switch.
 */
import { useStore } from '../state/store';
import type { AppState } from '../state/store';
import { createElement, getElementById } from '../utils/dom';
import { CHECK_ICON, CLOSE_ICON, createIconButton, createIconElement } from '../utils/icons';

interface Mode {
  label: string;
  /** The switch in the options menu */
  switchId: string;
  name: string;
}

const INCOGNITO: Mode = { label: 'Incognito', name: 'incognito', switchId: 'anonymous-btn' };
const FORCED_TOOLS: Record<string, Mode> = {
  web_search: { label: 'Web · next message', name: 'web search', switchId: 'search-btn' },
  generate_image: { label: 'Image · next message', name: 'image generation', switchId: 'imagegen-btn' },
};

function activeModes(state: AppState): Mode[] {
  const convId = state.currentConversation?.id;
  const incognito = convId ? state.getAnonymousMode(convId) : state.pendingAnonymousMode;
  const forced = state.forceTools.map((tool) => FORCED_TOOLS[tool]).filter((mode): mode is Mode => Boolean(mode));
  return [...(incognito ? [INCOGNITO] : []), ...forced];
}

function chip(mode: Mode): HTMLElement {
  const off = createIconButton(
    { type: 'button', class: 'composer-mode-off', 'aria-label': `Turn off ${mode.name}`, title: `Turn off ${mode.name}` },
    CLOSE_ICON
  );
  off.addEventListener('click', () => {
    getElementById(mode.switchId)?.click();
    getElementById('message-input')?.focus({ preventScroll: true });
  });
  return createElement('span', { class: 'composer-mode' }, [
    createIconElement('composer-mode-check', CHECK_ICON),
    createElement('span', { class: 'composer-mode-label' }, [mode.label]),
    off,
  ]);
}

/** Keep the chips in step with the store. */
export function initComposerModes(): void {
  useStore.subscribe(
    (state) => activeModes(state),
    (modes) => {
      const container = getElementById('composer-modes');
      if (!container) return;
      container.classList.toggle('hidden', modes.length === 0);
      container.replaceChildren(...modes.map(chip));
    },
    { fireImmediately: true, equalityFn: (a, b) => a.map((m) => m.label).join() === b.map((m) => m.label).join() }
  );
}
