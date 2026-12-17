/**
 * The live thinking line (Oct 2026 review): while a reply is being worked
 * on, the indicator is ONE line - the current step, and for thinking only
 * its latest heading. The full trace streamed in, filled the screen and
 * pushed the answer out of view. Tap expands it; the answer starting
 * collapses it to the finished summary.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  addThinkingToTrace,
  addToolStartToTrace,
  collapseThinkingIndicator,
  createThinkingIndicator,
  createThinkingState,
  finalizeThinkingIndicator,
  latestThoughtHeading,
  markToolCompletedInTrace,
  updateThinkingIndicator,
} from '../../src/components/ThinkingIndicator';
import type { ThinkingState } from '../../src/types/api';

const THOUGHTS =
  "**Understanding the User's Intent**\n\nI'm now focusing on the Sage.\n\n" +
  '**Reframing the User\'s Needs**\n\nI now suggest single-dosing for the grinder.';

describe('latestThoughtHeading', () => {
  it('is the last bold heading line', () => {
    expect(latestThoughtHeading(THOUGHTS)).toBe("Reframing the User's Needs");
  });

  it('takes a markdown heading too', () => {
    expect(latestThoughtHeading('## Checking the weather\n\nLooking it up')).toBe('Checking the weather');
  });

  it('falls back to the last line, shortened, without markdown', () => {
    const heading = latestThoughtHeading(`First line\n\nThe *latest* line is ${'very '.repeat(30)}long`);
    expect(heading.startsWith('The latest line is very')).toBe(true);
    expect(heading.length).toBeLessThanOrEqual(81);
  });

  it('is empty for no text', () => {
    expect(latestThoughtHeading('')).toBe('');
  });
});

describe('the live line', () => {
  let indicator: HTMLElement;
  let state: ThinkingState;
  const line = (): string => [...indicator.querySelectorAll('.thinking-line > *')].map((el) => el.textContent).filter(Boolean).join(' ');
  const toggle = (): HTMLButtonElement => indicator.querySelector<HTMLButtonElement>('.thinking-toggle')!;
  const details = (): HTMLElement => indicator.querySelector<HTMLElement>('.thinking-details')!;

  beforeEach(() => {
    indicator = createThinkingIndicator();
    document.body.replaceChildren(indicator);
    state = createThinkingState();
  });

  it('is the thinking with its latest heading', () => {
    addThinkingToTrace(state, THOUGHTS);
    updateThinkingIndicator(indicator, state);
    expect(line()).toBe("Thinking Reframing the User's Needs");
    expect(indicator.querySelector('.thinking-light')).not.toBeNull();
  });

  it('is the running tool, and the last tool once it is done', () => {
    addThinkingToTrace(state, THOUGHTS);
    addToolStartToTrace(state, 'web_search', 'sage barista touch');
    updateThinkingIndicator(indicator, state);
    expect(line()).toContain('sage barista touch');
    markToolCompletedInTrace(state, 'web_search');
    updateThinkingIndicator(indicator, state);
    expect(line()).toContain('sage barista touch');
    expect(indicator.querySelector('.thinking-light')).toBeNull();
  });

  it('opens and closes only by the reader, the same button all along', () => {
    addThinkingToTrace(state, THOUGHTS);
    updateThinkingIndicator(indicator, state);
    const button = toggle();
    expect(details().hidden).toBe(true);
    button.click();
    expect(details().hidden).toBe(false);
    expect(details().textContent).toContain('single-dosing');

    addThinkingToTrace(state, `${THOUGHTS}\n\nAnd more.`);
    updateThinkingIndicator(indicator, state);
    expect(toggle()).toBe(button); // a press is never lost to an update
    expect(details().hidden).toBe(false);
    expect(details().textContent).toContain('And more.');

    button.click();
    expect(details().hidden).toBe(true);
  });

  it('the answer starting turns it into the summary; a later round makes it live again', () => {
    addThinkingToTrace(state, THOUGHTS);
    updateThinkingIndicator(indicator, state);
    const button = toggle();
    collapseThinkingIndicator(indicator, state);
    expect(line()).toBe('Thought');
    expect(details().hidden).toBe(true);

    addToolStartToTrace(state, 'web_search', 'second round');
    updateThinkingIndicator(indicator, state);
    expect(toggle()).toBe(button);
    expect(line()).toContain('second round');
    expect(indicator.classList.contains('finalized')).toBe(false);
  });

  it('opened while live stays open when the answer starts', () => {
    addThinkingToTrace(state, THOUGHTS);
    updateThinkingIndicator(indicator, state);
    toggle().click();
    collapseThinkingIndicator(indicator, state);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(details().hidden).toBe(false);
  });

  it('hides (not removes) an empty trace, so a later round can still show', () => {
    state.isThinking = false;
    collapseThinkingIndicator(indicator, state);
    expect(indicator.isConnected).toBe(true);
    expect(indicator.hidden).toBe(true);
    addToolStartToTrace(state, 'web_search', 'next round');
    updateThinkingIndicator(indicator, state);
    expect(indicator.hidden).toBe(false);
    expect(line()).toContain('next round');
  });
});

describe('the opened details', () => {
  function finished(build: (state: ThinkingState) => void): HTMLElement {
    const indicator = createThinkingIndicator();
    document.body.replaceChildren(indicator);
    const state = createThinkingState();
    build(state);
    finalizeThinkingIndicator(indicator, state);
    indicator.querySelector<HTMLButtonElement>('.thinking-toggle')!.click();
    return indicator;
  }
  const search = (state: ThinkingState, detail: string): void => {
    addToolStartToTrace(state, 'web_search', detail, { label: 'Searching', label_past: 'Searched', icon: 'search' });
    markToolCompletedInTrace(state, 'web_search');
  };
  const button = (el: HTMLElement, name: string): HTMLButtonElement =>
    [...el.querySelectorAll('button')].find((b) => b.textContent === name && !b.hidden)!;

  it('lists the steps, then the thinking once', () => {
    const el = finished((state) => {
      addThinkingToTrace(state, THOUGHTS);
      search(state, 'sage grinder');
    });
    const children = [...el.querySelectorAll('.thinking-step, .thinking-thought')];
    expect(children.map((c) => c.className)).toEqual(['thinking-step', 'thinking-thought']);
    expect(el.querySelector('.thinking-details')!.textContent!.match(/Reframing the User's Needs/g)).toHaveLength(1);
    expect(el.querySelector('.thinking-checkmark')).toBeNull(); // all are done: ticks say nothing
  });

  it('shows four steps and the rest on request', () => {
    const el = finished((state) => Array.from({ length: 7 }, (_, i) => search(state, `query ${i}`)));
    expect(el.querySelectorAll('.thinking-step')).toHaveLength(4);
    button(el, 'Show 3 more steps').click();
    expect(el.querySelectorAll('.thinking-step')).toHaveLength(7);
    button(el, 'Show fewer steps').click();
    expect(el.querySelectorAll('.thinking-step')).toHaveLength(4);
  });

  it('web addresses are links by site and path, whatever else is said', () => {
    const el = finished((state) => search(state, 'https://www.example.cz/recenze/test/?utm=1, then javascript:alert(1) <b>'));
    const links = [...el.querySelectorAll<HTMLAnchorElement>('.thinking-step a')];
    expect(links.map((a) => [a.textContent, a.href])).toEqual([['example.cz/recenze/test', 'https://www.example.cz/recenze/test/?utm=1']]);
    expect(el.querySelector('.thinking-step b')).toBeNull();
  });

  it('Close details closes it and gives the focus back to the line', () => {
    const el = finished((state) => search(state, 'x'));
    button(el, 'Close details').click();
    expect(el.querySelector<HTMLElement>('.thinking-details')!.hidden).toBe(true);
    expect(document.activeElement).toBe(el.querySelector('.thinking-toggle'));
  });
});
