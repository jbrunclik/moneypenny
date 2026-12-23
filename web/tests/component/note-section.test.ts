/**
 * A note in the Library: read in a dialog, corrected there, and a wrong
 * decision removed after a confirmation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '@/types/api';

const sheet = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock('@/components/ActionSheet', () => ({ showActionSheet: sheet.show }));
vi.mock('@/components/Modal', () => ({ showConfirm: vi.fn(() => Promise.resolve(true)) }));
vi.mock('@/components/Toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ApiError } from '@/api/http';
import { closeDialog } from '@/components/Dialog';
import { showConfirm } from '@/components/Modal';
import { createNoteSection } from '@/components/NoteSection';
import { toast } from '@/components/Toast';

const NOTE: Note = {
  id: 'n1',
  title: 'Knives',
  body: '## Open\nA sharpener <img src=x onerror=alert(1)>',
  previous_body: null,
  decisions: [{ id: 'd1', decided_on: '2026-12-01', text: 'Buy in summer', why: 'Cash flow', revisit: 'A sale' }],
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  deleted_at: null,
};

const actions = {
  remove: vi.fn(() => Promise.resolve()),
  restore: vi.fn(() => Promise.resolve()),
  save: vi.fn((_id: string, change: { title: string; body: string }) => Promise.resolve({ ...NOTE, ...change })),
  removeDecision: vi.fn(() => Promise.resolve()),
};

const dialog = (): HTMLElement => document.getElementById('note-details')!;
const button = (label: string): HTMLButtonElement =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent === label)!;
const row = (): HTMLElement => document.querySelector<HTMLElement>('.note-section [data-item-id="n1"]')!;

describe('a note in the Library', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const view = { id: 'library-notes', title: 'Notes', empty: 'None', countLabel: String };
    document.body.replaceChildren(createNoteSection(view, { items: [NOTE], deleted: [] }, actions));
    row().querySelector<HTMLButtonElement>('.knowledge-open')!.click();
  });
  afterEach(() => closeDialog('note-details'));

  it('shows its text as safe markdown and its decisions', () => {
    expect(dialog().querySelector('.knowledge-note h2')?.textContent).toBe('Open');
    expect(dialog().querySelector('[onerror]')).toBeNull();
    expect(dialog().textContent).toContain('Buy in summer');
    expect(dialog().textContent).toContain('Would change it: A sale');
  });

  it('saves a correction and shows it in the row and the dialog', async () => {
    button('Edit').click();
    dialog().querySelector<HTMLInputElement>('[name=title]')!.value = 'New knives';
    button('Save').click();
    await vi.waitFor(() => expect(row().textContent).toContain('New knives'));
    expect(actions.save).toHaveBeenCalledWith('n1', { title: 'New knives', body: NOTE.body, expected_body: NOTE.body });
    expect(dialog().querySelector('.dialog-title')?.textContent).toBe('New knives');
    expect(document.activeElement).toBe(button('Edit'));
  });

  it('keeps an empty note from being saved, and the text after a failure', async () => {
    button('Edit').click();
    const body = dialog().querySelector<HTMLTextAreaElement>('[name=body]')!;
    body.value = ' ';
    button('Save').click();
    expect(actions.save).not.toHaveBeenCalled();
    expect(dialog().querySelector('.field-error')?.textContent).toBeTruthy();

    body.value = 'My text';
    actions.save.mockRejectedValueOnce(new Error('offline'));
    button('Save').click();
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(body.value).toBe('My text');
    expect(button('Save').disabled).toBe(false);

    actions.save.mockRejectedValueOnce(new ApiError('This note changed meanwhile.', 409));
    button('Save').click();
    await vi.waitFor(() => expect(toast.error).toHaveBeenLastCalledWith('This note changed meanwhile.'));
  });

  it('brings back the text before the last change', async () => {
    closeDialog('note-details');
    const view = { id: 'library-notes', title: 'Notes', empty: 'None', countLabel: String };
    const changed = { ...NOTE, previous_body: 'The old text' };
    document.body.replaceChildren(createNoteSection(view, { items: [changed], deleted: [] }, actions));
    row().querySelector<HTMLButtonElement>('.knowledge-more')!.click();
    const offered = sheet.show.mock.calls[0]?.[1] as { label: string; onSelect: () => void }[];
    offered.find((action) => action.label === 'Show previous version')!.onSelect();
    expect(dialog().textContent).toContain('The old text');
    button('Restore this version').click();
    await vi.waitFor(() => expect(dialog().querySelector('.dialog-title')?.textContent).toBe('Knives'));
    expect(actions.save).toHaveBeenCalledWith('n1', { title: 'Knives', body: 'The old text', expected_body: NOTE.body });
  });

  it('removes a decision only after a yes', async () => {
    vi.mocked(showConfirm).mockResolvedValueOnce(false);
    dialog().querySelector<HTMLButtonElement>('.knowledge-row .btn-icon')!.click();
    await Promise.resolve();
    expect(actions.removeDecision).not.toHaveBeenCalled();
    dialog().querySelector<HTMLButtonElement>('.knowledge-row .btn-icon')!.click();
    await vi.waitFor(() => expect(dialog().textContent).not.toContain('Buy in summer'));
    expect(actions.removeDecision).toHaveBeenCalledWith('d1');
    expect(row().textContent).not.toContain('decision');
  });
});
