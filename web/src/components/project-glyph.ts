/**
 * The project's mark and members line, shared by the project page's bar and
 * the new-chat screen inside a project so the two read as one place.
 */
import { createIconElement, FOLDER_ICON } from '../utils/icons';
import type { Project } from '../types/api';

export function createProjectGlyph(): HTMLElement {
  return createIconElement('project-glyph', FOLDER_ICON);
}

/** "Only you", or "Shared with" the other members (the caller left out). */
export function membersText(project: Project, selfId: string | undefined): string {
  if (!project.shared) return 'Only you';
  const others = project.member_names.filter((_, i) => project.member_ids[i] !== selfId);
  return `Shared with ${others.join(', ')}`;
}
