/**
 * What can be done with a memory or a document, for the Library and for a
 * project's page alike (the sections show the results and the errors).
 */
import { documents } from '../api/documents';
import { memories } from '../api/memories';
import type { DocumentActions } from '../components/DocumentSection';
import type { MemoryActions } from '../components/MemorySection';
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
