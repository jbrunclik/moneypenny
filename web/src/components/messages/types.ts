/**
 * Types and interfaces for the Messages component modules.
 */

import type { ThinkingState } from '../../types/api';

/**
 * Options for rendering messages
 */
export interface RenderMessagesOptions {
  /** An empty list shows the welcome (default); false when a send's message is on its way */
  welcome?: boolean;

  /**
   * If true, skip the automatic scroll-to-bottom after rendering.
   * Useful when the caller wants to scroll to a specific message (e.g., search navigation).
   */
  skipScrollToBottom?: boolean;

  /**
   * Override for pending approval state from the server.
   * If provided, this takes precedence over the message content check.
   * This ensures the input is blocked even if the client's message parsing
   * doesn't detect a pending approval (e.g., race conditions).
   */
}

/**
 * Streaming message context - holds state for the current streaming message
 */
export interface StreamingMessageContext {
  element: HTMLElement;
  thinkingIndicator: HTMLElement;
  thinkingState: ThinkingState;
  /** Whether to auto-scroll during streaming - dynamically updated based on user scroll */
  shouldAutoScroll: boolean;
  /** Scroll listener cleanup function */
  scrollListenerCleanup: (() => void) | null;
  /** Conversation ID this streaming context belongs to */
  conversationId: string;
  /**
   * Answer text has started (not just thinking / tool use). Until then the
   * scroll button never becomes the "New messages" pill: a long thinking
   * trace growing past the screen isn't new content, and following it only
   * to have it collapse when the answer starts left the reader mid-page.
   */
  hasReplyText: boolean;
}
