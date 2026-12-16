import { DEFAULT_CONVERSATION_TITLE } from '../types/api';

/** A chat's name as shown: one still carrying the stored default (or none) is a "New chat". */
export function shownTitle(title: string | undefined): string {
  return title && title !== DEFAULT_CONVERSATION_TITLE ? title : 'New chat';
}
