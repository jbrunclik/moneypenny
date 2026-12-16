/**
 * Grounding footer/sheet copy: counts and singular/plural forms.
 */
import { describe, it, expect } from 'vitest';
import { groundingStrings } from '@/components/messages/grounding-strings';

const t = groundingStrings();

describe('grounding strings', () => {
  it('pluralizes conflicts and sources', () => {
    expect(t.contradicted(1)).toBe('1 conflict');
    expect(t.contradicted(2)).toBe('2 conflicts');
    expect(t.sources(1)).toBe('1 source');
    expect(t.sources(4)).toBe('4 sources');
  });

  it('pluralizes pages in the sheet meta line', () => {
    expect(t.sheetMeta(1, 3, 4)).toBe('Compared with 1 page · 3 of 4 claims supported');
    expect(t.sheetMeta(5, 0, 2)).toBe('Compared with 5 pages · 0 of 2 claims supported');
  });

  it('formats the counters', () => {
    expect(t.supported(3)).toBe('3 supported');
    expect(t.unsourced(2)).toBe('2 unverified');
    expect(t.partial(1)).toBe('1 partly supported');
    expect(t.sourceNumber(4)).toBe('Source 4');
  });

  it('quotes the claim in the look-up message', () => {
    expect(t.lookUpMessage('Prague has 1.4M people')).toBe('Look up and verify: Prague has 1.4M people');
  });

  it('has a label for every verdict and a heading for every non-supported one', () => {
    expect(Object.keys(t.verdictLabels).sort()).toEqual(['contradicted', 'not_found', 'partial', 'supported']);
    expect(Object.keys(t.headings).sort()).toEqual(['contradicted', 'not_found', 'partial']);
  });
});
