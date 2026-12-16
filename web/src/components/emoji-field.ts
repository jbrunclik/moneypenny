/**
 * An icon field: a button-sized input that takes any emoji, with a grid of
 * suggestions under it while it is in use.
 */
import { createElement } from '../utils/dom';

/** First user-perceived character (grapheme cluster) of a string, or ''. */
function firstGrapheme(value: string): string {
  for (const part of new Intl.Segmenter().segment(value)) return part.segment;
  return '';
}

export interface EmojiField {
  element: HTMLElement;
  value: () => string;
}

export function createEmojiField(initial: string, suggestions: string[]): EmojiField {
  let chosen = initial;
  const input = createElement('input', {
    type: 'text',
    class: 'emoji-field-input',
    value: initial,
    maxlength: '16',
    autocomplete: 'off',
    'aria-label': 'Icon: type any emoji or pick one',
    title: 'Type any emoji',
  });
  const grid = createElement(
    'div',
    { class: 'emoji-field-grid' },
    suggestions.map((emoji) => createElement('button', { type: 'button', class: 'emoji-field-option', 'data-emoji': emoji }, [emoji]))
  );
  const element = createElement('div', { class: 'emoji-field' }, [input, grid]);

  // The grid stays while focus moves within the field (a click on an option)
  const show = (): void => element.classList.add('open');
  const hide = (): void => element.classList.remove('open');
  /** Keeps the first emoji, skin tone and joined sequences included. */
  const read = (): void => {
    chosen = firstGrapheme(input.value.trim()) || chosen;
  };

  input.addEventListener('focus', show);
  input.addEventListener('click', show);
  input.addEventListener('input', read);
  element.addEventListener('focusout', (e) => {
    if (e.relatedTarget instanceof Node && element.contains(e.relatedTarget)) return;
    read();
    input.value = chosen;
    hide();
  });
  // Safari gives a clicked button no focus: choose before the field loses it
  grid.addEventListener('pointerdown', (e) => e.preventDefault());
  grid.addEventListener('click', (e) => {
    const emoji = (e.target as HTMLElement).closest<HTMLElement>('.emoji-field-option')?.dataset.emoji;
    if (!emoji) return;
    chosen = emoji;
    input.value = emoji;
    hide();
  });
  return { element, value: () => (read(), chosen) };
}
