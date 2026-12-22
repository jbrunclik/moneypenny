/**
 * A streaming reply grows: the list's owner is told, and the jump button
 * pulses for a reader it does not keep at the end (who follows, and when:
 * scroll-session/session.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScrollOwner } from '@/utils/scroll-owner';
import { fakeScrollOwner } from './scroll-session/fake-owner';

const setStreamingPausedIndicator = vi.fn<(paused: boolean) => void>();
vi.mock('@/components/ScrollToBottom', () => ({
  checkScrollButtonVisibility: vi.fn(),
  setStreamingPausedIndicator: (paused: boolean) => setStreamingPausedIndicator(paused),
}));

type Streaming = typeof import('@/components/messages/streaming');
type StreamingContext = typeof import('@/components/messages/streaming-context');

describe('streaming follow', () => {
  let streaming: Streaming;
  let context: StreamingContext;
  let owner: ScrollOwner;
  let following: boolean;
  let container: HTMLElement;
  let top: number;
  let height: number;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    setStreamingPausedIndicator.mockReset();
    document.body.innerHTML = '<div id="messages"></div>';
    container = document.getElementById('messages') as HTMLElement;
    top = 1000;
    height = 2000;
    Object.defineProperty(container, 'clientHeight', { value: 1000, configurable: true });
    Object.defineProperty(container, 'scrollHeight', { get: () => height, configurable: true });
    Object.defineProperty(container, 'scrollTop', {
      get: () => top,
      set: (v: number) => {
        top = v;
      },
      configurable: true,
    });
    streaming = await import('@/components/messages/streaming');
    context = await import('@/components/messages/streaming-context');
    following = false;
    owner = fakeScrollOwner({ isFollowing: () => following });
    (await import('@/utils/scroll-owner')).setScrollOwner(container, owner);
  });

  afterEach(() => {
    context.cleanupStreamingContext();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('a follower stays with the reply: the owner is told it grew, nothing pulses', () => {
    const el = streaming.restoreStreamingMessage('conv-1', '');
    expect(owner.follow).toHaveBeenCalledWith(false, expect.any(Function));
    following = true;
    height = 2600;
    vi.mocked(owner.reconcile).mockClear();
    streaming.updateStreamingMessage(el, 'Hello there');
    expect(owner.reconcile).toHaveBeenCalled();
    expect(setStreamingPausedIndicator).toHaveBeenLastCalledWith(false);
  });

  it('for a reader elsewhere the button pulses once the reply runs past the screen', () => {
    const el = streaming.addStreamingMessage('conv-1', { anchor: false });
    streaming.updateStreamingMessage(el, 'Hello');
    expect(setStreamingPausedIndicator).not.toHaveBeenCalledWith(true);
    height = 2600;
    streaming.updateStreamingMessage(el, 'Hello there');
    expect(top).toBe(1000);
    expect(setStreamingPausedIndicator).toHaveBeenLastCalledWith(true);
  });

  it('finalize ends the stream and clears the pulse', () => {
    const el = streaming.addStreamingMessage('conv-1', { anchor: false });
    streaming.finalizeStreamingMessage(el, 'msg-1');
    expect(setStreamingPausedIndicator).toHaveBeenLastCalledWith(false);
    expect(context.hasActiveStreamingContext()).toBe(false);
  });

  it('cleanup for another conversation leaves the live stream alone', () => {
    const el = streaming.addStreamingMessage('conv-1', { anchor: false });
    context.cleanupStreamingContext('conv-2');
    expect(context.getStreamingMessageElement('conv-1')).toBe(el);
    expect(context.getStreamingContextConversationId()).toBe('conv-1');
    context.cleanupStreamingContext('conv-1');
    expect(context.getStreamingMessageElement()).toBeNull();
  });
});
