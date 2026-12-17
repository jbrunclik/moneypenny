import type { Source } from '../types/api';
import { createElement } from '../utils/dom';
import { safeHttpUrl } from '../utils/linkify';
import { openDialog } from './Dialog';

/**
 * One source row: a link only for an http(s) URL - a javascript: or data:
 * URL in the href would run when clicked - else the same row as plain text.
 */
function sourceItem(source: Source, index: number): HTMLElement {
  const href = safeHttpUrl(source.url);
  const inner = [
    createElement('span', { class: 'detail-number' }, [String(index + 1)]),
    createElement('span', { class: 'detail-text' }, [
      createElement('span', { class: 'source-title' }, [source.title]),
      !!href && createElement('span', { class: 'field-hint source-url' }, [new URL(href).hostname.replace(/^www\./, '')]),
    ]),
  ];
  return href
    ? createElement('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'source-item' }, inner)
    : createElement('div', { class: 'source-item' }, inner);
}

/** The pages an answer was written from. */
export function openSourcesPopup(sources: Source[]): void {
  if (sources.length === 0) return;
  openDialog({
    id: 'sources-popup',
    title: 'Sources',
    body: [createElement('div', { class: 'sources-list' }, sources.map(sourceItem))],
  });
}
