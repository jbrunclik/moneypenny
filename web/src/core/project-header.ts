/**
 * The project page's bar: the project's name (the owner renames it in place),
 * who can see it, how many chats are in it, Share for the owner and the rest
 * in the More menu.
 */
import { showActionSheet, type SheetAction } from '../components/ActionSheet';
import { renderChatHeader } from '../components/ChatHeader';
import { startInlineRename } from '../components/inline-rename';
import { membersText } from '../components/project-glyph';
import { projectMeta } from '../components/ProjectPage';
import { MOBILE_BREAKPOINT_PX } from '../config';
import { useStore } from '../state/store';
import type { Project } from '../types/api';
import { createElement } from '../utils/dom';
import { DELETE_ICON, EDIT_ICON, FOLDER_ICON, LOGOUT_ICON, MORE_ICON, USERS_ICON, createIconButton, createIconElement } from '../utils/icons';

export interface ProjectHeaderActions {
  onRename: (name: string) => void;
  onShare: () => void;
  onDelete: () => void;
  onLeave: () => void;
}

/** `shareShown`: the bar has its own Share button (not on phones). */
function menuActions(project: Project, actions: ProjectHeaderActions, shareShown: boolean): SheetAction[] {
  if (!project.is_owner) return [{ label: 'Leave project', icon: LOGOUT_ICON, danger: true, onSelect: actions.onLeave }];
  const rename = (): void => {
    const title = document.querySelector<HTMLElement>('.chat-header-title');
    if (title) startInlineRename(title, actions.onRename);
  };
  return [
    ...(shareShown ? [] : [{ label: 'Share', icon: USERS_ICON, onSelect: actions.onShare }]),
    { label: 'Rename', icon: EDIT_ICON, onSelect: rename },
    { label: 'Delete project', icon: DELETE_ICON, danger: true, startsGroup: true, onSelect: actions.onDelete },
  ];
}

export function renderProjectHeader(project: Project, chatTotal: number, actions: ProjectHeaderActions): void {
  const more = createIconButton(
    { type: 'button', class: 'btn-icon chat-header-more', title: 'More', 'aria-label': 'More project actions', 'aria-haspopup': 'menu' },
    MORE_ICON
  );
  more.addEventListener('click', () => {
    // The name as it is now: a rename in place doesn't re-render the bar
    const name = useStore.getState().projects.find((p) => p.id === project.id)?.name ?? project.name;
    showActionSheet(name, menuActions(project, actions, window.innerWidth > MOBILE_BREAKPOINT_PX), { anchor: more });
  });
  const share = createElement('button', { type: 'button', class: 'btn btn-secondary btn-sm project-share' }, [
    createIconElement('project-share-icon', USERS_ICON),
    'Share',
  ]);
  share.addEventListener('click', actions.onShare);
  renderChatHeader({
    title: project.name,
    iconHtml: FOLDER_ICON,
    extraClass: 'chat-header--project',
    meta: projectMeta(project, membersText(project, useStore.getState().user?.id), chatTotal),
    renameNoun: 'project',
    ...(project.is_owner ? { onRenameCommit: actions.onRename } : {}),
    actions: project.is_owner ? [share, more] : [more],
  });
}

/** The chat count, when chats join or leave while the page is open. */
export function updateProjectChatCount(project: Project, chatTotal: number): void {
  document
    .querySelector('.chat-header .project-meta')
    ?.replaceWith(projectMeta(project, membersText(project, useStore.getState().user?.id), chatTotal));
}
