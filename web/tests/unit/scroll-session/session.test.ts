/**
 * The scroll session on a list with made-up heights: 800 high, the bar covers
 * 80, the composer 120. The browser's own clamping is part of the fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollSession } from '@/components/scroll-session/session';
import { RESERVE_PROPERTY } from '@/components/scroll-session/measure';

const VIEW = 800;
const BAR = 80;
let composer = 120;
let view = VIEW;
let list: HTMLElement;
let top: number;
let session: ScrollSession;
/** iOS ignoring writes while the list coasts */
let dropWrites = false;

const heights = new WeakMap<Element, number>();
const heightOf = (el: Element): number => heights.get(el) ?? 0;

function prop(el: object, name: string, get: () => unknown, set?: (value: number) => void): void {
  Object.defineProperty(el, name, { configurable: true, get, ...(set && { set }) });
}

function message(height: number, id = ''): HTMLElement {
  const el = document.createElement('div');
  el.className = 'message';
  el.id = id;
  heights.set(el, height);
  prop(el, 'offsetHeight', () => heightOf(el));
  prop(el, 'offsetParent', () => list);
  prop(el, 'offsetTop', () => {
    let y = BAR;
    for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) y += heightOf(prev);
    return y;
  });
  return el;
}

const reserve = (): number => parseFloat(list.style.getPropertyValue(RESERVE_PROPERTY)) || 0;
const contentEnd = (): number => [...list.children].reduce((sum, el) => sum + heightOf(el), BAR);
const maxTop = (): number => Math.max(view, contentEnd() + composer + reserve()) - view;
/** What layout does to the position before anyone is told. */
const position = (): number => (top = Math.max(0, Math.min(top, maxTop())));

/** The user moves the list: an input, then the scroll it causes. */
function userScroll(to: number): void {
  session.takeOver();
  top = to;
  session.onScroll();
}
const rest = (): void => void vi.advanceTimersByTime(200);
const land = (): void => void vi.advanceTimersByTime(1500);
/** Where the element's top stands on the screen. */
const onScreen = (el: HTMLElement): number => el.offsetTop - position();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  vi.advanceTimersByTime(5000);
  composer = 120;
  view = VIEW;
  top = 0;
  dropWrites = false;
  list = document.createElement('div');
  document.body.replaceChildren(list);
  prop(list, 'clientHeight', () => view);
  prop(list, 'scrollHeight', () => view + maxTop());
  prop(list, 'scrollTop', position, (y) => {
    if (dropWrites) return;
    top = y;
    position();
  });
  vi.stubGlobal('getComputedStyle', (_el: Element, pseudo?: string) =>
    pseudo ? { height: `${composer + reserve()}px` } : { rowGap: '0px', paddingBottom: '0px', scrollPaddingTop: `${BAR}px` }
  );
  for (let i = 0; i < 10; i++) list.append(message(400));
  session = new ScrollSession(list);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('following', () => {
  it('opens at the end and stays there through late content and the keyboard', () => {
    session.follow(false);
    expect(position()).toBe(maxTop());
    heights.set(list.children[2] as Element, 900); // an image far above
    session.reconcile();
    expect(position()).toBe(maxTop());
    view = 450;
    composer = 90;
    session.reconcile();
    expect(position()).toBe(maxTop());
  });

  it('stops at the first scroll up, and starts again at the end', () => {
    session.follow(false);
    userScroll(maxTop() - 300);
    rest();
    const read = position();
    heights.set(list.lastElementChild as Element, 1400);
    session.reconcile();
    expect(position()).toBe(read);
    expect(session.isFollowing()).toBe(false);
    userScroll(maxTop() - 5);
    rest();
    expect(session.isFollowing()).toBe(true);
  });

  it('a touch at the very end that goes nowhere does not stop it', () => {
    session.follow(false);
    session.takeOver();
    expect(session.isFollowing()).toBe(false);
    rest();
    expect(session.isFollowing()).toBe(true);
  });

  it('does not chase a disclosure opened at the end', () => {
    session.follow(false);
    const before = position();
    session.holdForDisclosure();
    heights.set(list.lastElementChild as Element, 900);
    session.reconcile();
    expect(position()).toBe(before);
    vi.advanceTimersByTime(1500);
    session.reconcile();
    expect(position()).toBe(before);
    expect(session.isFollowing()).toBe(false);
  });

  it('a scroll the browser reports late is not undone at rest', () => {
    session.follow(false);
    session.takeOver();
    top = 300; // a busy page: no scroll event before the list counts as still
    rest();
    expect(position()).toBe(300);
    session.onScroll();
    rest();
    expect(position()).toBe(300);
    expect(session.isFollowing()).toBe(false);
  });

  it('a scroll up in the same frame as the reply grows is the user', () => {
    session.follow(false);
    heights.set(list.lastElementChild as Element, 900);
    top = 300;
    session.onScroll();
    rest();
    expect(position()).toBe(300);
    expect(session.isFollowing()).toBe(false);
  });

  it('the browser moving a list that got shorter is not', () => {
    session.follow(false);
    heights.set(list.lastElementChild as Element, 100);
    position();
    session.onScroll();
    expect(session.isFollowing()).toBe(true);
  });

  it('a scroll nobody announced (the clock tapped, a screen reader) is the user', () => {
    session.follow(false);
    top = 0;
    session.onScroll();
    rest();
    expect(position()).toBe(0);
    expect(session.isFollowing()).toBe(false);
  });
});

describe('the planner', () => {
  it('keeps the day in place when a section of it opens above the chat', () => {
    const dashboard = message(300);
    dashboard.className = 'planner-dashboard-message';
    list.replaceChildren(dashboard, message(400));
    session.reconcile();
    expect(position()).toBe(0);
    heights.set(dashboard, 900);
    session.reconcile();
    expect(position()).toBe(0);
  });
});

describe('folding what ends above the reading place', () => {
  it('moves with it and stays there, also at the end of the chat', () => {
    for (const start of [2000, null]) {
      session.follow(false);
      if (start !== null) userScroll(start);
      rest();
      const folded = list.children[1] as HTMLElement;
      const read = list.lastElementChild as HTMLElement;
      const before = onScreen(read);
      heights.set(folded, heightOf(folded) - 150);
      session.shiftBy(onScreen(read) - before);
      session.reconcile();
      expect(onScreen(read)).toBe(before);
    }
  });
});

describe('a sent message', () => {
  let question: HTMLElement;
  let reply: HTMLElement;

  beforeEach(() => {
    session.follow(false);
    question = message(100, 'question');
    reply = message(40, 'reply');
    list.append(question, reply);
    session.startTurn(question, false);
    land();
  });

  it('glides under the bar and holds while the reply grows past the screen', () => {
    expect(onScreen(question)).toBe(BAR);
    for (const height of [200, 600, 2000]) {
      heights.set(reply, height);
      session.reconcile();
      expect(onScreen(question)).toBe(BAR);
    }
    expect(reserve()).toBe(0);
  });

  it('a short reply leaves everything where it is, and the room goes with the next turn', () => {
    heights.set(reply, 160);
    session.reconcile();
    expect(onScreen(question)).toBe(BAR);
    const second = message(60);
    const answer = message(80);
    list.append(second, answer);
    session.startTurn(second, false);
    land();
    expect(onScreen(second)).toBe(BAR);
    // what is left below is what this turn needs, nothing from the last one
    expect(contentEnd() + composer + reserve() - view).toBe(position());
  });

  it('holds through the keyboard opening and closing', () => {
    view = 450;
    session.reconcile();
    expect(onScreen(question)).toBe(BAR);
    view = VIEW;
    session.reconcile();
    expect(onScreen(question)).toBe(BAR);
  });

  it('the batch loader giving way to the reply moves nothing', () => {
    reply.remove();
    list.append(message(300));
    session.reconcile();
    expect(onScreen(question)).toBe(BAR);
  });

  it('a nudge returns to the hold; a real scroll is kept', () => {
    userScroll(position() - 2);
    rest();
    expect(session.turnDrift()).toBe(0);
    userScroll(position() - 200);
    rest();
    heights.set(reply, 900);
    session.reconcile();
    expect(onScreen(question)).toBe(BAR + 200);
  });

  it('the jump to the latest stays on the turn while its reply fits, then follows it', () => {
    session.follow(true);
    land();
    expect(onScreen(question)).toBe(BAR);
    heights.set(reply, 1500);
    session.reconcile();
    expect(position()).toBe(contentEnd() + composer - view);
  });

  it('deleting the question lets go of its room', () => {
    question.remove();
    session.reconcile();
    expect(session.hasTurn()).toBe(false);
    expect(reserve()).toBe(0);
  });
});

describe('reading', () => {
  it('an older page above, also mid-flick, keeps the text in place', () => {
    session.follow(false);
    userScroll(900);
    const seen = list.children[2] as HTMLElement;
    const before = onScreen(seen);
    list.prepend(message(700), message(500));
    session.reconcile(); // still moving: only the shift is added
    expect(onScreen(seen)).toBe(before);
    userScroll(position() - 50);
    rest();
    expect(onScreen(seen)).toBe(before + 50);
  });

  it('a scroll and an older page in the same frame both count', () => {
    session.goTo(1500, 'start', false);
    session.reconcile();
    const read = list.children[4] as HTMLElement;
    const before = onScreen(read);
    list.prepend(message(700));
    top += 60;
    session.onScroll();
    rest();
    expect(onScreen(read)).toBe(before - 60);
  });

  it('the older-page loader coming and going at the very top moves nothing', () => {
    session.follow(false);
    userScroll(0);
    rest();
    const seen = list.children[0] as HTMLElement;
    const loader = Object.assign(message(40), { className: 'older-messages-loader' });
    list.prepend(loader);
    session.reconcile();
    userScroll(0); // the loader is on screen now
    rest();
    const before = onScreen(seen);
    loader.remove();
    list.prepend(message(700), message(500));
    session.reconcile();
    expect(onScreen(seen)).toBe(before);
  });

  it('a correction iOS ignored mid-scroll is made up once the list rests', () => {
    session.follow(false);
    userScroll(2500);
    const seen = list.children[7] as HTMLElement;
    const before = onScreen(seen);
    // An artifact above grows while the list moves; iOS ignores the correction
    dropWrites = true;
    heights.set(list.children[2] as Element, 640);
    session.reconcile();
    dropWrites = false;
    expect(onScreen(seen)).toBe(before + 240);
    vi.advanceTimersByTime(20); // the next frame finds it dropped
    userScroll(position() - 30); // the reader scrolls on a little
    rest();
    expect(onScreen(seen)).toBe(before + 30);
  });

  it('a correction iOS ignored while no scroll was counted is made up once the list rests', () => {
    session.follow(false);
    userScroll(2500);
    rest();
    const seen = list.children[7] as HTMLElement;
    const before = onScreen(seen);
    // The list still drifts too slowly to report a scroll: iOS ignores the correction
    dropWrites = true;
    heights.set(list.children[2] as Element, 640);
    session.reconcile();
    dropWrites = false;
    expect(onScreen(seen)).toBe(before + 240);
    vi.advanceTimersByTime(20); // the next frame finds it dropped
    rest();
    expect(onScreen(seen)).toBe(before);
  });

  it('a jump to the latest drops what was owed', () => {
    session.follow(false);
    userScroll(2500);
    dropWrites = true;
    heights.set(list.children[2] as Element, 640);
    session.reconcile();
    dropWrites = false;
    vi.advanceTimersByTime(20);
    session.follow(false);
    const end = position();
    rest();
    expect(position()).toBe(end);
  });

  it('a correction that landed is not made again at rest', () => {
    session.follow(false);
    userScroll(2500);
    const seen = list.children[7] as HTMLElement;
    const before = onScreen(seen);
    heights.set(list.children[2] as Element, 640);
    session.reconcile();
    vi.advanceTimersByTime(20);
    rest();
    expect(onScreen(seen)).toBe(before);
  });

  it('content shrinking above keeps the text in place', () => {
    session.follow(false);
    userScroll(2500);
    rest();
    const seen = list.children[6] as HTMLElement;
    const before = onScreen(seen);
    heights.set(list.children[1] as Element, 100);
    session.reconcile();
    expect(onScreen(seen)).toBe(before);
  });

  it('goes to a message and stays on it while what is above loads', () => {
    session.follow(false);
    const target = list.children[4] as HTMLElement;
    session.goTo(target, 'start', true);
    vi.advanceTimersByTime(100);
    heights.set(list.children[0] as Element, 1000);
    session.reconcile();
    land();
    expect(onScreen(target)).toBe(BAR);
    heights.set(list.children[1] as Element, 1000);
    session.reconcile();
    expect(onScreen(target)).toBe(BAR);
  });

  it('the user stops a glide where it is', () => {
    session.follow(false);
    session.goTo(0, 'start', true);
    vi.advanceTimersByTime(100);
    session.takeOver();
    const held = position();
    land();
    expect(position()).toBe(held);
    expect(held).toBeGreaterThan(0);
  });
});

it('leaves pages without messages alone', () => {
  session.follow(false);
  list.replaceChildren(Object.assign(message(5000), { className: 'page' }));
  session.reset();
  top = 300;
  session.reconcile();
  expect(position()).toBe(300);
});
