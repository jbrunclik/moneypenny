import { describe, expect, it } from 'vitest';
import { decorateGrounding, footerText, showGroundingChecking } from '@/components/messages/grounding';
import type { ClaimAnnotation } from '@/types/api';

const anns = (...verdicts: ClaimAnnotation['verdict'][]): ClaimAnnotation[] =>
  verdicts.map((verdict, i) => ({ type: 'claim', verdict, quote: `q${i}`, prefix: '' }));

function bubble(text: string): HTMLElement {
  const el = document.createElement('div');
  el.className = 'message assistant';
  el.innerHTML = `<div class="message-content-wrapper"><div class="message-content"><p>${text}</p></div></div>`;
  return el;
}

describe('footerText', () => {
  it('counts the sources, then each kind of claim, problems first', () => {
    const text = footerText(anns('supported', 'supported', 'not_found', 'contradicted'), { checked: true, source_count: 3 });
    expect(text).toBe('3 sources · 1 conflict · 1 unverified · 2 supported');
  });

  it('omits zero parts', () => {
    expect(footerText(anns('supported', 'not_found'), { checked: true, source_count: 1 })).toBe(
      '1 source · 1 unverified · 1 supported'
    );
  });

  it('uses singular English for one contradicted claim', () => {
    expect(footerText(anns('contradicted'), { checked: true, source_count: 1 })).toBe(
      '1 source · 1 conflict'
    );
  });

  it('legacy footer counts claims that were not anchored', () => {
    expect(footerText(anns('not_found', 'not_found', 'not_found'), { checked: true, legacy: true })).toBe('3 unverified');
  });
});

describe('decorateGrounding', () => {
  it('adds a footer after the content and is a button only with problems', () => {
    const el = bubble('q0 and q1');
    decorateGrounding(el, { annotations: anns('supported', 'not_found'), grounding: { checked: true, source_count: 1 } });
    const footer = el.querySelector('.message-content + .grounding-footer')!;
    expect(footer.getAttribute('role')).toBe('button');

    const clean = bubble('q0');
    decorateGrounding(clean, { annotations: anns('supported'), grounding: { checked: true, source_count: 1 } });
    expect(clean.querySelector('.grounding-footer')!.getAttribute('role')).toBeNull();
  });

  it('addMessageToUI decorates server messages with English text for a Czech reply', async () => {
    const { addMessageToUI } = await import('@/components/messages');
    const container = document.createElement('div');
    container.id = 'messages';
    document.body.appendChild(container);
    addMessageToUI(
      {
        id: 'm1',
        role: 'assistant',
        content: 'PřepiServis vyřídí přepis.',
        created_at: '2026-10-03T08:00:00',
        language: 'cs',
        annotations: [{ type: 'claim', verdict: 'not_found', quote: 'PřepiServis', prefix: '' }],
        grounding: { checked: true, legacy: true },
      },
      container
    );
    expect(container.querySelector('.claim')!.textContent).toBe('PřepiServis');
    expect(container.querySelector('.grounding-footer')!.textContent!.trim()).toBe('1 unverified');
  });

  it('says so, quietly, when the check could not run', () => {
    const el = bubble('q0');
    showGroundingChecking(el);
    decorateGrounding(el, { grounding: { checked: false } });
    const footers = el.querySelectorAll('.grounding-footer');
    expect([...footers].map((f) => f.textContent)).toEqual(["Couldn't check this against the sources"]);
    expect(el.querySelector('.grounding-footer--checking, .grounding-footer[role="button"]')).toBeNull();
    expect(el.querySelector('.grounding-footer-icon')).toBeNull();
  });

  it('replaces the checking state and does nothing without annotations', () => {
    const el = bubble('q0');
    showGroundingChecking(el);
    expect(el.querySelector('.grounding-footer--checking')!.textContent).toBe('Checking against sources…');
    decorateGrounding(el, { annotations: [] });
    expect(el.querySelector('.grounding-footer')).toBeNull();
  });
});
