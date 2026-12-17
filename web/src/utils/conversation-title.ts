import { DEFAULT_CONVERSATION_TITLE, type Conversation } from '../types/api';
import { areChatTitlesHidden } from './preferences';

/** A chat's name as shown: one still carrying the stored default (or none) is a "New chat". */
export function shownTitle(title: string | undefined): string {
  return title && title !== DEFAULT_CONVERSATION_TITLE ? title : 'New chat';
}

type Named = Pick<Conversation, 'title' | 'is_agent' | 'is_whats_new'>;

/**
 * A chat's name where others may see the screen (sidebar, header, window,
 * menus, notices): a generic one while this device hides chat titles. Agents
 * and What's new keep theirs: they name a job, not what was talked about.
 */
export function chatName(conv: Named | undefined): string {
  const name = shownTitle(conv?.title);
  return conv && name === conv.title && !conv.is_agent && !conv.is_whats_new && areChatTitlesHidden() ? 'Chat' : name;
}

const QUOTED_TITLE_CHARS = 40;

/** A chat's name in quotes for a notice about it, shortened to fit one. */
export function quotedName(conv: Named | undefined): string {
  const shown = chatName(conv);
  return `“${shown.length > QUOTED_TITLE_CHARS ? `${shown.slice(0, QUOTED_TITLE_CHARS).trimEnd()}…` : shown}”`;
}
