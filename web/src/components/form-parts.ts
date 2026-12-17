/**
 * Form controls shared by dialogs and pages. Styles: components/form.css.
 */
import { createElement } from '../utils/dom';

/** A switch with what it means beside it. */
export function switchRow(
  id: string,
  checked: boolean,
  label: string,
  hint?: string
): { element: HTMLElement; input: HTMLInputElement } {
  const input = createElement('input', {
    type: 'checkbox',
    role: 'switch',
    id,
    class: 'switch-input',
    ...(checked ? { checked: '' } : {}),
  });
  const element = createElement('label', { class: 'switch-row', for: id }, [
    createElement('span', { class: 'switch-text' }, [label, !!hint && createElement('span', { class: 'field-hint' }, [hint])]),
    input,
  ]);
  return { element, input };
}

/** One of a list of values. */
export function selectInput(
  attributes: Record<string, string>,
  options: readonly (readonly [value: string, label: string])[],
  value: string
): HTMLSelectElement {
  return createElement(
    'select',
    { class: 'field-input', ...attributes },
    options.map(([option, label]) =>
      createElement('option', { value: option, ...(option === value ? { selected: '' } : {}) }, [label])
    )
  );
}

/** What is being set at the left, its control at the right. */
export function choiceRow(label: string, hint: string, control: HTMLElement): HTMLElement {
  return createElement('label', { class: 'choice-row', for: control.id }, [
    createElement('span', { class: 'switch-text' }, [label, !!hint && createElement('span', { class: 'field-hint' }, [hint])]),
    control,
  ]);
}
