import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decorateProposals,
  initProposalCards,
  renderProposalCard,
  type ProposalActions,
} from '../../src/components/messages/proposal-card';
import type { Proposal } from '../../src/types/api';

function proposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'p1',
    kind: 'schedule_item',
    summary: 'Reminder: "Call the plumber"',
    details: [
      { label: 'When', value: 'Fri 13 Nov 2026 08:00 (Europe/Prague)' },
      { label: 'Ends', value: 'then done' },
    ],
    options: [{ label: 'Set it up', description: '' }],
    state: 'pending',
    chosen: null,
    result: null,
    research: null,
    changes: null,
    blocks: null,
    ...overrides,
  };
}

function reply(proposals: Proposal[]): HTMLElement {
  document.body.innerHTML = `<div id="messages"><div class="message assistant" data-message-id="m1">
    <div class="message-content-wrapper"><div class="message-content"><p>Shall I?</p></div></div></div></div>`;
  const el = document.querySelector<HTMLElement>('.message')!;
  decorateProposals(el, { id: 'm1', proposals });
  return el;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('a setup change card', () => {
  const setup = (): Proposal =>
    proposal({
      kind: 'custom_instructions',
      summary: 'Add to your instructions',
      details: [
        { label: 'Change', value: 'Instructions: — → Never use bullet points.' },
        { label: 'Applies to', value: 'Every chat - the coaches and agents included' },
        { label: 'Why', value: 'You asked twice.' },
        { label: 'Based on', value: "2026-11-11: 'stop using bullet points please'" },
      ],
      changes: [{ field: 'Instructions', before: '', after: 'Never use bullet points.' }],
    });

  it('shows the change as field rows and the evidence as dated quotes', () => {
    const card = renderProposalCard(setup());

    expect(card.querySelector('.qa-review-field-name')?.textContent).toBe('Instructions');
    expect(card.querySelector('.qa-review-new')?.textContent).toBe('Never use bullet points.');
    expect(card.querySelector('.qa-review-evidence time')?.getAttribute('datetime')).toBe('2026-11-11');
    expect(card.querySelector('.qa-review-evidence q')?.textContent).toBe('stop using bullet points please');
    // The text forms of those two are not repeated as rows; the rest stay
    // Why reads under the title; where it applies is a quiet note, not a row
    expect(card.querySelector('.proposal-card__why')?.textContent).toBe('You asked twice.');
    expect(card.querySelector('.proposal-card__scope')?.textContent).toBe(
      'Applies to: Every chat - the coaches and agents included'
    );
    expect(card.querySelectorAll('.proposal-card__row').length).toBe(0);
  });

  it('an older card without change rows keeps its text rows', () => {
    const card = renderProposalCard({ ...setup(), changes: null });

    const labels = [...card.querySelectorAll('.proposal-card__row dt')].map((dt) => dt.textContent);
    expect(labels).toEqual(['Change', 'Applies to', 'Why', 'Based on']);
  });
});

describe('proposal card', () => {
  let actions: ProposalActions;

  beforeEach(() => {
    actions = {
      approve: vi.fn(async () => proposal({ state: 'approved', chosen: 0, result: 'Reminder set - Fri 13 Nov 2026 08:00, then done.' })),
      decline: vi.fn(async () => proposal({ state: 'declined' })),
      reply: vi.fn(async () => true),
      editBlock: vi.fn(),
    };
  });

  it('renders the summary, details and one button per option', () => {
    const card = renderProposalCard(proposal());

    expect(card.querySelector('.proposal-card__summary')?.textContent).toBe('Reminder: "Call the plumber"');
    const rows = [...card.querySelectorAll('.proposal-card__row')].map((r) => r.textContent);
    expect(rows).toEqual(['WhenFri 13 Nov 2026 08:00 (Europe/Prague)', 'Endsthen done']);
    const buttons = [...card.querySelectorAll('button')].map((b) => b.textContent);
    expect(buttons).toEqual(['Set it up', 'Not now']);
  });

  it('approve calls the action and collapses to the result', async () => {
    const el = reply([proposal()]);
    initProposalCards(actions, document.getElementById('messages')!);

    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();

    expect(actions.approve).toHaveBeenCalledWith('p1', 0);
    const card = el.querySelector('.proposal-card')!;
    expect(card.classList.contains('proposal-card--resolved')).toBe(true);
    expect(card.textContent).toContain('Reminder set - Fri 13 Nov 2026 08:00, then done.');
    expect(card.querySelector('button')).toBeNull();
  });

  it('not now declines', async () => {
    const el = reply([proposal()]);
    initProposalCards(actions, document.getElementById('messages')!);

    el.querySelector<HTMLButtonElement>('[data-proposal-decline]')!.click();
    await flush();

    expect(actions.decline).toHaveBeenCalledWith('p1');
    expect(el.querySelector('.proposal-card')!.textContent).toContain('Not now');
  });

  it('failed shows the reason', () => {
    const card = renderProposalCard(proposal({ state: 'failed', result: 'That time has passed.' }));

    expect(card.classList.contains('proposal-card--failed')).toBe(true);
    expect(card.textContent).toContain('That time has passed.');
  });

  it('a 409 shows the card is no longer open', async () => {
    actions.approve = vi.fn(async () => {
      throw Object.assign(new Error('Conflict'), { status: 409 });
    });
    const el = reply([proposal()]);
    initProposalCards(actions, document.getElementById('messages')!);

    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();

    const card = el.querySelector('.proposal-card')!;
    expect(card.textContent).toContain('already answered');
    expect(card.querySelector('button')).toBeNull();
  });

  it("a 409 shows what the other device's answer did", async () => {
    const won = proposal({ state: 'approved', chosen: 0, result: 'Reminder set - Fri 8:00.' });
    actions.approve = vi.fn(async () => {
      throw Object.assign(new Error('Conflict'), { status: 409, details: { proposal: won } });
    });
    const el = reply([proposal()]);
    initProposalCards(actions, document.getElementById('messages')!);

    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();

    expect(el.querySelector('.proposal-card')!.textContent).toContain('Reminder set - Fri 8:00.');
  });

  it('a card being applied shows it, without buttons', () => {
    const card = renderProposalCard(proposal({ state: 'applying', chosen: 0 }));

    expect(card.textContent).toContain('Setting it up');
    expect(card.querySelector('button')).toBeNull();
  });

  it('a network error keeps the card answerable', async () => {
    actions.approve = vi.fn(async () => {
      throw Object.assign(new Error('offline'), { status: 0 });
    });
    const el = reply([proposal()]);
    initProposalCards(actions, document.getElementById('messages')!);

    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();

    const button = el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!;
    expect(button.disabled).toBe(false);
    expect(el.querySelector('.proposal-card__error')?.textContent).toContain('try again');
  });

  it('decorating again replaces the cards in place (no duplicates)', () => {
    const el = reply([proposal()]);
    decorateProposals(el, { id: 'm1', proposals: [proposal({ state: 'expired' })] });

    expect(el.querySelectorAll('.proposal-card')).toHaveLength(1);
    expect(el.querySelector('.proposal-card')!.textContent).toContain('Expired');
  });
});

describe('chat change card', () => {
  it('shows each item it would delete, with the trash icon', () => {
    const card = renderProposalCard(
      proposal({
        kind: 'chat_change',
        summary: 'Delete 2 items',
        details: [
          { label: 'Delete task', value: 'Buy milk' },
          { label: 'Delete event', value: 'Dentist (2026-11-12 09:00)' },
        ],
        options: [{ label: 'Delete', description: '' }],
      })
    );
    expect(card.classList).toContain('proposal-card--chat-change');
    expect([...card.querySelectorAll('dd')].map((d) => d.textContent)).toEqual([
      'Buy milk',
      'Dentist (2026-11-12 09:00)',
    ]);
    expect(card.querySelector('.proposal-card__icon svg')).not.toBeNull();
    expect(card.querySelector('[data-proposal-choice="0"]')!.textContent).toBe('Delete');
  });
});

describe('question card', () => {
  const question = (overrides: Partial<Proposal> = {}): Proposal =>
    proposal({
      kind: 'question',
      summary: 'Which dentist appointment?',
      details: [],
      options: [
        { label: 'Thursday 9:00', description: '' },
        { label: 'Friday 14:30', description: '' },
      ],
      ...overrides,
    });

  it('shows the options as equals and no Not now', () => {
    const card = renderProposalCard(question());
    const labels = [...card.querySelectorAll('button')].map((b) => b.textContent);
    expect(labels).toEqual(['Thursday 9:00', 'Friday 14:30']);
    expect(card.querySelector('.btn-primary')).toBeNull();
  });

  it('a tap sends the pick as the user\'s reply and shows it', async () => {
    const actions: ProposalActions = { approve: vi.fn(), decline: vi.fn(), editBlock: vi.fn(), reply: vi.fn(async () => true) };
    const el = reply([question()]);
    initProposalCards(actions, document.getElementById('messages')!);
    el.querySelector<HTMLButtonElement>('[data-proposal-choice="1"]')!.click();
    await flush();
    expect(actions.reply).toHaveBeenCalledWith('Friday 14:30');
    expect(actions.approve).not.toHaveBeenCalled();
    expect(document.querySelector('.proposal-card')!.textContent?.trim()).toBe('Which dentist appointment? Friday 14:30');
  });

  it('the pick shows at once, while the reply it starts is still running', () => {
    const actions: ProposalActions = { approve: vi.fn(), decline: vi.fn(), editBlock: vi.fn(), reply: vi.fn(() => new Promise<boolean>(() => {})) };
    const el = reply([question()]);
    initProposalCards(actions, document.getElementById('messages')!);
    el.querySelector<HTMLButtonElement>('[data-proposal-choice="1"]')!.click();
    expect(document.querySelector('.proposal-card')!.textContent?.trim()).toBe('Which dentist appointment? Friday 14:30');
  });

  it('a pick that could not be sent leaves the card open', async () => {
    const actions: ProposalActions = { approve: vi.fn(), decline: vi.fn(), editBlock: vi.fn(), reply: vi.fn(async () => false) };
    const el = reply([question()]);
    initProposalCards(actions, document.getElementById('messages')!);
    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();
    const back = document.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]');
    expect(back?.disabled).toBe(false);
  });

  it('a card under an older reply sends nothing (answered elsewhere meanwhile)', async () => {
    const { useStore } = await import('../../src/state/store');
    const page = { older_cursor: null, newer_cursor: null, has_older: false, has_newer: false, total_count: 2 };
    useStore.setState({ currentConversation: { id: 'c1', title: 't', model: 'm', created_at: '', updated_at: '' } });
    useStore.getState().setMessages('c1', [
      { id: 'm1', role: 'assistant', content: 'Shall I?', created_at: '' },
      { id: 'm2', role: 'assistant', content: 'Later reply', created_at: '' },
    ], page);
    const actions: ProposalActions = { approve: vi.fn(), decline: vi.fn(), editBlock: vi.fn(), reply: vi.fn(async () => true) };
    const el = reply([question()]);
    initProposalCards(actions, document.getElementById('messages')!);
    el.querySelector<HTMLButtonElement>('[data-proposal-choice="0"]')!.click();
    await flush();
    expect(actions.reply).not.toHaveBeenCalled();
    expect(el.querySelector('.proposal-card__note')!.textContent).toContain('no longer open');
    useStore.setState({ currentConversation: null });
  });

  it('answered in the chat when the user wrote their own reply', () => {
    const card = renderProposalCard(question({ state: 'expired' }));
    expect(card.textContent?.trim()).toBe('Answered in the chat - Which dentist appointment?');
  });
});

describe('a planner card', () => {
  const blocks = [
    { id: 'e1', title: 'Newsletter', start: '2026-12-17T14:15:00+01:00', minutes: 60 },
    { id: 'e2', title: 'Photos', start: '2026-12-17T16:30:00+01:00', minutes: 45 },
  ];
  const plan = (overrides: Partial<Proposal> = {}): Proposal =>
    proposal({
      kind: 'time_blocks',
      details: [
        { label: 'Thu 17 Dec, 14:15–15:15', value: 'Newsletter · due 16:00' },
        { label: 'Thu 17 Dec, 16:30–17:15', value: 'Photos · due 19:00' },
      ],
      blocks,
      ...overrides,
    });

  function openEditor(editBlock: ProposalActions['editBlock']): { el: HTMLElement; form: HTMLFormElement } {
    document.body.innerHTML = '<div id="messages"></div>';
    initProposalCards(
      { approve: vi.fn(), decline: vi.fn(), reply: vi.fn(), editBlock },
      document.getElementById('messages')!
    );
    const el = reply([plan()]);
    el.querySelector<HTMLButtonElement>('[title="Edit time for Photos"]')!.click();
    return { el, form: el.querySelector<HTMLFormElement>('form')! };
  }

  const fill = (form: HTMLFormElement, start: string, minutes: string): void => {
    const [time, length] = form.querySelectorAll('input');
    time!.value = start;
    length!.value = minutes;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
  };

  it('changes one time and shows the card the server answered with', async () => {
    const changed = plan({
      details: [{ label: 'Thu 17 Dec, 17:30–18:00', value: 'Photos · due 19:00' }],
      blocks: [{ ...blocks[1]!, start: '2026-12-17T17:30:00+01:00', minutes: 30 }],
    });
    const editBlock = vi.fn().mockResolvedValue(changed);
    const { el, form } = openEditor(editBlock);
    expect([...form.querySelectorAll('input')].map((i) => i.value)).toEqual(['16:30', '45']);
    fill(form, '17:30', '30');
    await flush();
    expect(editBlock).toHaveBeenCalledWith('p1', 'e2', '2026-12-17T17:30', 30);
    expect(el.textContent).toContain('17:30–18:00');
    expect(el.querySelector('form')).toBeNull();
  });

  it('says why a time does not fit and keeps what was typed', async () => {
    const refusal = Object.assign(new Error('“Photos” overlaps “Lunch”.'), { status: 400 });
    const { form } = openEditor(vi.fn().mockRejectedValue(refusal));
    fill(form, '12:00', '45');
    await flush();
    expect(form.querySelector('.field-error')!.textContent).toBe('“Photos” overlaps “Lunch”.');
    expect(form.querySelector('input')!.value).toBe('12:00');
  });

  it('a time changed on another device replaces the card on screen', () => {
    const { el } = openEditor(vi.fn());
    const details = [{ label: 'Thu 17 Dec, 15:00–16:00', value: 'Newsletter' }];
    decorateProposals(el, {
      id: 'm1',
      proposals: [plan({ details, blocks: [{ ...blocks[0]!, start: '2026-12-17T15:00:00+01:00' }] })],
    });
    expect(el.textContent).toContain('15:00–16:00');
  });
});
