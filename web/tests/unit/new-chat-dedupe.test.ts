/**
 * Unit tests for New Chat dedupe: reuse an existing empty conversation
 * instead of piling up untitled ones.
 */
import { describe, it, expect } from 'vitest';
import { findReusableEmptyConversation } from '@/core/conversation';
import { DEFAULT_CONVERSATION_TITLE } from '@/types/api';
import type { Conversation } from '@/types/api';

function conv(over: Partial<Conversation>): Conversation {
  return {
    id: 'x',
    title: DEFAULT_CONVERSATION_TITLE,
    model: 'm',
    created_at: '2026-08-18T00:00:00Z',
    updated_at: '2026-08-18T00:00:00Z',
    messageCount: 0,
    ...over,
  };
}

describe('findReusableEmptyConversation', () => {
  it('returns an empty default-titled conversation', () => {
    expect(findReusableEmptyConversation([conv({ id: 'a' })])?.id).toBe('a');
  });

  it('treats undefined messageCount with empty messages array as empty', () => {
    const noCount = conv({ id: 'b', messages: [] });
    delete noCount.messageCount;
    expect(findReusableEmptyConversation([noCount])?.id).toBe('b');
  });

  it("skips an empty chat in a project: New Chat must not land in the project", () => {
    expect(findReusableEmptyConversation([conv({ id: 'p', project_id: 'wallbox' })])).toBeNull();
    expect(
      findReusableEmptyConversation([conv({ id: 'p', project_id: 'wallbox' }), conv({ id: 'main', project_id: null })])?.id,
    ).toBe('main');
  });

  it("reuses the project's own empty chat for New Chat in that project", () => {
    const list = [conv({ id: 'main', project_id: null }), conv({ id: 'p', project_id: 'wallbox' })];
    expect(findReusableEmptyConversation(list, 'wallbox')?.id).toBe('p');
    expect(findReusableEmptyConversation(list, 'other')).toBeNull();
  });

  it('prefers the unsaved chat, which may hold a draft, over a saved empty one', () => {
    expect(findReusableEmptyConversation([conv({ id: 'saved' }), conv({ id: 'temp-1' })])?.id).toBe('temp-1');
  });

  it('skips titled, non-empty, archived and agent conversations', () => {
    expect(
      findReusableEmptyConversation([
        conv({ title: 'Named' }),
        conv({ messageCount: 3 }),
        conv({ archived: true }),
        conv({ is_agent: true }),
      ]),
    ).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(findReusableEmptyConversation([])).toBeNull();
  });
});
