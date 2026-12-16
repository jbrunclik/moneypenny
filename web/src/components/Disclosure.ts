/**
 * A folded section: a quiet row with a chevron, its content under it.
 */
import { createElement } from '../utils/dom';

type Child = Node | string | null | false | undefined;

export interface DisclosureOptions {
  /** Shown at the right end of the row: a source, a range, a short summary */
  detail?: string;
  open?: boolean;
  className?: string;
}

export function createDisclosure(label: Child[], body: Child[], options: DisclosureOptions = {}): HTMLDetailsElement {
  const details = createElement('details', { class: `disclosure${options.className ? ` ${options.className}` : ''}` }, [
    createElement('summary', { class: 'disclosure-summary' }, [
      createElement('span', { class: 'disclosure-label' }, label),
      !!options.detail && createElement('span', { class: 'disclosure-detail' }, [options.detail]),
    ]),
    createElement('div', { class: 'disclosure-body' }, body),
  ]);
  details.open = options.open ?? false;
  return details;
}
