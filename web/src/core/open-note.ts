/**
 * A topic note opened over the chat, from the line under the reply that
 * changed it.
 */
import { notes } from '../api/notes';
import { toast } from '../components/Toast';
import { createLogger } from '../utils/logger';
import { noteActions } from './knowledge';
import { navigateToLibrary } from './library';

const log = createLogger('open-note');

/** Show the note as it is now; the Library when it is gone (it restores there). */
export async function openNote(id: string): Promise<void> {
  try {
    const [{ showNote }, { notes: live }] = await Promise.all([import('../components/NoteSection'), notes.list()]);
    const note = live.find((item) => item.id === id);
    if (note) showNote(note, noteActions);
    else await navigateToLibrary();
  } catch (error) {
    log.error('Failed to open a note', { id, error });
    toast.error('Couldn’t open this note. Try again.');
  }
}
