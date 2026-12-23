/** core/knowledge.ts: the memory and document actions reach the right API calls. */
import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  memories: { delete: vi.fn(), restore: vi.fn(), setProtected: vi.fn(), restorePrevious: vi.fn() },
  documents: { delete: vi.fn(), restore: vi.fn() },
  notes: { delete: vi.fn(), restore: vi.fn(), update: vi.fn(), deleteDecision: vi.fn() },
  download: vi.fn(),
}));
vi.mock('@/api/memories', () => ({ memories: api.memories }));
vi.mock('@/api/documents', () => ({ documents: api.documents }));
vi.mock('@/api/notes', () => ({ notes: api.notes }));
vi.mock('@/core/file-actions', () => ({ downloadDocument: api.download }));

import { documentActions, memoryActions, noteActions } from '@/core/knowledge';

describe('knowledge actions', () => {
  it('memories', () => {
    void memoryActions.remove('m');
    void memoryActions.restore('m');
    void memoryActions.setProtected('m', true);
    void memoryActions.restorePrevious('m');
    expect(api.memories.delete).toHaveBeenCalledWith('m');
    expect(api.memories.restore).toHaveBeenCalledWith('m');
    expect(api.memories.setProtected).toHaveBeenCalledWith('m', true);
    expect(api.memories.restorePrevious).toHaveBeenCalledWith('m');
  });
  it('notes', () => {
    void noteActions.remove('n');
    void noteActions.restore('n');
    void noteActions.save('n', { title: 't', body: 'b', expected_body: 'a' });
    void noteActions.removeDecision('d');
    expect(api.notes.delete).toHaveBeenCalledWith('n');
    expect(api.notes.restore).toHaveBeenCalledWith('n');
    expect(api.notes.update).toHaveBeenCalledWith('n', { title: 't', body: 'b', expected_body: 'a' });
    expect(api.notes.deleteDecision).toHaveBeenCalledWith('d');
  });

  it('documents', () => {
    void documentActions.remove('d');
    void documentActions.restore('d');
    documentActions.download('d', 'a.pdf');
    expect(api.documents.delete).toHaveBeenCalledWith('d');
    expect(api.documents.restore).toHaveBeenCalledWith('d');
    expect(api.download).toHaveBeenCalledWith('d', 'a.pdf');
  });
});
