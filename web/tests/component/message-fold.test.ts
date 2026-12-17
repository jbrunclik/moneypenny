/** A long message of the user's folds to six lines. */
import { beforeEach, describe, expect, it } from 'vitest';
import { addMessageToUI } from '@/components/messages';
import type { Message } from '@/types/api';

const lines = (n: number): string => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');

function toggleOf(content: string, role: 'user' | 'assistant' = 'user'): HTMLButtonElement | null {
  addMessageToUI({ id: `m${content.length}`, role, content, created_at: '2026-12-17T08:00:00Z' } as Message);
  return document.querySelector<HTMLButtonElement>('.message:last-child .message-fold-toggle');
}

beforeEach(() => {
  document.body.innerHTML = '<div id="messages"></div>';
});

describe('a long message', () => {
  it('of seven lines offers the full text; of six does not', () => {
    expect(toggleOf(lines(7))!.hidden).toBe(false);
    expect(toggleOf(lines(6))!.hidden).toBe(true);
  });

  it('opens and folds again', () => {
    const toggle = toggleOf(lines(9))!;
    const body = document.querySelector('.message-content p')!;
    expect(body.classList.contains('message-fold')).toBe(true);
    toggle.click();
    expect(body.classList.contains('message-fold')).toBe(false);
    expect(toggle.textContent).toBe('Show less');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    toggle.click();
    expect(body.classList.contains('message-fold')).toBe(true);
  });

  it('a reply never folds', () => {
    expect(toggleOf(lines(30), 'assistant')).toBeNull();
  });
});
