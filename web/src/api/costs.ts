/**
 * Cost tracking API.
 */
import {
  type CostHistoryResponse,
  type ConversationCostResponse,
  type ConversationCompactionResponse,
  type MessageCostResponse,
} from '../types/api';
import { requestWithRetry } from './http';

// Cost tracking endpoints
export const costs = {
  async getConversationCost(conversationId: string): Promise<ConversationCostResponse> {
    return requestWithRetry<ConversationCostResponse>(`/api/conversations/${conversationId}/cost`);
  },

  async getConversationCompaction(conversationId: string): Promise<ConversationCompactionResponse> {
    return requestWithRetry<ConversationCompactionResponse>(
      `/api/conversations/${conversationId}/compaction`
    );
  },

  async getCostHistory(limit?: number): Promise<CostHistoryResponse> {
    const params = new URLSearchParams();
    if (limit) params.set('limit', limit.toString());
    const query = params.toString();
    return requestWithRetry<CostHistoryResponse>(`/api/users/me/costs/history${query ? `?${query}` : ''}`);
  },

  async getMessageCost(messageId: string): Promise<MessageCostResponse> {
    return requestWithRetry<MessageCostResponse>(`/api/messages/${messageId}/cost`);
  },
};
