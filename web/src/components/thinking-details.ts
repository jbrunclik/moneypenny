/**
 * The opened thinking line: the tools' steps, then the thinking at full
 * width. Long parts start folded, each with its own "Show ..."; the buttons
 * stay in place while the steps and the text under them update, so a tap is
 * never lost to an update (WebKit fires no click on a replaced node).
 */
import { createElement, setSanitizedHtml } from '../utils/dom';
import {
  SEARCH_ICON,
  LINK_ICON,
  GLOBE_ICON,
  SPARKLES_ICON,
  CODE_ICON,
  CHECKLIST_ICON,
  CALENDAR_ICON,
  BRAIN_ICON,
  DATABASE_ICON,
  HISTORY_ICON,
  ACTIVITY_ICON,
  MAP_PIN_ICON,
  FILE_ICON,
  FOLDER_ICON,
  ROBOT_ICON,
  LOCK_ICON,
  SOURCES_ICON,
  EDIT_ICON,
  REFRESH_ICON,
  IMAGE_ICON,
  PHONE_ICON,
  WEATHER_PARTLY_CLOUDY_ICON,
  createIconElement,
  type IconHtml,
} from '../utils/icons';
import { renderMarkdown } from '../utils/markdown';
import type { ThinkingTraceItem } from '../types/api';

/** Map icon keys to SVG strings - used by metadata from backend */
const ICON_MAP: Record<string, IconHtml> = {
  search: SEARCH_ICON,
  link: LINK_ICON,
  globe: GLOBE_ICON,
  sparkles: SPARKLES_ICON,
  code: CODE_ICON,
  checklist: CHECKLIST_ICON,
  calendar: CALENDAR_ICON,
  brain: BRAIN_ICON,
  database: DATABASE_ICON,
  history: HISTORY_ICON,
  activity: ACTIVITY_ICON,
  'map-pin': MAP_PIN_ICON,
  file: FILE_ICON,
  folder: FOLDER_ICON,
  robot: ROBOT_ICON,
  lock: LOCK_ICON,
  sources: SOURCES_ICON,
  edit: EDIT_ICON,
  refresh: REFRESH_ICON,
  image: IMAGE_ICON,
  message: PHONE_ICON,
  weather: WEATHER_PARTLY_CLOUDY_ICON,
};

/**
 * Get icon for a trace item (prefers metadata, falls back to brain icon)
 */
export function stepIcon(item: ThinkingTraceItem): IconHtml {
  if (item.type === 'thinking') return BRAIN_ICON;
  if (item.metadata?.icon) return ICON_MAP[item.metadata.icon] || BRAIN_ICON;
  return BRAIN_ICON;
}

/**
 * Get display label for a trace item (prefers metadata, falls back to tool name)
 */
export function stepLabel(item: ThinkingTraceItem): string {
  if (item.type === 'thinking') return 'Thinking';

  if (item.completed) {
    // Use past tense label from metadata if available
    return item.metadata?.label_past || `Used ${item.label}`;
  } else {
    // Use present tense label from metadata if available
    return item.metadata?.label || `Running ${item.label}`;
  }
}

/** Steps shown before the rest fold into "Show N more steps" */
const STEPS_SHOWN = 4;
const URL_PATTERN = /https?:\/\/[^\s<>"]+[^\s<>".,;:)…]/g;

/** "example.com/guide" for a link: no scheme, "www." or query. */
function shortUrl(url: URL): string {
  return url.host.replace(/^www\./, '') + url.pathname.replace(/\/$/, '');
}

function link(text: string): HTMLElement | string {
  if (!URL.canParse(text)) return text;
  return createElement('a', { href: text, target: '_blank', rel: 'noopener noreferrer', title: text }, [shortUrl(new URL(text))]);
}

/** A step's query, prompt or address, its web addresses as links. */
function detailParts(text: string): (HTMLElement | string)[] {
  const parts: (HTMLElement | string)[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    parts.push(text.slice(last, match.index), link(match[0]));
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}

function foldButton(className: string): HTMLButtonElement {
  return createElement('button', { type: 'button', class: `btn btn-link btn-sm thinking-fold ${className}`, 'aria-expanded': 'false' });
}

function overflows(el: HTMLElement): boolean {
  return el.scrollHeight > el.clientHeight + 1;
}

/** The detail, two lines of it; More shows the rest when there is any. */
function stepDetail(item: ThinkingTraceItem, openDetails: Set<string>): { element: HTMLElement | null; measure: () => void } {
  const detail = item.detail;
  if (!detail) return { element: null, measure: () => undefined };
  const text = createElement('span', { class: 'thinking-step-text' }, detailParts(detail));
  const more = foldButton('thinking-step-more');
  const show = (): void => {
    const open = openDetails.has(detail);
    text.classList.toggle('is-clamped', !open);
    more.textContent = open ? 'Less' : 'More';
    more.setAttribute('aria-expanded', String(open));
  };
  more.hidden = true;
  more.addEventListener('click', () => {
    if (!openDetails.delete(detail)) openDetails.add(detail);
    show();
  });
  show();
  return {
    element: createElement('span', { class: 'thinking-step-detail' }, [text, more]),
    measure: () => {
      more.hidden = !openDetails.has(detail) && !overflows(text);
    },
  };
}

export interface ThinkingDetails {
  element: HTMLElement;
  /** Show the steps and the thinking; `live`: finished steps are ticked. */
  update: (items: ThinkingTraceItem[], live: boolean) => void;
}

/** The panel, empty and hidden; `onClose` is its Close details. */
export function createThinkingDetails(onClose: () => void): ThinkingDetails {
  let shownKey = '';
  let current: ThinkingTraceItem[] = [];
  let isLive = false;
  let allSteps = false;
  let fullText = false;
  const openDetails = new Set<string>();

  const steps = createElement('ul', { class: 'thinking-steps' });
  const moreSteps = foldButton('thinking-more-steps');
  const text = createElement('div', { class: 'thinking-markdown' });
  const moreText = foldButton('thinking-more-text');
  const thought = createElement('div', { class: 'thinking-thought' }, [
    createElement('p', { class: 'thinking-thought-label' }, ['Thinking']),
    text,
  ]);
  const close = createElement('button', { type: 'button', class: 'btn btn-link btn-sm thinking-fold thinking-close' }, ['Close details']);
  close.addEventListener('click', onClose);
  // Not announced while it streams; the line above says what is going on
  const element = createElement('div', { class: 'thinking-details', 'aria-live': 'off' }, [
    steps,
    moreSteps,
    thought,
    createElement('div', { class: 'thinking-actions' }, [moreText, close]),
  ]);
  element.hidden = true;

  const renderSteps = (): void => {
    const tools = current.filter((item) => item.type === 'tool');
    const shown = allSteps ? tools : tools.slice(0, STEPS_SHOWN);
    const measures: (() => void)[] = [];
    steps.replaceChildren(
      ...shown.map((item) => {
        const detail = stepDetail(item, openDetails);
        measures.push(detail.measure);
        return createElement('li', { class: 'thinking-step' }, [
          createIconElement('thinking-icon', stepIcon(item)),
          createElement('span', { class: 'thinking-step-body' }, [
            createElement('span', { class: 'thinking-label' }, [stepLabel(item)]),
            detail.element,
          ]),
          isLive && item.completed && createElement('span', { class: 'thinking-checkmark', 'aria-label': 'Done' }, ['✓']),
        ]);
      })
    );
    steps.hidden = tools.length === 0;
    moreSteps.hidden = tools.length <= STEPS_SHOWN;
    moreSteps.setAttribute('aria-expanded', String(allSteps));
    const rest = tools.length - STEPS_SHOWN;
    moreSteps.textContent = allSteps ? 'Show fewer steps' : `Show ${rest} more ${rest === 1 ? 'step' : 'steps'}`;
    measures.forEach((measure) => measure());
  };

  const showText = (): void => {
    text.classList.toggle('is-clamped', !fullText);
    moreText.hidden = !fullText && !overflows(text);
    text.classList.toggle('is-cut', !fullText && !moreText.hidden);
    moreText.textContent = fullText ? 'Show less thinking' : 'Show full thinking';
    moreText.setAttribute('aria-expanded', String(fullText));
  };
  moreSteps.addEventListener('click', () => {
    allSteps = !allSteps;
    renderSteps();
  });
  moreText.addEventListener('click', () => {
    fullText = !fullText;
    showText();
  });

  return {
    element,
    update: (items, live) => {
      const key = JSON.stringify([live, items]);
      if (key === shownKey) return;
      shownKey = key;
      current = items;
      isLive = live;
      renderSteps();
      const thinking = items.find((item) => item.type === 'thinking')?.detail;
      thought.hidden = !thinking;
      setSanitizedHtml(text, renderMarkdown(thinking ?? ''));
      showText();
    },
  };
}
