/** Which column a wide table's button brings next. */
import { describe, expect, it } from 'vitest';
import { nextHiddenColumn } from '@/components/messages/wide-blocks';

const SPANS = [[0, 80], [80, 200], [200, 320], [320, 440]] as const;

describe('nextHiddenColumn', () => {
  it('nothing hidden, no button', () => {
    expect(nextHiddenColumn(SPANS, 0, 440, 80)).toBeNull();
  });

  it('the first one cut off on the right', () => {
    expect(nextHiddenColumn(SPANS, 0, 300, 80)).toEqual({ column: 2, direction: 'right' });
    expect(nextHiddenColumn(SPANS, 20, 300, 80)).toEqual({ column: 3, direction: 'right' });
  });

  it('at the end, back to the first one behind the pinned column', () => {
    expect(nextHiddenColumn(SPANS, 140, 300, 80)).toEqual({ column: 1, direction: 'left' });
  });

  it('half a pixel is not a hidden column', () => {
    expect(nextHiddenColumn(SPANS, 0, 439.5, 80)).toBeNull();
  });
});
