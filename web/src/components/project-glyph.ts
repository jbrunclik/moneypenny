/**
 * The project's mark and members line, shared by the project page's hero and
 * the new-chat screen inside a project so the two read as one place.
 */
import { createIconElement, FOLDER_ICON } from '../utils/icons';
import type { Project } from '../types/api';

/** The folder on the brand gradient: 'lg' for the page's hero, 'sm' for the new-chat screen. */
export function createProjectGlyph(size: 'sm' | 'lg'): HTMLElement {
  return createIconElement(`project-glyph project-glyph--${size}`, FOLDER_ICON);
}

/** "Only you", or "Shared with" the other members (the caller left out). */
export function membersText(project: Project, selfId: string | undefined): string {
  if (!project.shared) return 'Only you';
  const others = project.member_names.filter((_, i) => project.member_ids[i] !== selfId);
  return `Shared with ${others.join(', ')}`;
}
