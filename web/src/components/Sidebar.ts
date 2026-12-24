import { createElement, getElementById } from "../utils/dom";
import { isProjectsFolded, setProjectsFolded } from "../utils/preferences";
import {
  CHEVRON_DOWN_ICON,
  FOLDER_ICON,
  PLUS_ICON,
  createIconButton,
  createIconElement,
} from "../utils/icons";
import { conversations as conversationsApi } from "../api/conversations";
import { useStore } from "../state/store";
import { isTempConversation } from "../utils/conversation-id";
import type { Conversation, Project } from "../types/api";
import { createLogger } from "../utils/logger";
import { getSyncManager } from "../sync/SyncManager";
import { isSearchResultsVisible, renderSearchResults } from "./SearchResults";
import { loadMoreTrashedConversations, renderTrashEntry, renderTrashView } from "./TrashView";
import { watchListEnd } from "./sidebar-infinite-scroll";
import { holdRenderWhilePressed, watchListPresses } from "./sidebar-press-hold";
import {
  CONVERSATION_ITEM_HEIGHT_PX,
  CONVERSATIONS_MIN_PAGE_SIZE,
  VIEWPORT_BUFFER_MULTIPLIER,
  SIDEBAR_TIME_REFRESH_INTERVAL_MS,
} from "../config";
import { listNotice } from "./FolderView";
import { placesNav } from "./SidebarNav";
import {
  conversationItem,
  ensureListTabStop,
  groupLabel,
  loadMoreDots,
  recencyRows,
} from "./SidebarRows";
import {
  loadMoreArchivedConversations,
  renderArchiveEntry,
  renderArchiveView,
} from "./ArchiveView";

const log = createLogger("sidebar");

const el = createElement;

/**
 * Calculate optimal page size based on container height
 */
function calculatePageSize(containerHeight: number): number {
  const itemsNeeded = Math.ceil(containerHeight / CONVERSATION_ITEM_HEIGHT_PX);
  const withBuffer = Math.ceil(itemsNeeded * VIEWPORT_BUFFER_MULTIPLIER);
  return Math.max(CONVERSATIONS_MIN_PAGE_SIZE, withBuffer);
}

/**
 * Check if the archive view is currently visible.
 */
function isArchiveViewVisible(): boolean {
  return useStore.getState().isArchiveView;
}

// A detached copy of the list last written to the conversations container:
// callers re-render on every sync poll even when nothing changed - an equal
// newly built list lets the no-op case skip the DOM write entirely. The
// first-child anchor detects when ANY other renderer (search results,
// archive, tests rebuilding the DOM) has since written to the shared
// container, forcing a real render.
// UI-local (F2): a render cache to skip no-op DOM writes
let lastRenderedList: DocumentFragment | null = null;
let lastRenderedFirstChild: Element | null = null;

/**
 * Search results, the archive or the trash take the list's place when
 * active. Returns whether one of them rendered.
 */
function renderAlternateList(container: HTMLDivElement): boolean {
  if (isSearchResultsVisible()) {
    renderSearchResults();
    return true;
  }
  if (isArchiveViewVisible()) {
    renderArchiveView(container, renderConversationsList);
    return true;
  }
  if (useStore.getState().isTrashView) {
    renderTrashView(container);
    return true;
  }
  return false;
}

/** A project row: name, a shared marker, an unread dot (any of the user's chats in it). */
function projectItem(
  project: Project,
  isActive: boolean,
  conversations: Conversation[],
): HTMLElement {
  const unread =
    project.unread_count > 0 ||
    conversations.some((c) => c.project_id === project.id && (c.unreadCount ?? 0) > 0);
  return el(
    "div",
    {
      class: `project-item ${isActive ? "active" : ""}`,
      "data-project-id": project.id,
      role: "button",
      tabindex: "0",
      title: project.name,
    },
    [
      createIconElement("project-item-icon", FOLDER_ICON),
      el("span", { class: "project-item-name" }, [project.name]),
      project.shared &&
        el(
          "span",
          { class: "project-item-shared", title: `Shared: ${project.member_names.join(", ")}` },
          ["Shared"],
        ),
      unread && el("span", { class: "project-item-unread", "aria-label": "Unread messages" }),
    ],
  );
}

/** The project the sidebar marks: the open project page's, or the open chat's. */
function activeProjectOf(): string | null {
  const {
    isProjectView,
    activeProjectId,
    currentConversation,
    isPlannerView,
    isAgentsView,
    isSportsView,
    isLanguageView,
    isStorageView,
  } = useStore.getState();
  if (isProjectView) return activeProjectId;
  const inOtherView =
    isPlannerView || isAgentsView || isSportsView || isLanguageView || isStorageView;
  return inOtherView ? null : (currentConversation?.project_id ?? null);
}

/** The Projects group, foldable (none until the user has a project; New project is in the user menu too). */
function projectGroup(conversations: Conversation[]): HTMLElement[] {
  const { projects } = useStore.getState();
  if (projects.length === 0) return [];
  const active = activeProjectOf();
  const rows = projects.map((p) => projectItem(p, p.id === active, conversations));
  const open = !isProjectsFolded();
  // Folded, the heading carries the rows' unread dot
  const unread = !open && rows.some((row) => row.querySelector(".project-item-unread"));
  return [
    el("div", { class: "sidebar-section" }, [
      el(
        "button",
        {
          type: "button",
          class: "sidebar-section-toggle",
          "data-projects-toggle": "",
          "aria-expanded": String(open),
        },
        [
          "Projects",
          createIconElement("sidebar-section-chevron", CHEVRON_DOWN_ICON),
          unread && el("span", { class: "project-item-unread", "aria-label": "Unread messages" }),
        ],
      ),
      createIconButton(
        {
          type: "button",
          class: "sidebar-section-add",
          "data-new-project": "",
          "aria-label": "New project",
          title: "New project",
        },
        PLUS_ICON,
      ),
    ]),
    ...(open ? rows : []),
  ];
}

/** Fold or unfold the Projects group (remembered on this device). */
export function toggleProjectsGroup(): void {
  setProjectsFolded(!isProjectsFolded());
  renderConversationsList();
}

/** The conversation rows: a Pinned group, then recency groups with labels. */
function conversationGroups(conversations: Conversation[]): HTMLElement[] {
  const {
    currentConversation,
    isPlannerView,
    isAgentsView,
    isSportsView,
    isLanguageView,
    isStorageView,
  } = useStore.getState();
  // A conversation row is highlighted only in the plain chat view - special
  // views (planner, agents, sports, language, storage) set currentConversation
  // to their own conversation, which must not re-highlight a list row on
  // re-render
  const { isProjectView } = useStore.getState();
  const inSpecialView =
    isPlannerView ||
    isAgentsView ||
    isSportsView ||
    isLanguageView ||
    isStorageView ||
    isProjectView;
  const activeId = inSpecialView ? undefined : currentConversation?.id;

  // Pinned conversations get their own group at the top; the rest are
  // grouped by recency (list arrives sorted by updated_at desc, so a label
  // is emitted whenever the group changes)
  const pinnedConversations = conversations.filter((c) => c.pinned);
  // A project's chats live on its page; a pinned one stays in Pinned
  const regularConversations = conversations.filter((c) => !c.pinned && !c.project_id);

  const rows: HTMLElement[] = [];
  if (pinnedConversations.length) {
    rows.push(
      groupLabel("Pinned"),
      ...pinnedConversations.map((conv) => conversationItem(conv, conv.id === activeId)),
    );
  }

  rows.push(...recencyRows(regularConversations, activeId));
  return rows;
}

/**
 * Render the conversations list in the sidebar
 * If search is active, renders search results instead
 * If archive view is active, renders archive view instead
 */
export function renderConversationsList(): void {
  const container = getElementById<HTMLDivElement>("conversations-list");
  if (!container) return;
  watchListPresses(container);
  watchListEnd(container, () => loadMoreOfView(container));
  // A row replaced mid-press would swallow the click
  if (holdRenderWhilePressed(renderConversationsList)) return;

  // Search results, the archive and the trash use the whole height
  if (renderAlternateList(container)) {
    lastRenderedList = null;
    return;
  }

  // Archive/trash menu entry counts change on archive/delete - refresh them
  // before the empty/loading early returns below
  renderArchiveEntry();
  renderTrashEntry();

  const { conversations: all, isLoading, conversationsPagination } = useStore.getState();
  // The unsaved new chat is the "no active chat" home state: it gets a row
  // once its first message saves it (and doesn't cut the loading skeleton short)
  const conversations = all.filter((c) => !isTempConversation(c.id));

  if (isLoading && conversations.length === 0) {
    lastRenderedList = null;
    container.replaceChildren(
      ...placesNav(),
      el("div", { class: "conversations-loading" }, [
        el("div", { class: "conversation-skeleton" }),
        el("div", { class: "conversation-skeleton" }),
        el("div", { class: "conversation-skeleton" }),
      ]),
    );
    return;
  }

  if (conversations.length === 0) {
    lastRenderedList = null;
    container.replaceChildren(
      ...placesNav(),
      ...projectGroup(conversations),
      listNotice("No chats yet", "Your chats will appear here."),
    );
    return;
  }

  const list = document.createDocumentFragment();
  list.append(
    ...placesNav(),
    ...projectGroup(conversations),
    ...conversationGroups(conversations),
    // Loading indicator for "load more" if there are more pages
    ...(conversationsPagination.hasMore
      ? [loadMoreDots("conversations-load-more", conversationsPagination.isLoadingMore)]
      : []),
  );
  // F3: skip no-op renders entirely (preserves scroll position and hover
  // state across sync polls); when content DID change, keep the offset
  const unchanged =
    lastRenderedList !== null &&
    lastRenderedFirstChild !== null &&
    container.firstElementChild === lastRenderedFirstChild &&
    list.isEqualNode(lastRenderedList);
  if (!unchanged) {
    const scrollTop = container.scrollTop;
    lastRenderedList = list.cloneNode(true) as DocumentFragment;
    container.replaceChildren(list);
    container.scrollTop = scrollTop;
    lastRenderedFirstChild = container.firstElementChild;
    ensureListTabStop(container);
  }
}

// Timer that keeps relative-time labels ("2m", "3h") and date-group headers
// fresh: they are computed at render time and would otherwise only update
// when a sync poll returns changed data
// UI-local (F2): the relative-time refresh timer
let timeRefreshInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Periodically re-render the conversations list so relative times and date
 * groups stay accurate. Gated on tab visibility; the unchanged-list check
 * makes ticks cheap when no label actually changed (no DOM write).
 */
export function initSidebarTimeRefresh(): void {
  if (timeRefreshInterval) return;
  timeRefreshInterval = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    renderConversationsList();
  }, SIDEBAR_TIME_REFRESH_INTERVAL_MS);
}

/**
 * Stop the relative-time refresh timer (tests / teardown).
 */
export function cleanupSidebarTimeRefresh(): void {
  if (timeRefreshInterval) {
    clearInterval(timeRefreshInterval);
    timeRefreshInterval = null;
  }
}

/** The next page of the list on screen (search results have one page). */
function loadMoreOfView(container: HTMLDivElement): void {
  if (isSearchResultsVisible()) return;
  if (isArchiveViewVisible()) void loadMoreArchivedConversations(renderConversationsList);
  else if (useStore.getState().isTrashView)
    void loadMoreTrashedConversations(renderConversationsList);
  else void loadMoreConversations(container);
}

/** Seed the sync manager's message counts for conversations it has not seen. */
function initializeLocalMessageCounts(conversations: Conversation[]): void {
  const syncManager = getSyncManager();
  if (!syncManager) return;
  for (const conv of conversations) {
    if (conv.messageCount !== undefined) {
      syncManager.initializeLocalMessageCount(conv.id, conv.messageCount);
    }
  }
}

/**
 * Load more conversations from the API.
 */
async function loadMoreConversations(container: HTMLDivElement): Promise<void> {
  const store = useStore.getState();
  const { conversationsPagination } = store;

  if (!conversationsPagination.hasMore || conversationsPagination.isLoadingMore) {
    return;
  }

  log.debug("Loading more conversations", { cursor: conversationsPagination.nextCursor });

  // Set loading state
  store.setLoadingMoreConversations(true);
  // Re-render to show loading indicator
  renderConversationsList();

  try {
    // Calculate page size based on container height
    const pageSize = calculatePageSize(container.clientHeight);

    const result = await conversationsApi.list(pageSize, conversationsPagination.nextCursor);

    // Append conversations to the store
    store.appendConversations(result.conversations, result.pagination);

    // Initialize local message counts for newly paginated conversations
    // This prevents false unread badges when sync runs
    initializeLocalMessageCounts(result.conversations);

    log.info("Loaded more conversations", {
      count: result.conversations.length,
      hasMore: result.pagination.has_more,
    });
  } catch (error) {
    log.error("Failed to load more conversations", { error });
  } finally {
    // Reset loading state and re-render
    store.setLoadingMoreConversations(false);
    renderConversationsList();
  }
}
