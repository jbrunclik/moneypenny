/**
 * A screen's loading placeholder (planner, program chats) takes no sends:
 * isSendBlocked refuses them instead of posting to the chat shown before.
 */
import { describe, it, expect } from 'vitest';
import { isLoadingPlaceholder } from '@/utils/conversation-id';

describe('isLoadingPlaceholder', () => {
  it('knows every screen placeholder', () => {
    expect(['planner-loading', 'sports-loading', 'language-loading'].map(isLoadingPlaceholder)).toEqual([true, true, true]);
  });

  it('leaves real and temporary chats alone', () => {
    expect([undefined, 'temp-1', 'c0e048fd-749a-4339-94c3-f9800134ee13'].map(isLoadingPlaceholder)).toEqual([false, false, false]);
  });
});
