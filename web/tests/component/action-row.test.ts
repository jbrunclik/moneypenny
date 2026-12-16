import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@/state/store';
import { initActionRows, replaceWithActionRow } from '@/components/messages/action-row';
import { addMessageToUI, addStreamingMessage } from '@/components/messages';
import type { Conversation, Message } from '@/types/api';

const CONV: Conversation = { id: 'c1', title: 'T', model: 'm', created_at: '2026-10-03T08:00:00', updated_at: '2026-10-03T08:00:00' };
const PAGE = { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: 2 };
const ANSWER: Message = {
  id: 'a1',
  role: 'assistant',
  content: 'Castelli Flanders Warm stojí 3 000 Kč.',
  created_at: '2026-10-03T08:00:00',
  annotations: [{ type: 'claim', verdict: 'not_found', quote: 'Castelli Flanders Warm', prefix: '' }],
  grounding: { checked: true, source_count: 1 },
};
const LOOKUP: Message = {
  id: 'u1',
  role: 'user',
  content: 'Look up and verify: Castelli Flanders Warm',
  created_at: '2026-10-03T08:01:00',
  action: { type: 'verify_claim', source_message_id: 'a1', claim_index: 0, quote: 'Castelli Flanders Warm' },
};

function render(messages: Message[]): HTMLElement {
  document.body.innerHTML = '<div id="messages"></div>';
  const container = document.getElementById('messages')!;
  useStore.setState({ currentConversation: CONV });
  useStore.getState().setMessages('c1', messages, PAGE);
  for (const m of messages) addMessageToUI(m, container);
  initActionRows(container);
  return container;
}

const sent = (action: NonNullable<Message['action']>, content: string): Message => ({
  id: 'u9',
  role: 'user',
  content,
  created_at: '2026-10-03T08:01:00',
  action,
});

const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;

describe('action rows', () => {
  beforeEach(() => {
    vi.useRealTimers();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('a look-up renders as a row, not a bubble', () => {
    render([ANSWER, LOOKUP]);
    const el = row('u1');
    expect(el.classList.contains('message--action')).toBe(true);
    expect(el.querySelector('.message-content')).toBeNull();
    expect(el.querySelector('.action-row__text')!.textContent).toBe('Looking up “Castelli Flanders Warm”');
    expect(el.querySelector('.action-row__source')!.textContent).toBe('from the answer above ↑');
  });

  it('↑ scrolls to the claim and flashes it', () => {
    render([ANSWER, LOOKUP]);
    row('u1').querySelector<HTMLButtonElement>('.action-row__source')!.click();
    const claim = row('a1').querySelector<HTMLElement>('[data-claim="0"]')!;
    expect(claim.scrollIntoView).toHaveBeenCalled();
    expect(claim.classList.contains('claim--flash')).toBe(true);
  });

  it('a missing source hides the link', () => {
    render([LOOKUP]);
    expect(row('u1').querySelector('.action-row__source')).toBeNull();
    const converted = { ...LOOKUP, id: 'u2', action: { ...LOOKUP.action!, source_message_id: null, claim_index: null } } as Message;
    render([ANSWER, converted]);
    expect(row('u2').querySelector('.action-row__source')).toBeNull();
  });

  it('a deep-research start says what started', () => {
    const offer: Message = { id: 'o1', role: 'assistant', content: 'Krátká odpověď', created_at: '2026-10-03T08:00:00' };
    const start: Message = {
      id: 'u3',
      role: 'user',
      content: 'Start deep research',
      created_at: '2026-10-03T08:01:00',
      action: { type: 'deep_research', offer_message_id: 'o1', items: 5, minutes: 6 },
    };
    render([offer, start]);
    expect(row('u3').querySelector('.action-row__text')!.textContent).toBe('Deep research started · 5 questions · ~6\u00a0min'); // "~6 min" never splits across lines
    row('u3').querySelector<HTMLButtonElement>('.action-row__source')!.click();
    expect(row('o1').classList.contains('message--flash')).toBe(true);
  });

  it('a failed action send still offers Retry and Discard', () => {
    render([ANSWER, { ...LOOKUP, status: 'failed' }]);
    expect(row('u1').querySelector('.message-send-status')).not.toBeNull();
  });

  it('Continue is a row linking to the reply it continues', () => {
    render([ANSWER, sent({ type: 'continue', source_message_id: 'a1' }, 'Continue your previous response')]);
    expect(row('u9').querySelector('.action-row__text')!.textContent).toBe('Continued');
    expect(row('u9').querySelector('.action-row__source')!.textContent).toBe('from the answer above ↑');
    expect(row('u9').textContent).not.toContain('Continue your previous response');
  });

  it('a quick action names itself, shows what the user added and hides its prompt', () => {
    const prompt = 'Plan my next 💪 workout';
    render([ANSWER, sent({ type: 'quick_action', label: 'Next workout', prompt_length: prompt.length }, `${prompt}\n\nEnergy: 7\n\nknee is sore`)]);
    const el = row('u9');
    expect(el.querySelector('.action-row__text')!.textContent).toBe('Next workout · quick action');
    expect(el.querySelector('.message-content')!.textContent).toBe('Energy: 7knee is sore');
    const shown = el.querySelector<HTMLElement>('.action-row__prompt')!;
    expect(shown.hidden).toBe(true);

    const toggle = el.querySelector<HTMLButtonElement>('.action-row__toggle')!;
    expect(toggle.textContent).toBe('Show prompt');
    toggle.click();
    expect(shown.hidden).toBe(false);
    expect(shown.textContent).toBe(prompt);
    expect(toggle.textContent).toBe('Hide prompt');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('a quick action with nothing added has no empty bubble', () => {
    render([sent({ type: 'quick_action', label: 'Next workout', prompt_length: 4 }, 'Plan')]);
    expect(row('u9').querySelector('.message-content')).toBeNull();
  });

  it('keeps a quick action’s attachments', () => {
    const message = sent({ type: 'quick_action', label: 'Log', prompt_length: 4 }, 'Plan');
    render([{ ...message, files: [{ name: 'run.pdf', type: 'application/pdf' }] }]);
    expect(row('u9').querySelector('.message-files')).not.toBeNull();
  });

  it('an artifact’s send names the artifact and shows what it sent', () => {
    render([ANSWER, sent({ type: 'artifact', source_message_id: 'a1', title: 'Trip planner' }, 'Scale to 6')]);
    expect(row('u9').querySelector('.action-row__text')!.textContent).toBe('Sent from “Trip planner”');
    expect(row('u9').querySelector('.message-content')!.textContent).toBe('Scale to 6');
    expect(row('u9').querySelector('.action-row__source')).not.toBeNull();
  });

  it('quiz answers and a planner start say what they are', () => {
    render([ANSWER, sent({ type: 'quiz_answers', source_message_id: 'a1' }, '1. Hola → Hello')]);
    expect(row('u9').querySelector('.action-row__text')!.textContent).toBe('Quiz answers');
    expect(row('u9').querySelector('.action-row__source')!.textContent).toBe('from the quiz above ↑');
    expect(row('u9').querySelector('.message-content')!.textContent).toContain('Hola → Hello');

    render([sent({ type: 'planner_start' }, 'Start my planning session')]);
    expect(row('u9').querySelector('.action-row__text')!.textContent).toBe('Planning session started');
    expect(row('u9').textContent).not.toContain('Start my planning session');
  });

  it('keeps what the user added when the server confirms the message', () => {
    const message = sent({ type: 'quick_action', label: 'Log', prompt_length: 4 }, 'Plan\n\nnote');
    render([message]);
    replaceWithActionRow(message); // user_message_saved repeats the action
    expect(row('u9').querySelector('.message-content')!.textContent).toBe('note');
  });

  it('can be copied and deleted, not edited', () => {
    render([sent({ type: 'quick_action', label: 'Log', prompt_length: 4 }, 'Plan\n\nnote')]);
    expect(row('u9').querySelector('.message-delete-btn')).not.toBeNull();
    expect(row('u9').querySelector('.message-edit-btn')).toBeNull();
    expect(row('u9').querySelector('.message-save-quick-action-btn')).toBeNull();
  });
});

describe('the latest-reply marker (Continue, Regenerate, Retry)', () => {
  const marked = () => row('a1').classList.contains('message--latest-assistant');

  it('goes when an app-sent message follows the reply', () => {
    const container = render([ANSWER]);
    expect(marked()).toBe(true);
    addMessageToUI(sent({ type: 'continue', source_message_id: 'a1' }, 'Continue'), container);
    expect(marked()).toBe(false);
  });

  it('goes when a new reply starts streaming, and is not on the streaming one', () => {
    render([ANSWER]);
    const bubble = addStreamingMessage('c1');
    expect(marked()).toBe(false);
    expect(bubble.classList.contains('message--latest-assistant')).toBe(false);
  });
});
