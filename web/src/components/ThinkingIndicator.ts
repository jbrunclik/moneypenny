/**
 * The thinking line at the top of a reply (streaming only).
 *
 * While the reply is worked on it is one line, the current step: a tool with
 * its query or address, or the thinking's latest heading. When the answer
 * starts it becomes a summary of what happened ("Thought · Searched ×3").
 * The whole line is one button, the same element for the reply's life, and
 * opens the steps and the thinking under it (thinking-details.ts). Open or
 * closed is the reader's: nothing else changes it.
 */
import { CHEVRON_RIGHT_ICON, createIconElement } from '../utils/icons';
import { createElement } from '../utils/dom';
import { beginProgrammaticScroll, endProgrammaticScroll } from '../utils/programmatic-scroll';
import { scrollOwner } from '../utils/scroll-owner';
import { writeScrollTop } from '../utils/scroll-writes';
import { toolRowForDetail } from '../utils/tool-trace';
import type { ThinkingState, ThinkingTraceItem } from '../types/api';
import { createThinkingDetails, stepIcon, stepLabel, type ThinkingDetails } from './thinking-details';

/** Steps named in a finalized summary before the rest fold into "+N more" */
const SUMMARY_MAX_PARTS = 3;

/**
 * One-line summary of a finished turn's trace ("Thought · Searched ×3 ·
 * Fetched") - says what happened instead of a generic "Show details".
 * Steps with the same label merge in first-seen order, counted when repeated.
 */
function summarizeTrace(items: ThinkingTraceItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = item.type === 'thinking' ? 'Thought' : stepLabel({ ...item, completed: true });
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const parts = [...counts].map(([label, n]) => (n > 1 && label !== 'Thought' ? `${label} ×${n}` : label));
  if (parts.length === 0) return 'Details';
  if (parts.length > SUMMARY_MAX_PARTS) {
    const rest = parts.length - SUMMARY_MAX_PARTS;
    return [...parts.slice(0, SUMMARY_MAX_PARTS), `+${rest} more`].join(' · ');
  }
  return parts.join(' · ');
}

/** What a line holds besides its markup. */
interface View {
  toggle: HTMLButtonElement;
  line: HTMLElement;
  details: ThinkingDetails;
  items: ThinkingTraceItem[];
  live: boolean;
  /** What the line shows: an update that changes nothing is skipped */
  lineKey: string;
}

const views = new WeakMap<HTMLElement, View>();

/** The current step: a light for one under way, else its icon, its name and detail. */
function showStep(view: View, item: ThinkingTraceItem, isActive: boolean): void {
  const detail = item.type === 'thinking' ? latestThoughtHeading(item.detail) : (item.detail ?? '');
  const label = stepLabel(item);
  const key = JSON.stringify([label, detail, item.completed, isActive, item.metadata?.icon]);
  if (key === view.lineKey) return;
  view.lineKey = key;
  view.line.className = `thinking-line${isActive ? ' active' : ''}`;
  view.line.replaceChildren(
    isActive ? createElement('span', { class: 'thinking-icon thinking-light' }) : createIconElement('thinking-icon', stepIcon(item)),
    createElement('span', { class: 'thinking-label' }, [label]),
    createElement('span', { class: 'thinking-heading' }, [detail])
  );
}

function showSummary(view: View, text: string): void {
  view.lineKey = text;
  view.line.className = 'thinking-line';
  view.line.replaceChildren(createElement('span', { class: 'thinking-toggle-summary' }, [text]));
}

/**
 * Change the height of the line's part with `change` and keep `edge` of
 * `element` where it was on screen: a tap moves nothing the reader looks at.
 */
function keepingInPlace(element: HTMLElement, edge: 'top' | 'bottom', change: () => void): void {
  const list = element.closest<HTMLElement>('#messages');
  const before = element.getBoundingClientRect()[edge];
  change();
  const moved = element.getBoundingClientRect()[edge] - before;
  if (!list || Math.abs(moved) < 1) return;
  const owner = scrollOwner(list);
  if (owner) {
    owner.shiftBy(moved);
    return;
  }
  endProgrammaticScroll(beginProgrammaticScroll());
  writeScrollTop(list, list.scrollTop + moved, 'thinking-toggle');
}

function setOpen(container: HTMLElement, view: View, open: boolean): void {
  container.classList.toggle('expanded', open);
  view.toggle.setAttribute('aria-expanded', String(open));
  view.details.element.hidden = !open;
  // Built when looked at: the thinking's markdown on every event was work for nobody
  if (open) view.details.update(view.items, view.live);
}

/** The thinking line for a streaming message, at its first "Thinking". */
export function createThinkingIndicator(): HTMLElement {
  const container = createElement('div', { class: 'thinking-indicator', 'aria-live': 'polite', 'aria-label': 'AI is processing' });
  const line = createElement('span', { class: 'thinking-line' });
  const toggle = createElement('button', { type: 'button', class: 'thinking-toggle', 'aria-expanded': 'false' }, [
    createIconElement('thinking-toggle-icon', CHEVRON_RIGHT_ICON),
    line,
  ]);
  const details = createThinkingDetails(() => {
    // Pressed at the panel's end: the answer under it stays where it is
    keepingInPlace(container, 'bottom', () => setOpen(container, view, false));
    toggle.focus({ preventScroll: true });
  });
  const view: View = { toggle, line, details, items: [], live: true, lineKey: '' };
  views.set(container, view);
  toggle.addEventListener('click', () => {
    keepingInPlace(toggle, 'top', () => setOpen(container, view, toggle.getAttribute('aria-expanded') !== 'true'));
  });
  container.append(toggle, details.element);
  showStep(view, { type: 'thinking', label: 'thinking', completed: false }, true);
  return container;
}

const HEADING_MAX_CHARS = 80;

/**
 * The latest heading of a thought summary ("**Checking the docs**" lines,
 * or `#` headings) for the one-line live view; without one, the last line
 * as plain text, shortened.
 */
export function latestThoughtHeading(text: string | undefined): string {
  const lines = (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? '';
    const heading = /^(?:\*\*|__)(.+?)(?:\*\*|__):?$/.exec(line) ?? /^#{1,6}\s+(.+)$/.exec(line);
    const title = heading?.[1];
    if (title !== undefined) return title.trim();
  }
  const last = (lines.at(-1) ?? '').replace(/[*_`#>]/g, '').trim();
  return last.length > HEADING_MAX_CHARS ? `${last.slice(0, HEADING_MAX_CHARS).trimEnd()}…` : last;
}

/**
 * The step the one-line view shows: the running one, else the last tool
 * (just finished), else the last item.
 */
function currentTraceIndex(state: ThinkingState): number {
  const active = state.trace.findIndex((item) =>
    item.type === 'thinking' ? state.isThinking && !state.activeTool : state.activeTool === item.label && !item.completed
  );
  if (active !== -1) return active;
  const lastTool = state.trace.map((item) => item.type).lastIndexOf('tool');
  return lastTool !== -1 ? lastTool : state.trace.length - 1;
}

/** Show the current step (and, when open, every step so far). */
export function updateThinkingIndicator(container: HTMLElement, state: ThinkingState): void {
  const view = views.get(container);
  if (!view) return;
  // A later round after the answer started (a summary, or hidden): live again
  container.hidden = false;
  container.classList.remove('finalized');
  view.live = true;
  view.items = state.trace;

  const item = state.trace[currentTraceIndex(state)] ?? { type: 'thinking', label: 'thinking', completed: false };
  const isActive =
    item.type === 'thinking' ? state.isThinking && !state.activeTool : state.activeTool === item.label && !item.completed;
  showStep(view, item, isActive);
  if (!view.details.element.hidden) view.details.update(view.items, true);
}

/**
 * The answer started: the line becomes the finished summary. A later round's
 * thinking or tool makes it live again (updateThinkingIndicator). An empty
 * trace is hidden, not removed - the line must stay for those later rounds.
 */
export function collapseThinkingIndicator(container: HTMLElement, state: ThinkingState): void {
  if (isEmpty(state)) {
    container.hidden = true;
    return;
  }
  finalizeThinkingIndicator(container, state);
}

function isEmpty(state: ThinkingState): boolean {
  return !state.thinkingText && state.completedTools.length === 0 && state.trace.length === 0;
}

/** The finished turn's steps, thinking first (as the summary names them). */
function finishedItems(state: ThinkingState): ThinkingTraceItem[] {
  if (state.trace.length > 0) {
    const ordered = [...state.trace.filter((item) => item.type === 'thinking'), ...state.trace.filter((item) => item.type === 'tool')];
    return ordered.map((item) => ({ ...item, completed: true }));
  }
  // No trace kept: built from the thinking text and the tools' names
  return [
    ...(state.thinkingText ? [{ type: 'thinking' as const, label: 'thinking', detail: state.thinkingText, completed: true }] : []),
    ...state.completedTools.map((tool) => ({ type: 'tool' as const, label: tool, completed: true })),
  ];
}

/** The line as the finished turn's summary; removed when nothing happened. */
export function finalizeThinkingIndicator(container: HTMLElement, state: ThinkingState): void {
  if (isEmpty(state)) {
    container.remove();
    return;
  }
  const view = views.get(container);
  // Already a summary since the answer started, and no round since
  if (!view || container.classList.contains('finalized')) return;
  container.classList.add('finalized');
  view.live = false;
  view.items = finishedItems(state);
  showSummary(view, summarizeTrace(view.items));
  if (!view.details.element.hidden) view.details.update(view.items, false);
}

/**
 * Initialize thinking indicator state
 */
export function createThinkingState(): ThinkingState {
  return {
    isThinking: true,
    thinkingText: '',
    activeTool: null,
    activeToolDetail: undefined,
    completedTools: [],
    // Start with empty trace - thinking will be added at the END when it arrives
    // This ensures thinking stays at bottom during streaming for proper auto-scroll
    trace: [],
  };
}

/**
 * Add a thinking event to the trace
 * Thinking is a singleton - there's always exactly one thinking item at the END of the trace.
 * Keeping thinking at the end ensures auto-scroll follows the active content during streaming.
 */
export function addThinkingToTrace(state: ThinkingState, text: string): void {
  // Find the ONE thinking item (should be at the END of the trace)
  const thinkingItem = state.trace.find(item => item.type === 'thinking');

  if (thinkingItem) {
    // Update the detail with the new thinking text (accumulates)
    thinkingItem.detail = text;
    // Mark as not completed since we're actively thinking
    thinkingItem.completed = false;
  } else {
    // Add thinking at the END of trace for proper auto-scroll during streaming
    state.trace.push({
      type: 'thinking',
      label: 'thinking',
      detail: text,
      completed: false,
    });
  }

  state.thinkingText = text;
  state.isThinking = true;
}

/**
 * Add a tool start event to the trace
 * Tools are inserted BEFORE thinking to keep thinking at the end for auto-scroll
 */
export function addToolStartToTrace(
  state: ThinkingState,
  tool: string,
  detail?: string,
  metadata?: import('../types/api').ToolMetadata
): void {
  // Mark thinking as completed (tool is now active)
  const thinkingIndex = state.trace.findIndex(item => item.type === 'thinking');
  const thinkingItem = state.trace[thinkingIndex];
  if (thinkingItem) {
    thinkingItem.completed = true;
  }

  // Create the new tool item with metadata for display
  const toolItem: ThinkingTraceItem = {
    type: 'tool',
    label: tool,
    detail,
    completed: false,
    ...(metadata && { metadata }),
  };

  // Insert tool BEFORE thinking to keep thinking at the end for auto-scroll
  if (thinkingIndex !== -1) {
    state.trace.splice(thinkingIndex, 0, toolItem);
  } else {
    // No thinking item yet, just push
    state.trace.push(toolItem);
  }

  state.activeTool = tool;
  state.activeToolDetail = detail;
  state.isThinking = false;
}

/**
 * Update the detail for an active (non-completed) tool in the trace.
 * Used when tool_call_chunks accumulate enough args to extract the detail.
 */
export function updateToolDetailInTrace(state: ThinkingState, tool: string, detail: string): void {
  const item = toolRowForDetail(state.trace, tool);
  if (item) item.detail = detail;

  // Update active tool detail if this is the currently active tool
  if (state.activeTool === tool) {
    state.activeToolDetail = detail;
  }
}

/**
 * Mark a tool as completed in the trace
 */
export function markToolCompletedInTrace(state: ThinkingState, tool: string): void {
  // Find the tool in trace and mark it completed
  for (const item of state.trace) {
    if (item.type === 'tool' && item.label === tool && !item.completed) {
      item.completed = true;
      break;
    }
  }

  if (!state.completedTools.includes(tool)) {
    state.completedTools.push(tool);
  }

  if (state.activeTool === tool) {
    state.activeTool = null;
    state.activeToolDetail = undefined;
  }
}
