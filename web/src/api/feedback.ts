/**
 * Answer feedback: a thumbs-down with a reason on a reply
 * (docs/superpowers/specs/2026-12-09-answer-feedback-design.md).
 */
import type { FeedbackReason, MessageFeedback } from '../types/api';
import { request } from './http';

export const feedback = {
  /** Give or change the thumbs-down on a reply; a note only with "other". */
  async give(messageId: string, reason: FeedbackReason, note?: string): Promise<MessageFeedback> {
    return request<MessageFeedback>(`/api/messages/${messageId}/feedback`, {
      method: 'PUT',
      body: JSON.stringify(note === undefined ? { reason } : { reason, note }),
    });
  },

  /** Clear it (idempotent). */
  async clear(messageId: string): Promise<void> {
    await request<unknown>(`/api/messages/${messageId}/feedback`, { method: 'DELETE' });
  },
};
