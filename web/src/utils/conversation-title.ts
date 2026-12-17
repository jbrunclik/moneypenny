import { DEFAULT_CONVERSATION_TITLE } from '../types/api';

/** A chat's name as shown: one still carrying the stored default (or none) is a "New chat". */
export function shownTitle(title: string | undefined): string {
  return title && title !== DEFAULT_CONVERSATION_TITLE ? title : 'New chat';
}

const QUOTED_TITLE_CHARS = 40;

/** A chat's name in quotes for a notice about it, shortened to fit one. */
export function quotedTitle(title: string | undefined): string {
  const shown = shownTitle(title);
  return `“${shown.length > QUOTED_TITLE_CHARS ? `${shown.slice(0, QUOTED_TITLE_CHARS).trimEnd()}…` : shown}”`;
}
