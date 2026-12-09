/**
 * Answer feedback: a thumbs-down with a reason next to Copy on a reply
 * (docs/superpowers/specs/2026-12-09-answer-feedback-design.md).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  give: vi.fn(),
  clear: vi.fn(),
  prompt: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('@/api/feedback', () => ({ feedback: { give: api.give, clear: api.clear } }));
vi.mock('@/components/Modal', () => ({ showPrompt: api.prompt }));
vi.mock('@/components/Toast', () => ({ toast: { success: api.toastSuccess, error: api.toastError } }));

import { decorateFeedback, initAnswerFeedback, renderFeedbackButton } from '@/components/messages/feedback';
import { useStore } from '@/state/store';
import type { Message, MessageFeedback } from '@/types/api';
import { destroyPopupEscapeListener, initPopupEscapeListener } from '@/utils/popupEscapeHandler';

const CONV = { id: 'c1', title: 't', model: 'm', created_at: '', updated_at: '' };
const button = (root: HTMLElement) => root.querySelector<HTMLButtonElement>('.message-feedback-btn');
const sheetLabels = () =>
  [...document.querySelectorAll('.action-sheet-item span:last-child')].map((s) => s.textContent);
const choose = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('.action-sheet-item')]
    .find((i) => i.textContent?.includes(label))!
    .click();

function actionsFor(messageId = 'r1', feedback: MessageFeedback | null = null): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const copy = document.createElement('button');
  copy.className = 'message-copy-btn';
  actions.appendChild(copy);
  document.body.appendChild(actions);
  renderFeedbackButton(actions, messageId, feedback);
  return actions;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('answer feedback', () => {
  beforeAll(() => initPopupEscapeListener());
  afterAll(() => destroyPopupEscapeListener());

  beforeEach(() => {
    document.body.replaceChildren();
    vi.clearAllMocks();
    useStore.setState({ currentConversation: CONV });
    useStore.getState().setMessages('c1', [
      { id: 'r1', role: 'assistant', content: 'On Tuesdays.', created_at: '' } as Message,
    ], { older_cursor: null, has_older: false } as never);
    useStore.getState().setAnonymousMode('c1', false);
  });

  it('history replies get it only when the server says they are ratable', () => {
    const rowFor = (message: Partial<Message>) => {
      const actions = document.createElement('div');
      document.body.appendChild(actions);
      decorateFeedback(actions, { id: 'r1', role: 'assistant', content: 'x', created_at: '', ...message } as Message);
      return actions;
    };
    expect(button(rowFor({ ratable: true }))).not.toBeNull();
    expect(button(rowFor({ ratable: false }))).toBeNull(); // a reminder delivery
    expect(button(rowFor({ role: 'user', ratable: true }))).toBeNull();
  });

  it('says it opens a menu, and gives no thumb to a reply without an id', () => {
    expect(button(actionsFor())?.getAttribute('aria-haspopup')).toBe('menu');
    document.body.replaceChildren();
    expect(button(actionsFor(''))).toBeNull();
  });

  it('turning the chat anonymous takes the thumbs away, turning it back restores them', () => {
    initAnswerFeedback();
    useStore.getState().updateMessage('c1', 'r1', { ratable: true, feedback: { reason: 'wrong', note: null } });
    const messageEl = document.createElement('div');
    messageEl.className = 'message assistant';
    messageEl.dataset.messageId = 'r1';
    const actions = document.createElement('div');
    actions.className = 'message-actions';
    messageEl.appendChild(actions);
    document.body.appendChild(messageEl);
    renderFeedbackButton(actions, 'r1', { reason: 'wrong', note: null });

    useStore.getState().setAnonymousMode('c1', true);
    expect(button(messageEl)?.hidden).toBe(true);
    useStore.getState().setAnonymousMode('c1', false);
    expect(button(messageEl)?.hidden).toBe(false);
    expect(button(messageEl)?.getAttribute('aria-pressed')).toBe('true');
  });

  it('a reply rendered while anonymous gets its thumb once the chat is not', () => {
    initAnswerFeedback();
    useStore.getState().setAnonymousMode('c1', true);
    useStore.getState().updateMessage('c1', 'r1', { ratable: true });
    const messageEl = document.createElement('div');
    messageEl.className = 'message assistant';
    messageEl.dataset.messageId = 'r1';
    const actions = document.createElement('div');
    actions.className = 'message-actions';
    messageEl.appendChild(actions);
    document.body.appendChild(messageEl);
    decorateFeedback(actions, useStore.getState().getMessages('c1')[0]!);
    expect(button(messageEl)).toBeNull();
    useStore.getState().setAnonymousMode('c1', false);
    expect(button(messageEl)?.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps its own state where the page keeps no store copy (planner, sports)', () => {
    useStore.getState().setMessages('c1', [], { older_cursor: null, has_older: false } as never);
    const actions = actionsFor('r1', { reason: 'wrong', note: null });
    button(actions)!.click();
    expect(sheetLabels()).toEqual(['Change reason', 'Remove feedback']);
  });

  it('Other... offers the note given before, capped at the server limit', async () => {
    api.prompt.mockResolvedValue(null);
    const actions = actionsFor('r1', { reason: 'other', note: 'Mixed up the days' });
    button(actions)!.click();
    choose('Change reason');
    choose('Other...');
    await flush();
    expect(api.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ defaultValue: 'Mixed up the days', maxLength: 300 })
    );
    expect(api.give).not.toHaveBeenCalled();
  });

  it('sits right after Copy, not yet given', () => {
    const actions = actionsFor();
    expect(actions.querySelector('.message-copy-btn')?.nextElementSibling).toBe(button(actions));
    expect(button(actions)?.getAttribute('aria-pressed')).toBe('false');
  });

  it('is not offered in an anonymous chat or the What’s new chat', () => {
    useStore.getState().setAnonymousMode('c1', true);
    expect(button(actionsFor())).toBeNull();
    useStore.getState().setAnonymousMode('c1', false);
    useStore.setState({ currentConversation: { ...CONV, is_whats_new: true } });
    expect(button(actionsFor())).toBeNull();
  });

  it('asks what was wrong and records the choice', async () => {
    api.give.mockResolvedValue({ reason: 'too_long', note: null });
    const actions = actionsFor();
    button(actions)!.click();
    expect(document.querySelector('.action-sheet-title')?.textContent).toBe('What was wrong?');
    expect(sheetLabels()).toEqual(['Wrong or made up', "Didn't do what I asked", 'Too long', 'Other...']);
    choose('Too long');
    await flush();
    expect(api.give).toHaveBeenCalledWith('r1', 'too_long', undefined);
    expect(button(actions)?.getAttribute('aria-pressed')).toBe('true');
    expect(button(actions)?.getAttribute('aria-label')).toContain('Too long');
    expect(useStore.getState().getMessages('c1')[0]?.feedback).toEqual({ reason: 'too_long', note: null });
    expect(api.toastSuccess).toHaveBeenCalled();
  });

  it('takes a note for Other', async () => {
    api.prompt.mockResolvedValue('Mixed up the days');
    api.give.mockResolvedValue({ reason: 'other', note: 'Mixed up the days' });
    const actions = actionsFor();
    button(actions)!.click();
    choose('Other...');
    await flush();
    expect(api.give).toHaveBeenCalledWith('r1', 'other', 'Mixed up the days');
  });

  it('given, it offers changing or removing it', async () => {
    api.clear.mockResolvedValue(undefined);
    const actions = actionsFor('r1', { reason: 'wrong', note: null });
    expect(button(actions)?.getAttribute('aria-pressed')).toBe('true');
    button(actions)!.click();
    expect(sheetLabels()).toEqual(['Change reason', 'Remove feedback']);
    choose('Remove feedback');
    await flush();
    expect(api.clear).toHaveBeenCalledWith('r1');
    expect(button(actions)?.getAttribute('aria-pressed')).toBe('false');
  });

  it('a failed save shows an error and changes nothing', async () => {
    api.give.mockRejectedValue(new Error('offline'));
    const actions = actionsFor();
    button(actions)!.click();
    choose('Wrong or made up');
    await flush();
    expect(api.toastError).toHaveBeenCalled();
    expect(button(actions)?.getAttribute('aria-pressed')).toBe('false');
    expect(useStore.getState().getMessages('c1')[0]?.feedback).toBeUndefined();
  });
});
