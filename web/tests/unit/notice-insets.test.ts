/**
 * The room the thread keeps for notices that stay up: the spend banner under
 * the header (top) and lasting toasts above the composer (bottom: offline,
 * the update notice), each plus a gap, so neither covers a chat's first or
 * last lines.
 */
import { describe, expect, it } from 'vitest';
import { NOTICE_GAP_PX, noticeInsets } from '@/core/notice-insets';

describe('noticeInsets', () => {
  it('keeps nothing with no notices up', () => {
    expect(noticeInsets({ bannerHeight: 0, toastsBottom: 0, lastingTops: [] })).toEqual({ top: 0, bottom: 0 });
  });

  it('keeps the banner height and a gap at the top', () => {
    expect(noticeInsets({ bannerHeight: 52, toastsBottom: 0, lastingTops: [] })).toEqual({
      top: 52 + NOTICE_GAP_PX,
      bottom: 0,
    });
  });

  it('keeps from the highest lasting toast down to the stack bottom, and a gap', () => {
    expect(noticeInsets({ bannerHeight: 0, toastsBottom: 700, lastingTops: [640, 590] })).toEqual({
      top: 0,
      bottom: 700 - 590 + NOTICE_GAP_PX,
    });
  });
});
