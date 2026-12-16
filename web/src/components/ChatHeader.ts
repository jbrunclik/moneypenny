/**
 * Shared conversation header: title (inline-renameable), optional back
 * button/emoji for program variants, cost chip, action buttons.
 *
 * One floating bar for every screen size (the #chat-header element in the app
 * shell). Pages that bring their own heading render no conversation header:
 * the bar is then hidden on desktop, while phones keep it with the plain page
 * title, because it also holds the menu and the quick navigation there.
 */
import { shownTitle } from '../utils/conversation-title';
import { startInlineRename } from './inline-rename';
import { createElement, getElementById } from '../utils/dom';
import { CHAT_HEADER_BACK_ICON, FOLDER_ICON, setIcon, type IconHtml } from '../utils/icons';

export interface ChatHeaderOptions {
  title: string;
  extraClass?: string;
  emoji?: string;
  /** Trusted icon markup (from utils/icons) rendered before the title. */
  iconHtml?: IconHtml;
  onBack?: () => void;
  onRenameCommit?: (title: string) => void;
  /** What is renamed, for its tooltip (default: conversation) */
  renameNoun?: string;
  /** A line under the title: the header is then taller, a page's own identity */
  meta?: HTMLElement;
  /** Links to the page's sections (a second row on phones) */
  tabs?: HTMLElement;
  actions?: HTMLElement[];
  /** The project the chat is filed under: a link to its page before the title */
  project?: { name: string; href: string } | undefined;
}

/** The bar has no conversation header: hidden on desktop, title only on phones. */
const PAGE_CLASS = 'chat-header--page';

/** The chips, each filled by its own indicator and hidden while it has nothing. */
const CHIPS = [
  ['conversation-schedules', 'chat-header-schedules'],
  ['conversation-facts', 'chat-header-facts'],
  ['conversation-compaction', 'chat-header-compaction'],
] as const;

function getHeaderEl(): HTMLElement | null {
  return document.getElementById('chat-header');
}

/** The chip already on screen, so a re-render (pinning, say) keeps what it shows. */
function chip(id: string, className: string): HTMLElement {
  return getElementById<HTMLElement>(id) ?? createElement('button', { id, type: 'button', class: `${className} hidden` });
}

export function createChatHeader(opts: ChatHeaderOptions): HTMLElement {
  const header = document.createElement('div');
  header.className = 'chat-header-inner';

  if (opts.onBack) {
    const back = document.createElement('button');
    back.className = 'btn-icon chat-header-back';
    back.setAttribute('aria-label', 'Back');
    setIcon(back, CHAT_HEADER_BACK_ICON);
    back.addEventListener('click', opts.onBack);
    header.appendChild(back);
  }

  if (opts.emoji) {
    const emoji = document.createElement('span');
    emoji.className = 'chat-header-emoji';
    emoji.textContent = opts.emoji;
    header.appendChild(emoji);
  } else if (opts.iconHtml) {
    const icon = document.createElement('span');
    icon.className = 'chat-header-icon';
    setIcon(icon, opts.iconHtml);
    header.appendChild(icon);
  }

  if (opts.project) {
    const link = document.createElement('a');
    link.className = 'chat-header-project';
    link.href = opts.project.href;
    link.title = `Open the project ${opts.project.name}`;
    const icon = document.createElement('span');
    icon.className = 'chat-header-project-icon';
    setIcon(icon, FOLDER_ICON);
    const name = document.createElement('span');
    name.textContent = opts.project.name;
    link.append(icon, name);
    header.appendChild(link);
  }

  const title = document.createElement('h2');
  title.id = 'current-chat-title';
  title.className = 'chat-header-title';
  title.textContent = shownTitle(opts.title);
  title.title = shownTitle(opts.title);
  if (opts.onRenameCommit) {
    const commit = opts.onRenameCommit;
    const noun = opts.renameNoun ?? 'conversation';
    title.classList.add('renameable');
    title.title = `Rename ${noun}`;
    // Expose the rename affordance to keyboard + assistive tech (it was
    // mouse-only): a focusable button that also responds to Enter/Space.
    title.setAttribute('role', 'button');
    title.setAttribute('tabindex', '0');
    title.setAttribute('aria-label', `Rename ${noun}: ${shownTitle(opts.title)}`);
    title.addEventListener('click', () => startInlineRename(title, commit));
    title.addEventListener('keydown', (e) => {
      // Only act on the title itself - ignore keys bubbling up from the inline
      // rename <input> (its own Enter handler already commits + removes it;
      // re-triggering here would immediately re-open an empty rename).
      if (e.target !== title) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        startInlineRename(title, commit);
      }
    });
  }
  header.appendChild(opts.meta ? createElement('div', { class: 'chat-header-identity' }, [title, opts.meta]) : title);

  for (const [id, className] of CHIPS) header.appendChild(chip(id, className));

  for (const action of opts.actions ?? []) {
    header.appendChild(action);
  }
  if (opts.tabs) header.appendChild(opts.tabs);
  return header;
}

export function renderChatHeader(opts: ChatHeaderOptions | null): void {
  const el = getHeaderEl();
  const content = el?.querySelector<HTMLElement>('.chat-header-content');
  if (!el || !content) return;
  // A page's title was set just before (updateChatTitle): keep it
  const title = opts?.title ?? content.querySelector('.chat-header-title')?.textContent ?? '';
  el.className = 'chat-header';
  el.classList.toggle(PAGE_CLASS, !opts);
  if (opts?.extraClass) el.classList.add(opts.extraClass);
  content.replaceChildren(createChatHeader(opts ?? { title }));
}

export function updateChatHeaderTitle(title: string): void {
  const el = getHeaderEl()?.querySelector<HTMLElement>('.chat-header-title');
  if (!el || el.querySelector('input')) return;
  el.textContent = shownTitle(title);
  if (!el.classList.contains('renameable')) el.title = shownTitle(title);
}
