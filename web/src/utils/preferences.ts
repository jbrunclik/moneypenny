/**
 * Per-device UI preferences (localStorage-backed, like location sharing).
 */

const SIDEBAR_PREVIEWS_KEY = 'sidebar_previews_enabled';
const CHAT_TITLES_HIDDEN_KEY = 'chat_titles_hidden';
const SWIPE_QUICK_ACTION_KEY = 'swipe_quick_action';
const TEXT_SIZE_KEY = 'text_size';
const PROJECTS_FOLDED_KEY = 'sidebar_projects_folded';

export type SwipeQuickAction = 'archive' | 'delete';

/** Which action sits next to ⋯ More on a swiped conversation row. */
export function getSwipeQuickAction(): SwipeQuickAction {
  return localStorage.getItem(SWIPE_QUICK_ACTION_KEY) === 'delete' ? 'delete' : 'archive';
}

export function setSwipeQuickAction(action: SwipeQuickAction): void {
  localStorage.setItem(SWIPE_QUICK_ACTION_KEY, action);
}

/** Sidebar message previews: enabled unless explicitly turned off. */
export function isSidebarPreviewsEnabled(): boolean {
  return localStorage.getItem(SIDEBAR_PREVIEWS_KEY) !== 'false';
}

export function setSidebarPreviewsEnabled(enabled: boolean): void {
  localStorage.setItem(SIDEBAR_PREVIEWS_KEY, String(enabled));
}

/** Generic names instead of chat titles, for a screen others can see: off unless turned on. */
export function areChatTitlesHidden(): boolean {
  return localStorage.getItem(CHAT_TITLES_HIDDEN_KEY) === 'true';
}

export function setChatTitlesHidden(hidden: boolean): void {
  localStorage.setItem(CHAT_TITLES_HIDDEN_KEY, String(hidden));
  document.dispatchEvent(new Event('chat-titles:changed'));
}

/** The sidebar's Projects group: open unless folded on this device. */
export function isProjectsFolded(): boolean {
  return localStorage.getItem(PROJECTS_FOLDED_KEY) === 'true';
}

export function setProjectsFolded(folded: boolean): void {
  localStorage.setItem(PROJECTS_FOLDED_KEY, String(folded));
}

/**
 * Text size (Nov 17 2026): scales the root font size, and with it every rem.
 * No smaller step: iOS zooms the page into a focused input under 16px.
 */
export const TEXT_SIZES = ['default', 'large', 'larger'] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

export function getTextSize(): TextSize {
  const saved = localStorage.getItem(TEXT_SIZE_KEY);
  return TEXT_SIZES.find((size) => size === saved) ?? 'default';
}

export function setTextSize(size: TextSize): void {
  localStorage.setItem(TEXT_SIZE_KEY, size);
  applyTextSize(size);
}

/** Put the size on <html> (base.css scales the root font size from it). */
export function applyTextSize(size: TextSize = getTextSize()): void {
  if (size === 'default') {
    delete document.documentElement.dataset.textSize;
  } else {
    document.documentElement.dataset.textSize = size;
  }
}
