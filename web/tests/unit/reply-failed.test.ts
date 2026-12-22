/**
 * The note for a reply that failed: a question held at the top stays there,
 * any other chat goes to its end, where the note is.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { showReplyFailed } from '@/components/messages/reply-failed';
import { setScrollOwner } from '@/utils/scroll-owner';
import { fakeScrollOwner } from './scroll-session/fake-owner';

describe('showReplyFailed', () => {
  let list: HTMLElement;

  beforeEach(() => {
    document.body.innerHTML = '<div id="messages"></div>';
    list = document.getElementById('messages')!;
  });

  it('holds the sent question in the same task the note takes the reply place', () => {
    const owner = fakeScrollOwner({ hasTurn: () => true });
    setScrollOwner(list, owner);
    expect(showReplyFailed('It failed', vi.fn())).toBe(true);
    expect(list.textContent).toContain('It failed');
    expect(owner.reconcile).toHaveBeenCalledOnce();
    expect(owner.follow).not.toHaveBeenCalled();
  });

  it('goes to the end when no question is held', () => {
    const owner = fakeScrollOwner();
    setScrollOwner(list, owner);
    showReplyFailed('It failed', vi.fn());
    expect(owner.follow).toHaveBeenCalledOnce();
  });
});
