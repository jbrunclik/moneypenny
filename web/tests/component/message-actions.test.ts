/**
 * The row under a message, and what its More menu offers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMessageActions } from '@/components/messages/actions';
import type { GeneratedImage, Source } from '@/types/api';

type Args = Parameters<typeof createMessageActions>;

/** A message in the page, its row under it. */
function message(id: string, className: string, ...args: Args): HTMLElement {
  const el = document.createElement('div');
  el.className = `message ${className}`;
  el.dataset.messageId = id;
  el.append(createMessageActions(...args));
  document.body.append(el);
  return el;
}

const row = (el: HTMLElement): string[] => [...el.querySelectorAll('.message-actions > button')].map((b) => b.className);

function openMenu(el: HTMLElement): HTMLElement {
  el.querySelector<HTMLButtonElement>('.message-more-btn')!.click();
  return document.getElementById('action-sheet')!;
}

const labels = (menu: HTMLElement): string[] =>
  [...menu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent!.trim());

const pick = (menu: HTMLElement, label: string): void =>
  [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent!.trim() === label)!.click();

const LATEST = 'assistant message--latest-assistant';

beforeEach(() => vi.stubGlobal('speechSynthesis', {}));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.className = '';
  document.body.replaceChildren();
});

describe('the row under a message', () => {
  it('holds copy, the sources with their count, and More', () => {
    const sources = [{ url: 'https://a.cz', title: 'A' }] as unknown as Source[];
    const el = message('m1', LATEST, undefined, sources, [], 'assistant');
    expect(row(el)).toEqual(['message-copy-btn', 'message-sources-btn', 'message-speak-btn', 'message-more-btn']);
    expect(el.querySelector('.message-sources-count')?.textContent).toBe('1');
  });
});

describe("a reply's menu", () => {
  it('names everything, with when it was sent on top and Delete last', () => {
    const images = [{ prompt: 'a cat' }] as unknown as GeneratedImage[];
    const menu = openMenu(message('m1', LATEST, '2026-09-04T10:00:00Z', null, images, 'assistant'));
    expect(labels(menu)).toEqual(['Regenerate', 'Continue', 'Read aloud', 'Image details', 'Copy link', 'Message cost', 'Delete']);
    expect(menu.querySelector('.action-sheet-caption')?.textContent).toMatch(/4/);
  });

  it('offers Regenerate and Continue only on the latest reply, and not in a read-only chat', () => {
    expect(labels(openMenu(message('m1', 'assistant', undefined, null, null, 'assistant')))).not.toContain('Regenerate');
    document.body.classList.add('read-only-chat');
    expect(labels(openMenu(message('m2', LATEST, undefined, null, null, 'assistant')))).not.toContain('Continue');
  });

  it('turns Read aloud into Stop while it reads, and leaves it out without speech', () => {
    const el = message('m1', 'assistant', undefined, null, null, 'assistant', 'cs');
    const spoken = vi.fn();
    window.addEventListener('message:speak', spoken, { once: true });
    pick(openMenu(el), 'Read aloud');
    expect((spoken.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ messageId: 'm1', language: 'cs' });
    el.querySelector('.message-speak-btn')!.classList.add('speaking');
    expect(labels(openMenu(el))).toContain('Stop reading');
    vi.stubGlobal('speechSynthesis', undefined);
    expect(labels(openMenu(el)).join()).not.toMatch(/read/i);
  });

  it('acts on the id the message has now, not the temporary one it was sent with', () => {
    const el = message('temp-1', LATEST, undefined, null, null, 'assistant');
    el.dataset.messageId = 'm1';
    const deleted = vi.fn();
    window.addEventListener('message:delete', deleted, { once: true });
    pick(openMenu(el), 'Delete');
    expect((deleted.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ messageId: 'm1' });
  });
});

describe("the menu of the user's own message", () => {
  it('edits and deletes; saving as a quick action is for program chats', () => {
    const el = message('m2', 'user', undefined, null, null, 'user');
    expect(labels(openMenu(el))).toEqual(['Edit and resend', 'Delete']);
    document.body.classList.add('has-quick-actions');
    const saved = vi.fn();
    document.addEventListener('message:save-quick-action', saved, { once: true });
    pick(openMenu(el), 'Save as quick action');
    expect((saved.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ messageId: 'm2' });
  });

  it('only deletes what the app wrote for the user', () => {
    const el = message('m3', 'user', undefined, null, null, 'user', null, { typed: false });
    expect(labels(openMenu(el))).toEqual(['Delete']);
  });
});
