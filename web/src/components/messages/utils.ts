/**
 * Shared utility functions for the Messages component.
 */

import { getElementById } from '../../utils/dom';
import { createLogger } from '../../utils/logger';
import { formatDayTime } from '../../utils/relative-time';
import { updateChatHeaderTitle } from '../ChatHeader';

const log = createLogger('messages');

/** When a message was sent: "09:05" today, else "Yesterday 23:30" or "Wed 10 Jun 12:00". */
export function formatMessageTime(isoString: string): string {
  const { day, time } = formatDayTime(isoString);
  return day === 'Today' ? time : `${day} ${time}`;
}

/** Update the title in the top bar. */
export function updateChatTitle(title: string): void {
  updateChatHeaderTitle(title);
}

/**
 * Update a user message's ID from a temporary ID to the real server ID.
 * This updates the message element and all nested elements that reference the message ID
 * (images, documents, etc.) so that clicking on them fetches from the correct API endpoint.
 *
 * @param tempId - The temporary ID (e.g., "temp-1234567890")
 * @param realId - The real server ID returned after saving the message
 */
export function updateUserMessageId(tempId: string, realId: string): void {
  const messagesContainer = getElementById('messages');
  if (!messagesContainer) return;

  // Check if element with real ID already exists (idempotent - already updated)
  const existingEl = messagesContainer.querySelector<HTMLDivElement>(
    `.message.user[data-message-id="${realId}"]`
  );
  if (existingEl) {
    // Already updated, nothing to do
    return;
  }

  // Find the message element with the temp ID
  const messageEl = messagesContainer.querySelector<HTMLDivElement>(
    `.message.user[data-message-id="${tempId}"]`
  );
  if (!messageEl) {
    log.warn('Couldn’t find user message to update ID', { tempId, realId });
    return;
  }

  // Update the message element itself
  messageEl.dataset.messageId = realId;

  // Update all images that reference this message and enable lightbox
  const images = messageEl.querySelectorAll<HTMLImageElement>(
    `img[data-message-id="${tempId}"]`
  );
  images.forEach((img) => {
    img.dataset.messageId = realId;
    // Remove pending state - lightbox now works
    delete img.dataset.pending;
  });

  // Update all document links and buttons that reference this message
  const docElements = messageEl.querySelectorAll<HTMLElement>(
    `[data-message-id="${tempId}"]`
  );
  docElements.forEach((el) => {
    el.dataset.messageId = realId;
  });

  log.debug('Updated user message ID', { tempId, realId, imageCount: images.length });
}
