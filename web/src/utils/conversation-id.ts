/**
 * Conversation ids. A conversation created in this tab has a client-side
 * `temp-` id until the server saves it and assigns the real one.
 */

/** Whether a conversation ID is temporary (not yet saved to the DB). */
export function isTempConversation(convId: string | undefined): boolean {
  return convId?.startsWith('temp-') ?? false;
}

/**
 * The placeholder a screen makes current while its chat loads
 * (`planner-loading`, `sports-loading`, `language-loading`): no chat yet,
 * so nothing may be sent to it - nor to the chat shown before.
 */
export function isLoadingPlaceholder(convId: string | undefined): boolean {
  return convId?.endsWith('-loading') ?? false;
}

/**
 * The composer draft slot of a project's page: text typed there before any
 * chat exists (drafts are keyed by conversation id; this key never is one).
 */
export function projectDraftKey(projectId: string): string {
  return `project:${projectId}`;
}

/**
 * Whether a saved chat can be filed under a project: an ordinary chat, not
 * What's new, an agent's or an anonymous one (the server's ELIGIBLE_CHAT_SQL;
 * Sports, Language and planning chats never reach the chat list).
 */
export function canJoinProject(
  conv: { id: string; is_whats_new?: boolean | null; is_agent?: boolean },
  anonymous: boolean,
): boolean {
  return !isTempConversation(conv.id) && !conv.is_whats_new && !conv.is_agent && !anonymous;
}
