/**
 * What can be done with a memory, a note or a document, for the Library and for a
 * project's page alike (the sections show the results and the errors).
 */
import { documents } from '../api/documents';
import { memories } from '../api/memories';
import { notes } from '../api/notes';
import type { DocumentActions } from '../components/DocumentSection';
import type { MemoryActions } from '../components/MemorySection';
import type { NoteActions } from '../components/NoteSection';
import { downloadDocument } from './file-actions';

export const memoryActions: MemoryActions = {
  remove: (id) => memories.delete(id),
  restore: (id) => memories.restore(id),
  setProtected: (id, isProtected) => memories.setProtected(id, isProtected),
  restorePrevious: (id) => memories.restorePrevious(id),
};

export const documentActions: DocumentActions = {
  remove: (id) => documents.delete(id),
  restore: (id) => documents.restore(id),
  download: (id, fileName) => void downloadDocument(id, fileName),
};

export const noteActions: NoteActions = {
  remove: (id) => notes.delete(id),
  restore: (id) => notes.restore(id),
  save: (id, change) => notes.update(id, change),
  removeDecision: (id) => notes.deleteDecision(id),
};
