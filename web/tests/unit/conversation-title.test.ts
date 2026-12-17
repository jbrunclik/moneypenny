/** A chat's name as shown, and in quotes in a notice about it. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONVERSATION_TITLE } from '@/types/api';
import { quotedTitle, shownTitle } from '@/utils/conversation-title';

describe('chat titles', () => {
  it('an unnamed chat is a New chat', () => {
    expect([undefined, '', DEFAULT_CONVERSATION_TITLE].map(shownTitle)).toEqual(['New chat', 'New chat', 'New chat']);
  });

  it('a notice quotes the title, shortened to fit', () => {
    expect(quotedTitle('Alps trip')).toBe('“Alps trip”');
    expect(quotedTitle(`${'word '.repeat(7)}and more words`)).toBe(`“${'word '.repeat(7)}and m…”`);
  });
});
