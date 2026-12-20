// SVG icons used throughout the app

declare const ICON_BRAND: unique symbol;

/**
 * Trusted static icon markup. Only `icon()` in this module mints one, so a value
 * of this type is never user data (F3): `setIcon` may parse it as HTML.
 */
export type IconHtml = string & { readonly [ICON_BRAND]: true };

function icon(markup: string): IconHtml {
  return markup as IconHtml;
}

// Each icon is parsed once; later uses clone the parsed nodes
const parsedIcons = new Map<IconHtml, DocumentFragment>();

function parseIcon(markup: IconHtml): DocumentFragment {
  let fragment = parsedIcons.get(markup);
  if (!fragment) {
    const parsed = new DOMParser().parseFromString(markup, 'text/html').body;
    fragment = document.createDocumentFragment();
    fragment.append(...Array.from(parsed.childNodes, (node) => document.importNode(node, true)));
    parsedIcons.set(markup, fragment);
  }
  return fragment;
}

/**
 * Replace an element's children with a static icon - the same nodes
 * `el.innerHTML = ICON` would produce, without an innerHTML write.
 */
export function setIcon(el: Element, markup: IconHtml): void {
  el.replaceChildren(parseIcon(markup).cloneNode(true));
}

/** A fresh copy of a static icon's nodes, to append among other children. */
export function iconNodes(markup: IconHtml): DocumentFragment {
  return parseIcon(markup).cloneNode(true) as DocumentFragment;
}

/** A button holding only a static icon: `<button …attributes>ICON</button>`. */
export function createIconButton(attributes: Record<string, string>, markup: IconHtml): HTMLButtonElement {
  const button = document.createElement('button');
  for (const [key, value] of Object.entries(attributes)) button.setAttribute(key, value);
  setIcon(button, markup);
  return button;
}

/** A new element of the given class holding a static icon: `<span class="…">ICON</span>`. */
export function createIconElement(className: string, markup: IconHtml, tag: 'span' | 'div' = 'span'): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  setIcon(el, markup);
  return el;
}

/**
 * AI assistant avatar (robot image)
 */
export const AI_AVATAR = icon(`<img src="/static/face.png" alt="Moneypenny" class="ai-avatar-img">`);

/**
 * Get SVG icon for file type
 */
export function getFileIcon(mimeType: string): IconHtml {
  if (mimeType.startsWith('image/')) {
    return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
      <circle cx="8.5" cy="8.5" r="1.5"/>
      <polyline points="21,15 16,10 5,21"/>
    </svg>`);
  }
  if (mimeType === 'application/pdf') {
    return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
      <polyline points="14,2 14,8 20,8"/>
      <path d="M9 15h6"/>
      <path d="M9 11h6"/>
    </svg>`);
  }
  if (mimeType.startsWith('audio/')) {
    return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
      <path d="M9 18V5l12-2v13"/>
      <circle cx="6" cy="18" r="3"/>
      <circle cx="18" cy="16" r="3"/>
    </svg>`);
  }
  if (mimeType.endsWith('spreadsheetml.sheet')) {
    return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
      <polyline points="14,2 14,8 20,8"/>
      <rect x="8" y="12" width="8" height="6"/>
      <line x1="12" y1="12" x2="12" y2="18"/>
      <line x1="8" y1="15" x2="16" y2="15"/>
    </svg>`);
  }
  if (mimeType.startsWith('text/') || mimeType.startsWith('application/vnd.openxmlformats-officedocument.')) {
    return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
      <polyline points="14,2 14,8 20,8"/>
      <line x1="16" y1="13" x2="8" y2="13"/>
      <line x1="16" y1="17" x2="8" y2="17"/>
    </svg>`);
  }
  // Generic file icon
  return icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/>
    <polyline points="14,2 14,8 20,8"/>
  </svg>`);
}

/**
 * Back chevron (chat header back button)
 */
export const CHAT_HEADER_BACK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`);

/**
 * Close icon (X)
 */
export const CLOSE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="18" y1="6" x2="6" y2="18"/>
  <line x1="6" y1="6" x2="18" y2="18"/>
</svg>`);

/**
 * Trash/delete icon
 */
export const DELETE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
  <path d="M3 6h18M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/>
</svg>`);

/**
 * Edit/pencil icon (for rename)
 */
export const EDIT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
</svg>`);

/**
 * Download icon
 */
export const DOWNLOAD_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/>
  <polyline points="7,10 12,15 17,10"/>
  <line x1="12" y1="15" x2="12" y2="3"/>
</svg>`);

/**
 * Logout icon
 */
export const LOGOUT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
  <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/>
  <polyline points="16,17 21,12 16,7"/>
  <line x1="21" y1="12" x2="9" y2="12"/>
</svg>`);

/**
 * Send icon (arrow up)
 */
export const SEND_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 20V4m-7 7 7-7 7 7"/>
</svg>`);

/**
 * Attach/paperclip icon
 */
export const ATTACH_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>
</svg>`);

/** Answer feedback: a thumbs-down, outline (not given) and filled (given) */
export const THUMBS_DOWN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M17 14V2"/>
  <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>
</svg>`);

export const THUMBS_DOWN_FILLED_ICON = icon(`<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M17 14V2"/>
  <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>
</svg>`);

/**
 * Copy icon (clipboard)
 */
export const COPY_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
  <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
</svg>`);

/**
 * Check/success icon
 */
export const CHECK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="20 6 9 17 4 12"/>
</svg>`);

/**
 * Checklist/tasks icon (for Todoist)
 */
export const CHECKLIST_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="10" y1="6" x2="21" y2="6"/>
  <line x1="10" y1="12" x2="21" y2="12"/>
  <line x1="10" y1="18" x2="21" y2="18"/>
  <polyline points="3 6 4 7 6 5"/>
  <polyline points="3 12 4 13 6 11"/>
  <polyline points="3 18 4 19 6 17"/>
</svg>`);

export const CALENDAR_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
  <line x1="16" y1="2" x2="16" y2="6"/>
  <line x1="8" y1="2" x2="8" y2="6"/>
  <line x1="3" y1="10" x2="21" y2="10"/>
</svg>`);

/**
 * Map pin/location icon
 */
export const MAP_PIN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/>
  <circle cx="12" cy="10" r="3"/>
</svg>`);

/**
 * Clock icon
 */
export const CLOCK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="10"/>
  <polyline points="12 6 12 12 16 14"/>
</svg>`);

/**
 * Closed padlock icon (protected memory)
 */
export const LOCK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="11" width="18" height="11" rx="2"/>
  <path d="M7 11V7a5 5 0 0110 0v4"/>
</svg>`);

/**
 * Open padlock icon (unprotected memory)
 */
export const UNLOCK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="11" width="18" height="11" rx="2"/>
  <path d="M7 11V7a5 5 0 019.9-1"/>
</svg>`);

/**
 * Restore icon (counter-clockwise arrow)
 */
export const RESTORE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3 12a9 9 0 109-9 9 9 0 00-6.36 2.64L3 8"/>
  <polyline points="3 3 3 8 8 8"/>
</svg>`);

/**
 * History icon (clock with rotate arrow)
 */
export const HISTORY_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
  <path d="M3 3v5h5"/>
  <path d="M12 7v5l4 2"/>
</svg>`);

/**
 * Sunrise icon (for tomorrow/new day)
 */
export const SUNRISE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 2v8"/>
  <path d="m4.93 10.93 1.41 1.41"/>
  <path d="M2 18h2"/>
  <path d="M20 18h2"/>
  <path d="m19.07 10.93-1.41 1.41"/>
  <path d="M22 22H2"/>
  <path d="m8 6 4-4 4 4"/>
  <path d="M16 18a4 4 0 0 0-8 0"/>
</svg>`);

/**
 * Microphone icon (for voice input)
 */
export const MICROPHONE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"/>
  <path d="M19 10v2a7 7 0 01-14 0v-2"/>
  <line x1="12" y1="19" x2="12" y2="23"/>
  <line x1="8" y1="23" x2="16" y2="23"/>
</svg>`);

/**
 * Speaker icon (for text-to-speech)
 */
export const SPEAKER_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
  <path d="M15.54 8.46a5 5 0 010 7.07"/>
  <path d="M19.07 4.93a10 10 0 010 14.14"/>
</svg>`);

/**
 * Stop icon (square, for stopping recording)
 */
export const STOP_ICON = icon(`<svg viewBox="0 0 24 24" fill="currentColor">
  <rect x="6" y="6" width="12" height="12" rx="1"/>
</svg>`);

/**
 * Search/magnifying glass icon (for web search)
 */
export const SEARCH_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="11" cy="11" r="8"/>
  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
</svg>`);

/**
 * Stream icon (for streaming toggle - signal/broadcast)
 */
export const STREAM_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/>
  <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/>
  <circle cx="12" cy="12" r="2" fill="currentColor"/>
  <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/>
  <path d="M19.1 4.9C23 8.8 23 15.2 19.1 19.1"/>
</svg>`);

/**
 * Stream off icon (streaming disabled)
 */
export const STREAM_OFF_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="2" fill="currentColor"/>
  <line x1="4" y1="4" x2="20" y2="20"/>
</svg>`);

/**
 * Plus icon in circle (for new chat button)
 */
export const PLUS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="10"/>
  <line x1="12" y1="8" x2="12" y2="16"/>
  <line x1="8" y1="12" x2="16" y2="12"/>
</svg>`);

/**
 * Chevron down icon (for scroll to bottom)
 */
export const CHEVRON_DOWN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="6 9 12 15 18 9"/>
</svg>`);

/**
 * Refresh icon (for version update banner)
 */
export const REFRESH_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M21 2v6h-6"/>
  <path d="M3 12a9 9 0 0 1 15-6.7L21 8"/>
  <path d="M3 22v-6h6"/>
  <path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>
</svg>`);

/**
 * Globe/link icon (for web sources)
 */
export const SOURCES_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="10"/>
  <line x1="2" y1="12" x2="22" y2="12"/>
  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
</svg>`);

/**
 * Globe icon (for browser tool - reuses sources globe design)
 * @alias
 */
export const GLOBE_ICON = SOURCES_ICON;

/**
 * Sparkles icon (for image generation)
 */
export const SPARKLES_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 3L13.5 8.5L19 10L13.5 11.5L12 17L10.5 11.5L5 10L10.5 8.5L12 3Z"/>
  <path d="M19 14L19.75 16.25L22 17L19.75 17.75L19 20L18.25 17.75L16 17L18.25 16.25L19 14Z"/>
  <path d="M6 18L6.5 19.5L8 20L6.5 20.5L6 22L5.5 20.5L4 20L5.5 19.5L6 18Z"/>
</svg>`);

/**
 * Dollar/cost icon (for message cost)
 */
/** Dollar sign in the cost history popup */
export const COST_HISTORY_ICON = icon(
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`
);

export const COST_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="12" y1="1" x2="12" y2="23"/>
  <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
</svg>`);

/**
 * Warning/alert triangle icon (for warnings)
 */
export const WARNING_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
  <line x1="12" y1="9" x2="12" y2="13"/>
  <line x1="12" y1="17" x2="12.01" y2="17"/>
</svg>`);

/**
 * Alert circle icon (error toasts - distinct from the X dismiss button)
 */
export const ALERT_CIRCLE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="10"/>
  <line x1="12" y1="8" x2="12" y2="12"/>
  <line x1="12" y1="16" x2="12.01" y2="16"/>
</svg>`);

/**
 * Info circle icon (for informational messages)
 */
export const INFO_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="10"/>
  <line x1="12" y1="16" x2="12" y2="12"/>
  <line x1="12" y1="8" x2="12.01" y2="8"/>
</svg>`);

/**
 * Phone icon (for WhatsApp/phone settings)
 */
export const PHONE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
</svg>`);

/**
 * Link/chain icon (for URL fetching)
 */
export const LINK_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
  <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
</svg>`);

/**
 * Chevron right icon (for expandable sections)
 */
export const CHEVRON_RIGHT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="9 18 15 12 9 6"/>
</svg>`);

/**
 * Brain icon (for AI thinking indicator)
 */
export const BRAIN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 1.98-3A2.5 2.5 0 0 1 9.5 2Z"/>
  <path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-1.98-3A2.5 2.5 0 0 0 14.5 2Z"/>
</svg>`);

/**
 * Code/terminal icon (for code execution)
 */
export const CODE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="16 18 22 12 16 6"/>
  <polyline points="8 6 2 12 8 18"/>
</svg>`);

/**
 * Settings/gear icon
 */
export const SETTINGS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="3"/>
  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
</svg>`);

/**
 * Sun icon (for light mode)
 */
export const SUN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="5"/>
  <line x1="12" y1="1" x2="12" y2="3"/>
  <line x1="12" y1="21" x2="12" y2="23"/>
  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
  <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
  <line x1="1" y1="12" x2="3" y2="12"/>
  <line x1="21" y1="12" x2="23" y2="12"/>
  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
  <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
</svg>`);

/**
 * Moon icon (for dark mode)
 */
export const MOON_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
</svg>`);

/**
 * Monitor/desktop icon (for system color scheme)
 */
export const TEXT_SIZE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="4 7 4 4 20 4 20 7"/>
  <line x1="9" y1="20" x2="15" y2="20"/>
  <line x1="12" y1="4" x2="12" y2="20"/>
</svg>`);

export const MONITOR_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="2" y="3" width="20" height="14" rx="2" ry="2"/>
  <line x1="8" y1="21" x2="16" y2="21"/>
  <line x1="12" y1="17" x2="12" y2="21"/>
</svg>`);

/**
 * Incognito icon (detective/spy style - hat and glasses silhouette for anonymous mode)
 */
export const INCOGNITO_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2 12h20"/>
  <path d="M5 12c0-4 3-8 7-8s7 4 7 8"/>
  <circle cx="8" cy="17" r="3"/>
  <circle cx="16" cy="17" r="3"/>
  <path d="M11 17h2"/>
</svg>`);

/**
 * Planner icon (calendar with checkmark - represents daily planning)
 */
export const PLANNER_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
  <line x1="16" y1="2" x2="16" y2="6"/>
  <line x1="8" y1="2" x2="8" y2="6"/>
  <line x1="3" y1="10" x2="21" y2="10"/>
  <polyline points="9 16 11 18 15 14"/>
</svg>`);

/**
 * Clear/reset icon (for clearing planner conversation)
 */
export const STAR_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
</svg>`);

export const CLEAR_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3 6h18"/>
  <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
</svg>`);

/**
 * Robot icon (for autonomous agents)
 */
export const ROBOT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="11" width="18" height="10" rx="2"/>
  <circle cx="12" cy="5" r="2"/>
  <path d="M12 7v4"/>
  <line x1="8" y1="16" x2="8" y2="16"/>
  <line x1="16" y1="16" x2="16" y2="16"/>
</svg>`);

/**
 * Sports icon (Lucide heart-pulse)
 */
export const SPORTS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>
  <path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>
</svg>`);

/**
 * Language learning icon (Lucide languages/globe)
 */
export const LANGUAGE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="m5 8 6 6"/>
  <path d="m4 14 6-6 2-3"/>
  <path d="M2 5h12"/>
  <path d="M7 2h1"/>
  <path d="m22 22-5-10-5 10"/>
  <path d="M14 18h6"/>
</svg>`);

/**
 * Menu/hamburger icon
 */
export const MENU_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <line x1="3" y1="12" x2="21" y2="12"/>
  <line x1="3" y1="6" x2="21" y2="6"/>
  <line x1="3" y1="18" x2="21" y2="18"/>
</svg>`);

/**
 * More actions (horizontal ellipsis)
 */
export const MORE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="1"/>
  <circle cx="19" cy="12" r="1"/>
  <circle cx="5" cy="12" r="1"/>
</svg>`);

/**
 * Command center icon (dashboard/grid)
 */
export const COMMAND_CENTER_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="7" height="7"/>
  <rect x="14" y="3" width="7" height="7"/>
  <rect x="14" y="14" width="7" height="7"/>
  <rect x="3" y="14" width="7" height="7"/>
</svg>`);

/**
 * Pause icon (pausing a job)
 */
export const PAUSE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/>
</svg>`);

/**
 * Play icon (for manual trigger)
 */
export const PLAY_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="5 3 19 12 5 21 5 3"/>
</svg>`);

/**
 * Image icon (for image generation)
 */
export const IMAGE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
  <circle cx="8.5" cy="8.5" r="1.5"/>
  <path d="M21 15l-5-5L5 21"/>
</svg>`);

/**
 * File icon (for create_file / retrieve_file tool activity)
 */
export const FILE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
  <path d="M14 2v6h6"/>
</svg>`);

/**
 * Database icon (for K/V storage)
 */
export const DATABASE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <ellipse cx="12" cy="5" rx="9" ry="3"/>
  <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/>
  <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>
</svg>`);

/**
 * Activity icon (heart with pulse line - for Garmin Connect health tracking)
 */
export const ACTIVITY_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M20.42 4.58a5.4 5.4 0 0 0-7.65 0L12 5.34l-.77-.76a5.4 5.4 0 0 0-7.65 0 5.4 5.4 0 0 0 0 7.65L12 20.65l8.42-8.42a5.4 5.4 0 0 0 0-7.65z"/>
  <path d="M3.5 12h4l1.5-3 2 6 1.5-3h8"/>
</svg>`);

/** One person (who takes care of a shared event - Lucide-style) */
export const USER_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/>
  <circle cx="12" cy="7" r="4"/>
</svg>`);

/** Users icon (sharing a project - Lucide-style) */
export const USERS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/>
  <circle cx="9" cy="7" r="4"/>
  <path d="M22 21v-2a4 4 0 0 0-3-3.87"/>
  <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
</svg>`);

/** Folder icon (projects - Lucide-style) */
export const FOLDER_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>
</svg>`);

/** Folder with a minus (Remove from project - Lucide folder-minus) */
export const FOLDER_MINUS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M9 13h6"/>
  <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>
</svg>`);

/**
 * Archive icon (box with down arrow - Lucide-style)
 */
export const ARCHIVE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="2" y="3" width="20" height="5" rx="1"/>
  <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/>
  <path d="M10 12h4"/>
</svg>`);

/**
 * Compaction icon (arrows pointing inward - Lucide "shrink"-style)
 */
/** Conversation facts chip: a clipboard with a check (settled facts) */
export const FACTS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="8" y="2" width="8" height="4" rx="1"/>
  <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
  <polyline points="9 14 11 16 15 12"/>
</svg>`);

export const COMPACTION_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="4 14 10 14 10 20"/>
  <polyline points="20 10 14 10 14 4"/>
  <line x1="14" y1="10" x2="21" y2="3"/>
  <line x1="3" y1="21" x2="10" y2="14"/>
</svg>`);

/**
 * Unarchive icon (box with up arrow)
 */
export const UNARCHIVE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="2" y="3" width="20" height="5" rx="1"/>
  <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/>
  <polyline points="9 14 12 11 15 14"/>
  <line x1="12" y1="11" x2="12" y2="19"/>
</svg>`);

// ============================================
// Weather Icons (mapped from Yr.no symbol_code)
// ============================================

/**
 * Weather: clear sky / sun
 */
export const WEATHER_SUN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="5"/>
  <line x1="12" y1="1" x2="12" y2="3"/>
  <line x1="12" y1="21" x2="12" y2="23"/>
  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
  <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
  <line x1="1" y1="12" x2="3" y2="12"/>
  <line x1="21" y1="12" x2="23" y2="12"/>
  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
  <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
</svg>`);

/**
 * Weather: cloud
 */
export const WEATHER_CLOUD_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>
</svg>`);

/**
 * Weather: partly cloudy (sun + cloud)
 */
export const WEATHER_PARTLY_CLOUDY_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 2v2"/>
  <path d="M4.93 4.93l1.41 1.41"/>
  <path d="M20 12h2"/>
  <path d="M19.07 4.93l-1.41 1.41"/>
  <path d="M15.947 12.65a4 4 0 0 0-5.925-4.128"/>
  <path d="M13 22H7a5 5 0 1 1 4.9-6H13a3 3 0 0 1 0 6Z"/>
</svg>`);

/**
 * Weather: rain (cloud with drops)
 */
export const WEATHER_RAIN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/>
  <path d="M16 14v6"/>
  <path d="M8 14v6"/>
  <path d="M12 16v6"/>
</svg>`);

/**
 * Weather: snow (cloud with snowflakes)
 */
export const WEATHER_SNOW_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/>
  <path d="M8 15h.01"/>
  <path d="M8 19h.01"/>
  <path d="M12 17h.01"/>
  <path d="M12 21h.01"/>
  <path d="M16 15h.01"/>
  <path d="M16 19h.01"/>
</svg>`);

/**
 * Weather: fog
 */
export const WEATHER_FOG_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"/>
  <path d="M16 17H7"/>
  <path d="M17 21H9"/>
</svg>`);

/**
 * Get weather icon SVG based on Yr.no symbol_code.
 */
export function getWeatherIcon(symbolCode: string | null | undefined): IconHtml {
  if (!symbolCode) return WEATHER_CLOUD_ICON;
  const code = symbolCode.toLowerCase();
  if (code.includes('clearsky') || code.includes('fair')) return WEATHER_SUN_ICON;
  if (code.includes('partlycloudy')) return WEATHER_PARTLY_CLOUDY_ICON;
  if (code.includes('snow') || code.includes('sleet')) return WEATHER_SNOW_ICON;
  if (code.includes('rain') || code.includes('drizzle') || code.includes('shower')) return WEATHER_RAIN_ICON;
  if (code.includes('fog')) return WEATHER_FOG_ICON;
  return WEATHER_CLOUD_ICON;
}

// ============================================
// Health Icons (for Garmin dashboard strip)
// ============================================

/**
 * Heart icon (for resting heart rate)
 */
export const HEART_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>
</svg>`);

/**
 * Bell icon (notifications)
 */
export const BELL_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
  <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
</svg>`);

/**
 * Sliders icon (the message box's options)
 */
export const SLIDERS_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m4 2v4M8 16v4"/>
</svg>`);

/**
 * Model tiers: one, two and three layers of thought (Fast, Balanced,
 * Advanced). Fast is a whole shape, not an empty meter (Astra, Dec 20 2026)
 */
export const MODEL_FAST_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 6 22 12 12 18 2 12Z"/>
</svg>`);

export const MODEL_BALANCED_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 4 22 9.5 12 15 2 9.5Z"/>
  <path d="m2 14.5 10 5.5 10-5.5"/>
</svg>`);

export const MODEL_ADVANCED_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="m12 2 10 5-10 5L2 7Z"/>
  <path d="m2 12 10 5 10-5"/>
  <path d="m2 17 10 5 10-5"/>
</svg>`);

/**
 * Chevron left icon (lightbox previous-image navigation)
 */
export const CHEVRON_LEFT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polyline points="15 18 9 12 15 6"/>
</svg>`);

/**
 * Maximize icon (enter fullscreen)
 */
export const MAXIMIZE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
</svg>`);

/**
 * Minimize icon (exit fullscreen)
 */
export const MINIMIZE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>
</svg>`);

/**
 * Bolt icon (a quick action - a saved prompt sent with one tap)
 */
export const BOLT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>
</svg>`);

/**
 * Continue icon (fast-forward - resume a truncated response)
 */
export const CONTINUE_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <polygon points="5 4 15 12 5 20 5 4"/>
  <line x1="19" y1="5" x2="19" y2="19"/>
</svg>`);

/**
 * Pin icon (pin conversation to top of sidebar)
 */
export const PIN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 17v5"/>
  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z"/>
</svg>`);

/**
 * Unpin icon (pin with slash)
 */
export const UNPIN_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 17v5"/>
  <path d="M15 9.34V6h1a2 2 0 0 0 0-4H7.89"/>
  <path d="M2 2l20 20"/>
  <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h11"/>
</svg>`);

/**
 * Speech bubble (a chat to go back to)
 */
export const CHAT_ICON = icon(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3Z"/>
</svg>`);

/** A small chat, for the theme samples in Settings; settings.css colours it. */
export const THEME_PICTURE = icon(`<svg viewBox="0 0 176 96" preserveAspectRatio="xMidYMid slice">
  <rect class="picture-paper" width="176" height="96"/>
  <rect class="picture-user" x="87" y="11" width="74" height="16" rx="6"/>
  <path class="picture-user-line" d="M96 19h52"/>
  <rect class="picture-face" x="15" y="35" width="15" height="15" rx="4.5"/>
  <path class="picture-eyes" d="M20 41v3.5m5-3.5v3.5"/>
  <g class="picture-row"><rect x="37" y="36" width="104" height="3.5" rx="1.75"/><rect x="37" y="44" width="84" height="3.5" rx="1.75"/><rect x="37" y="52" width="56" height="3.5" rx="1.75"/></g>
  <rect class="picture-field" x="14.5" y="65.5" width="147" height="21" rx="10"/>
  <path class="picture-plus" d="M25 76h6m-3-3v6"/>
  <circle class="picture-send" cx="150" cy="76" r="6"/>
  <path class="picture-eyes" d="M150 79v-6m-2 2 2-2 2 2"/>
</svg>`);
