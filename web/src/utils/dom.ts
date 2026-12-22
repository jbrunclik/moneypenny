// DOM utility functions

import { SCROLL_BOTTOM_THRESHOLD_PX } from '../config';
import { scrollOwner, type RevealBlock } from './scroll-owner';

// A touchmove this recent means a finger is on the list (no momentum stop)
const MOMENTUM_STOP_TOUCH_GUARD_MS = 100;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Escape HTML special characters to prevent XSS - safe in element text AND in
 * quoted attribute values. (The textContent/innerHTML trick this replaced left
 * quotes alone, so a value inside data-x="..." could close the attribute and
 * add others.)
 */
export function escapeHtml(text: string): string {
  return String(text).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

declare const SANITIZED_BRAND: unique symbol;

/**
 * HTML that a sanitizer produced: DOMPurify (`renderMarkdown`, mermaid's
 * SVG) or highlight.js, which escapes the code it wraps. Only those
 * producers cast to it (F3), so a value of this type is never raw data.
 */
export type SanitizedHtml = string & { readonly [SANITIZED_BRAND]: true };

/** The one way HTML reaches the DOM: ESLint's no-unsanitized trusts this call alone (F3). */
function sanitizedHtml(html: SanitizedHtml): string {
  return html;
}

/**
 * Replace an element's content with sanitized HTML - the only way computed
 * HTML is written (F3). Everything else builds elements (createElement).
 */
export function setSanitizedHtml(el: Element, html: SanitizedHtml): void {
  el.innerHTML = sanitizedHtml(html);
}

/**
 * Get element by ID with type assertion
 */
export function getElementById<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

/**
 * Query selector with type assertion
 */
export function querySelector<T extends Element>(
  selector: string,
  parent: ParentNode = document
): T | null {
  return parent.querySelector<T>(selector);
}

/**
 * Query selector all with type assertion
 */
export function querySelectorAll<T extends Element>(
  selector: string,
  parent: ParentNode = document
): NodeListOf<T> {
  return parent.querySelectorAll<T>(selector);
}

/**
 * Create element with optional attributes and children. Strings become text
 * nodes (never parsed as HTML); `null`/`false`/`undefined` children are
 * skipped, so a conditional part reads `cond && createElement(...)`.
 */
export function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes?: Record<string, string>,
  children?: (Node | string | null | false | undefined)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);

  if (attributes) {
    for (const [key, value] of Object.entries(attributes)) {
      element.setAttribute(key, value);
    }
  }

  if (children) {
    for (const child of children) {
      if (child === null || child === false || child === undefined) continue;
      if (typeof child === 'string') {
        element.appendChild(document.createTextNode(child));
      } else {
        element.appendChild(child);
      }
    }
  }

  return element;
}

/** createElement for SVG markup (an <svg> and its shapes need the SVG namespace). */
export function createSvgElement<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  children: (Node | string)[] = []
): SVGElementTagNameMap[K] {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children);
  return element;
}

/**
 * Add event listener with automatic cleanup
 */
export function addEventListenerWithCleanup<K extends keyof HTMLElementEventMap>(
  element: HTMLElement,
  type: K,
  listener: (ev: HTMLElementEventMap[K]) => void,
  options?: boolean | AddEventListenerOptions
): () => void {
  element.addEventListener(type, listener, options);
  return () => element.removeEventListener(type, listener, options);
}

/**
 * Auto-resize textarea to fit content. A hidden textarea (its input area
 * hidden by What's new or the programs/agents lists) measures 0: it gets no
 * inline height, falling back to its rows, instead of a 0px sliver that
 * stays when it is shown again (Nov 2026).
 */
export function autoResizeTextarea(textarea: HTMLTextAreaElement): void {
  textarea.style.height = 'auto';
  const height = textarea.scrollHeight;
  textarea.style.height = height > 0 ? `${height}px` : '';
}

// When the user last touched-moved / wheeled / key-scrolled the list (see
// ScrollToBottom's takeover listeners) - delayed re-pins of ours check it
// UI-local (F2): the last user scroll input
let lastUserScrollIntentAt = -Infinity;

/** The user just started scrolling the list themselves. */
export function noteUserScrollIntent(): void {
  lastUserScrollIntentAt = performance.now();
}

/**
 * The user asked for a position themselves (the scroll button): their
 * earlier scroll input no longer counts as them scrolling. Inside the
 * momentum window, the coast left over from a flick before the tap was taken
 * for the user scrolling up during the button's own jump, and cancelled it.
 */
export function forgetUserScrollIntent(): void {
  lastUserScrollIntentAt = -Infinity;
}

/** Whether the user scrolled the list themselves since `since` (performance.now). */
export function userScrolledSince(since: number): boolean {
  return lastUserScrollIntentAt > since;
}

// On-device scroll diagnostics (the kbdebug overlay registers itself; dom.ts
// can't import it - keyboard-viewport imports this module)
let scrollDebugSink: ((event: string, data: Record<string, unknown>) => void) | null = null;

/** Route scroll diagnostics to the on-device debug overlay. */
export function setScrollDebugSink(sink: ((event: string, data: Record<string, unknown>) => void) | null): void {
  scrollDebugSink = sink;
}

type ScrollDebugListener = (event: string, data: Record<string, unknown>) => void;

// Observers of the same events beside the overlay (core/layout-checks.ts
// watches for scrolls to the bottom finishing)
const scrollDebugListeners = new Set<ScrollDebugListener>();

/** Also hand scroll diagnostics to `listener`; returns its remover. */
export function addScrollDebugListener(listener: ScrollDebugListener): () => void {
  scrollDebugListeners.add(listener);
  return () => scrollDebugListeners.delete(listener);
}

/** Report a scroll event to the debug overlay, if it is on, and the listeners. */
export function scrollDebug(event: string, data: Record<string, unknown> = {}): void {
  scrollDebugSink?.(event, data);
  for (const listener of scrollDebugListeners) listener(event, data);
}

/**
 * Stop iOS momentum scrolling on `element`. A coasting list ignores
 * scrollTop writes until it comes to rest; toggling overflow ends the coast.
 * Touch devices only (a classic scrollbar would reflow the list).
 */
export function stopMomentumScroll(element: HTMLElement): void {
  if (!window.matchMedia?.('(pointer: coarse)').matches) return;
  // A finger moving on the list right now: the toggle would end their drag
  if (userScrolledSince(performance.now() - MOMENTUM_STOP_TOUCH_GUARD_MS)) return;
  element.style.overflowY = 'hidden';
  void element.offsetHeight;
  element.style.overflowY = '';
}

// How long after the user's last input an outside move still counts as
// theirs: iOS momentum coasts for a second or more after the finger lifts
const USER_SCROLL_MOMENTUM_MS = 1500;

/**
 * Whether the user scrolled the list themselves just now - within the
 * momentum window, so an iOS coast after their flick still counts. A move
 * with no input in it (a keyboard-close clamp, a reservation released) isn't
 * theirs.
 */
export function userScrolledRecently(): boolean {
  return userScrolledSince(performance.now() - USER_SCROLL_MOMENTUM_MS);
}

/** Whether one of our own animated moves of the message list is running. */
export function isSmoothScrolling(): boolean {
  return scrollOwner()?.isGliding() ?? false;
}

/** The user asked for less motion: smooth scrolls jump instead. */
export function prefersReducedMotion(): boolean {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** Bring an element of the message list into view (a search result, a source, a quiz). */
export function revealInList(target: HTMLElement, block: RevealBlock, smooth = true): void {
  const list = target.closest('#messages');
  const owner = list ? scrollOwner(list) : null;
  if (owner) owner.goTo(target, block, smooth);
  else target.scrollIntoView?.({ behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto', block });
}

/** How far a scroll container sits above its bottom, in px (0 at the bottom). */
export function distanceFromBottom(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
}

/**
 * Check if element is scrolled to bottom (within threshold)
 */
export function isScrolledToBottom(
  element: HTMLElement,
  threshold: number = SCROLL_BOTTOM_THRESHOLD_PX
): boolean {
  return distanceFromBottom(element) < threshold;
}

/**
 * Toggle class on element
 */
export function toggleClass(
  element: HTMLElement,
  className: string,
  force?: boolean
): boolean {
  return element.classList.toggle(className, force);
}

/**
 * Show element (remove hidden class)
 */
export function showElement(element: HTMLElement): void {
  element.classList.remove('hidden');
}

/**
 * Hide element (add hidden class)
 */
export function hideElement(element: HTMLElement): void {
  element.classList.add('hidden');
}

/**
 * Clear all children from an element
 *
 * Preferred over `element.innerHTML = ''` because:
 * - More explicit about intent (clearing content, not setting HTML)
 * - Avoids HTML parsing overhead
 * - Follows the principle of using textContent/DOM methods over innerHTML
 */
export function clearElement(element: HTMLElement): void {
  element.textContent = '';
}