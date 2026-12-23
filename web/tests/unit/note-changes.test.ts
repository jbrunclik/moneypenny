/**
 * The lines under a reply that changed topic notes, and opening one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '@/types/api';

const api = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/api/notes', () => ({ notes: api }));
vi.mock('@/core/library', () => ({ navigateToLibrary: vi.fn(() => Promise.resolve()) }));
vi.mock('@/components/Toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { closeDialog } from '@/components/Dialog';
import { showNoteChanges } from '@/components/messages/note-changes';
import { toast } from '@/components/Toast';
import { navigateToLibrary } from '@/core/library';
import { openNote } from '@/core/open-note';

const NOTE: Note = {
  id: 'n1',
  title: 'Bike',
  body: 'New text',
  previous_body: 'Old text',
  decisions: [],
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  deleted_at: null,
};

describe('note changes under a reply', () => {
  const wrapper = (): Element => document.querySelector('.message-content-wrapper')!;
  beforeEach(() => {
    document.body.innerHTML = '<div class="message-content-wrapper"><div class="message-content"></div><div class="message-actions"></div></div>';
  });

  it('names each change once, right under the text', () => {
    const changes = [
      { id: 'n1', title: '<b>Bike</b>', action: 'updated' as const },
      { id: 'n2', title: 'Tap', action: 'created' as const },
      { id: 'n3', title: 'Old', action: 'deleted' as const },
    ];
    showNoteChanges(wrapper(), changes);
    showNoteChanges(wrapper(), changes);
    expect([...document.querySelectorAll('.message-note-change')].map((el) => el.textContent.trim())).toEqual([
      'Note updated: <b>Bike</b>',
      'Note saved: Tap',
      'Note deleted: Old',
    ]);
    expect(wrapper().children[1]?.className).toBe('message-note-changes');
  });

  it('shows nothing without a change', () => {
    showNoteChanges(wrapper(), []);
    showNoteChanges(wrapper(), null);
    expect(wrapper().children).toHaveLength(2);
  });
});

describe('opening a changed note', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeDialog('note-details');
  });

  it('shows it as it is now, with its previous version', async () => {
    api.list.mockResolvedValue({ notes: [NOTE], deleted: [], limit: 300 });
    await openNote('n1');
    const dialog = document.getElementById('note-details')!;
    expect(dialog.textContent).toContain('New text');
    [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Previous version')!.click();
    expect(document.getElementById('note-details')!.textContent).toContain('Old text');
  });

  it('opens the Library for a note that is gone, and says when it cannot load', async () => {
    api.list.mockResolvedValue({ notes: [], deleted: [NOTE], limit: 300 });
    await openNote('n1');
    expect(navigateToLibrary).toHaveBeenCalledOnce();
    api.list.mockRejectedValue(new Error('offline'));
    await openNote('n1');
    expect(toast.error).toHaveBeenCalledOnce();
  });
});
