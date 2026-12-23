/**
 * Topic notes API.
 */
import type { Note, NotesResponse } from '../types/api';
import { request, requestWithRetry } from './http';

export const notes = {
  /** Live notes, recently deleted ones and the cap. */
  async list(): Promise<NotesResponse> {
    return requestWithRetry<NotesResponse>('/api/notes');
  },

  async update(noteId: string, change: { title: string; body: string }): Promise<Note> {
    return request<Note>(`/api/notes/${noteId}`, { method: 'PATCH', body: JSON.stringify(change) });
  },

  async delete(noteId: string): Promise<void> {
    // DELETE is idempotent, safe to retry
    await request<{ status: string }>(`/api/notes/${noteId}`, { method: 'DELETE', retry: true });
  },

  async restore(noteId: string): Promise<void> {
    await request<{ status: string }>(`/api/notes/${noteId}/restore`, { method: 'POST' });
  },

  async deleteDecision(decisionId: string): Promise<void> {
    await request<{ status: string }>(`/api/notes/decisions/${decisionId}`, { method: 'DELETE' });
  },
};
