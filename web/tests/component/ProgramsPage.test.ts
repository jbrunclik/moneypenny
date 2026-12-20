/**
 * The Sports and Language pages: a row per program with its last session,
 * Start or Continue, Delete behind a confirm, and the empty page's one button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgramsPage, type Program } from '@/components/ProgramsPage';
import { initModal } from '@/components/Modal';

const NOW = new Date(2026, 10, 19, 12, 0);

function program(extra: Partial<Program> = {}): Program {
  return {
    id: 'pushups',
    name: 'Push-ups',
    emoji: '💪',
    created_at: '2026-10-01T00:00:00Z',
    has_conversation: true,
    quick_actions: [],
    last_session_at: null,
    session_count: 0,
    ...extra,
  };
}

function page(programs: Program[], handlers = {}): HTMLElement {
  const el = createProgramsPage('sports', programs, { onCreate: vi.fn(), onDelete: vi.fn(), onOpen: vi.fn(), ...handlers });
  document.body.appendChild(el);
  return el;
}

const detail = (p: Program) => page([p]).querySelector('.program-detail')?.textContent;

beforeEach(() => {
  document.body.innerHTML = '';
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => vi.useRealTimers());

describe('a program row', () => {
  it('says when the last session was and how many there were', () => {
    const at = new Date(2026, 10, 18, 18, 40).toISOString();
    expect(detail(program({ last_session_at: at, session_count: 12 }))).toBe('Last session · Yesterday, 18:40 · 12 sessions');
  });

  it('names an older day, and one session is singular', () => {
    const at = new Date(2026, 10, 9, 7, 15).toISOString();
    expect(detail(program({ last_session_at: at, session_count: 1 }))).toBe('Last session · Mon 9 Nov, 07:15 · 1 session');
  });

  it('offers Start while it has no chat, Continue after', () => {
    const el = page([program({ has_conversation: false }), program({ id: 'run', name: 'Run' })]);
    expect([...el.querySelectorAll('.program-start')].map((b) => b.textContent)).toEqual(['Start', 'Continue']);
    expect(el.querySelector('.program-detail')?.textContent).toBe('No sessions yet');
  });

  it('makes the button of the one practised last stand out', () => {
    const el = page([
      program({ last_session_at: '2026-11-01T10:00:00Z' }),
      program({ id: 'run', last_session_at: '2026-11-18T10:00:00Z' }),
    ]);
    expect(el.querySelector('.btn-primary')?.closest('li')?.dataset.programId).toBe('run');
  });

  it('makes no button stand out before any session: the first row is not special', () => {
    const el = page([program({ has_conversation: false }), program({ id: 'run', has_conversation: false })]);
    expect(el.querySelector('.btn-primary')).toBeNull();
  });

  it('opens from its name and from its button', () => {
    const onOpen = vi.fn();
    const el = page([program()], { onOpen });
    el.querySelector<HTMLElement>('.program-open')?.click();
    el.querySelector<HTMLElement>('.program-start')?.click();
    expect(onOpen.mock.calls).toEqual([['pushups'], ['pushups']]);
  });

  it('deletes only after the confirm', async () => {
    initModal();
    const onDelete = vi.fn();
    const el = page([program()], { onDelete });
    el.querySelector<HTMLElement>('.program-more')?.click();
    document.querySelector<HTMLElement>('.action-sheet-item')?.click();
    await Promise.resolve();
    expect(onDelete).not.toHaveBeenCalled();
    expect(document.querySelector('.modal-title')?.textContent).toBe('Delete program?');
    document.querySelector<HTMLElement>('.modal-confirm')?.click();
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith('pushups'));
  });
});

it('an empty page offers the one create button', () => {
  const onCreate = vi.fn();
  const el = page([], { onCreate });
  const buttons = el.querySelectorAll('button');
  expect(buttons).toHaveLength(1);
  buttons[0]?.click();
  expect(onCreate).toHaveBeenCalledOnce();
});
