/**
 * New program: a language is picked from those not learned yet, a sport gets
 * a name and an icon; a missing one is asked for instead of created.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { showNewProgramDialog } from '@/components/NewProgramDialog';

const q = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const submit = () => q<HTMLFormElement>('form').requestSubmit();

beforeEach(() => {
  document.querySelector<HTMLElement>('.dialog-close')?.click();
  document.body.innerHTML = '';
});

describe('New program', () => {
  it('language: lists the free ones and creates the picked one', () => {
    const onCreate = vi.fn();
    showNewProgramDialog('language', ['Czech'], onCreate);
    const select = q<HTMLSelectElement>('select');
    expect([...select.options].some((o) => o.value === 'Czech')).toBe(false);

    submit();
    expect(onCreate).not.toHaveBeenCalled();
    expect(q('.field-error').textContent).toBe('Choose a language.');

    select.value = 'German';
    submit();
    expect(onCreate).toHaveBeenCalledWith({ name: 'German', emoji: '🇩🇪' });
    expect(document.querySelector('.info-popup')).toBeNull();
  });

  it('sports: creates with the typed name and the picked icon', () => {
    const onCreate = vi.fn();
    showNewProgramDialog('sports', [], onCreate);
    submit();
    expect(q('.field-error').textContent).toBe('Enter a program name.');

    const option = document.querySelectorAll<HTMLButtonElement>('.emoji-field-option')[2]!;
    option.click();
    q<HTMLInputElement>('input[name=name]').value = '  Climbing ';
    submit();
    expect(onCreate).toHaveBeenCalledWith({ name: 'Climbing', emoji: option.dataset.emoji });
  });

  it('Cancel creates nothing', () => {
    const onCreate = vi.fn();
    showNewProgramDialog('sports', [], onCreate);
    q('.dialog-footer .btn-secondary').click();
    expect(document.querySelector('.info-popup')).toBeNull();
    expect(onCreate).not.toHaveBeenCalled();
  });
});
