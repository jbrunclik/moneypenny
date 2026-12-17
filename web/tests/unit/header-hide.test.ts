/**
 * The phone's top bar slides away on the user's own scroll down a chat and
 * comes back on a small scroll up, at the top, or on leaving the chat - never
 * on our own scrolls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const scroll = vi.hoisted(() => ({ subscriber: null as (() => void) | null, programmatic: false, user: true, compensated: 0 }));

vi.mock('@/utils/scroll-manager', () => ({
  onMessagesScroll: (_key: string, fn: () => void) => {
    scroll.subscriber = fn;
  },
}));
vi.mock('@/utils/programmatic-scroll', () => ({ isProgrammaticScrollActive: () => scroll.programmatic }));
vi.mock('@/utils/scroll-writes', () => ({ scrollCompensationPx: () => scroll.compensated }));
vi.mock('@/utils/dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/dom')>()),
  userScrolledRecently: () => scroll.user,
}));

import { initHeaderHide, showHeader } from '@/components/header-hide';
import { useStore } from '@/state/store';
import type { Conversation } from '@/types/api';

const MAX_TOP = 4400;
let top = 0;
let stop: () => void;

function scrollTo(to: number): void {
  top = to;
  scroll.subscriber?.();
}

const hidden = (): boolean => document.documentElement.classList.contains('header-hidden');
const chat = (id: string): Conversation => ({ id, title: id }) as Conversation;

beforeEach(() => {
  top = 0;
  Object.assign(scroll, { programmatic: false, user: true, compensated: 0 });
  document.body.innerHTML = '<div id="messages"><div class="message"></div></div>';
  const list = document.getElementById('messages') as HTMLElement;
  Object.defineProperties(list, {
    scrollHeight: { value: 5000 },
    clientHeight: { value: 5000 - MAX_TOP },
    scrollTop: { get: () => top },
  });
  useStore.setState({ currentConversation: chat('a') });
  useStore.getState().setActiveView('chat');
  stop = initHeaderHide(list);
});

afterEach(() => {
  stop();
  document.documentElement.classList.remove('header-hidden');
});

describe('hiding the top bar', () => {
  it('hides on a scroll down and returns on a small scroll up', () => {
    scrollTo(500);
    expect(hidden()).toBe(true);
    scrollTo(450);
    expect(hidden()).toBe(false);
  });

  it('adds up slow scrolling, and a change of direction starts over', () => {
    scrollTo(500);
    for (let y = 495; y >= 480; y -= 5) scrollTo(y);
    expect(hidden()).toBe(true);
    scrollTo(490);
    scrollTo(480);
    expect(hidden()).toBe(true);
    for (let y = 475; y >= 440; y -= 5) scrollTo(y);
    expect(hidden()).toBe(false);
  });

  it('stays while the start of the chat is in view, and returns there without a finger', () => {
    scrollTo(100);
    expect(hidden()).toBe(false);
    scrollTo(900);
    expect(hidden()).toBe(true);
    scroll.user = false; // a tap on the clock scrolls iOS to the top
    scrollTo(0);
    expect(hidden()).toBe(false);
  });

  it('ignores scrolls nobody made by hand, and measures the next one from there', () => {
    scroll.programmatic = true;
    scrollTo(2000);
    scroll.programmatic = false;
    scroll.user = false;
    scrollTo(3000);
    expect(hidden()).toBe(false);
    scroll.user = true;
    scrollTo(3005);
    expect(hidden()).toBe(false);
    scrollTo(3100);
    expect(hidden()).toBe(true);
  });

  it('does not take the rubber band at the end for a scroll up', () => {
    scrollTo(MAX_TOP + 90);
    expect(hidden()).toBe(true);
    scrollTo(MAX_TOP);
    expect(hidden()).toBe(true);
  });

  it('does not take an older page loading above for a scroll down', () => {
    scrollTo(1000);
    scrollTo(900);
    expect(hidden()).toBe(false);
    scroll.compensated = 2000;
    scrollTo(2890);
    expect(hidden()).toBe(false);
  });

  it('returns when another chat or a page opens, and on request', () => {
    scrollTo(500);
    useStore.setState({ currentConversation: chat('b') });
    expect(hidden()).toBe(false);
    scrollTo(900);
    useStore.getState().setActiveView('agents');
    expect(hidden()).toBe(false);
    useStore.getState().setActiveView('chat');
    scrollTo(1500);
    expect(hidden()).toBe(true);
    showHeader();
    expect(hidden()).toBe(false);
  });

  it('stays in the planner and on pages without messages', () => {
    useStore.getState().setActiveView('planner');
    scrollTo(500);
    expect(hidden()).toBe(false);
    useStore.getState().setActiveView('chat');
    document.querySelector('.message')?.remove();
    scrollTo(1000);
    expect(hidden()).toBe(false);
  });
});
