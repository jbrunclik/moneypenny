/**
 * The shared form dialog: every way of closing it runs onClose once and gives
 * the focus back, and it can show something else in place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDialog, openDialog } from '@/components/Dialog';
import { destroyPopupEscapeListener, initPopupEscapeListener } from '@/utils/popupEscapeHandler';

const text = (value: string) => Object.assign(document.createElement('p'), { textContent: value });

let opener: HTMLButtonElement;
beforeEach(() => {
  initPopupEscapeListener();
  opener = document.body.appendChild(document.createElement('button'));
  opener.focus();
});
afterEach(() => {
  closeDialog('d');
  destroyPopupEscapeListener();
  document.body.innerHTML = '';
});

describe('openDialog', () => {
  it.each([
    ['the close button', () => document.querySelector<HTMLElement>('#d .dialog-close')?.click()],
    ['the dimmed page', () => document.getElementById('d')?.click()],
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
    ['closeDialog', () => closeDialog('d')],
  ])('closes with %s', (_name, act) => {
    const onClose = vi.fn();
    openDialog({ id: 'd', title: 'T', body: [text('b')], onClose });
    act();
    act();
    expect(document.getElementById('d')).toBeNull();
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(opener);
  });

  it('a click inside keeps it open', () => {
    openDialog({ id: 'd', title: 'T', body: [text('b')] });
    document.querySelector<HTMLElement>('#d p')?.click();
    expect(document.getElementById('d')).not.toBeNull();
  });

  it('shows other content in place, and drops a footer the new content has none of', () => {
    const dialog = openDialog({ id: 'd', title: 'List', body: [text('a')], footer: [text('foot')] });
    dialog.show({ title: 'Item', body: [text('b')] });
    expect(document.querySelector('#d h3')?.textContent).toBe('Item');
    expect(document.querySelector('#d .info-popup-body')?.textContent).toBe('b');
    expect(document.querySelector('#d .dialog-footer')?.childElementCount).toBe(0);
  });

  it('opening it again replaces it', () => {
    openDialog({ id: 'd', title: 'One', body: [] });
    openDialog({ id: 'd', title: 'Two', body: [] });
    expect([...document.querySelectorAll('#d h3')].map((h) => h.textContent)).toEqual(['Two']);
  });

  it('marks a body with more below its fold, and drops the mark once scrolled to the end', () => {
    openDialog({ id: 'd', title: 'Long', body: [text('a')], footer: [text('Save')] });
    const panel = document.querySelector<HTMLElement>('#d .info-popup-content');
    const body = document.querySelector<HTMLElement>('#d .info-popup-body');
    if (!panel || !body) throw new Error('no dialog');
    Object.defineProperty(body, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(body, 'clientHeight', { value: 500, configurable: true });
    body.dispatchEvent(new Event('scroll'));
    expect(panel.classList.contains('dialog-more-below')).toBe(true);
    body.scrollTop = 400;
    body.dispatchEvent(new Event('scroll'));
    expect(panel.classList.contains('dialog-more-below')).toBe(false);
  });
});
