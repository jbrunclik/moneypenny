/**
 * A streaming reply grew: the scroll session keeps a reader who follows at
 * the end, and the jump button pulses for one who doesn't.
 */
import { getElementById, isScrolledToBottom } from '../../utils/dom';
import { scrollOwner } from '../../utils/scroll-owner';
import { checkScrollButtonVisibility, setStreamingPausedIndicator } from '../ScrollToBottom';
import { SCROLL_BUTTON_SHOW_THRESHOLD_PX } from '../../config';
import { getStreamingContext } from './streaming-context';

export function autoScrollForStreaming(): void {
  const context = getStreamingContext();
  const list = getElementById('messages');
  if (!context || !list) return;

  const owner = scrollOwner(list);
  owner?.reconcile();
  if (owner?.isFollowing()) {
    setStreamingPausedIndicator(false);
    return;
  }
  // Not following: once the ANSWER runs past the screen, the scroll button
  // pulses - more of this reply is below (see hasReplyText)
  if (context.hasReplyText && !isScrolledToBottom(list, SCROLL_BUTTON_SHOW_THRESHOLD_PX)) {
    setStreamingPausedIndicator(true);
    checkScrollButtonVisibility();
  }
}
