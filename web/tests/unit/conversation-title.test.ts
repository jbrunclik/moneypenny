/** A chat's name as shown, and in quotes in a notice about it. */
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONVERSATION_TITLE } from '@/types/api';
import { setChatTitlesHidden } from '@/utils/preferences';
import { chatName, quotedName, shownTitle } from '@/utils/conversation-title';

describe('chat titles', () => {
  it('an unnamed chat is a New chat', () => {
    expect([undefined, '', DEFAULT_CONVERSATION_TITLE].map(shownTitle)).toEqual(['New chat', 'New chat', 'New chat']);
  });

  it('a notice quotes the title, shortened to fit', () => {
    expect(quotedName({ title: 'Alps trip' })).toBe('“Alps trip”');
    expect(quotedName({ title: `${'word '.repeat(7)}and more words` })).toBe(`“${'word '.repeat(7)}and m…”`);
  });

  describe('while titles are hidden', () => {
    afterEach(() => localStorage.clear());

    it('a named chat is only a Chat; an agent and an unnamed chat keep their names', () => {
      setChatTitlesHidden(true);
      expect(chatName({ title: 'Doctor results' })).toBe('Chat');
      expect(quotedName({ title: 'Doctor results' })).toBe('“Chat”');
      expect(chatName({ title: 'Morning briefing', is_agent: true })).toBe('Morning briefing');
      expect(chatName({ title: DEFAULT_CONVERSATION_TITLE })).toBe('New chat');
      setChatTitlesHidden(false);
      expect(chatName({ title: 'Doctor results' })).toBe('Doctor results');
    });
  });
});
