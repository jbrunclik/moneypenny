import { createElement, getElementById, clearElement } from "../utils/dom";
import { formatRelativeTime, groupForDate } from "../utils/relative-time";
import { createUserAvatarElement } from "../utils/avatar";
import {
  isProjectsFolded,
  areChatTitlesHidden,
  isSidebarPreviewsEnabled,
  getSwipeQuickAction,
  setProjectsFolded,
} from "../utils/preferences";
import {
  ACTIVITY_ICON,
  ARCHIVE_ICON,
  CHECK_ICON,
  CHEVRON_DOWN_ICON,
  CLOCK_ICON,
  COST_ICON,
  DATABASE_ICON,
  DELETE_ICON,
  FOLDER_ICON,
  LANGUAGE_ICON,
  LOGOUT_ICON,
  MORE_ICON,
  PLANNER_ICON,
  PLUS_ICON,
  ROBOT_ICON,
  SETTINGS_ICON,
  SPARKLES_ICON,
  SPORTS_ICON,
  UNARCHIVE_ICON,
  createIconButton,
  createIconElement,
  iconNodes,
  type IconHtml,
} from "../utils/icons";
import { useStore } from "../state/store";
import { cachedNavShown } from "../state/list-cache";
import { isTempConversation } from "../utils/conversation-id";
import { chatName } from "../utils/conversation-title";
import type { Conversation, JobsOverviewResponse, Project, User } from "../types/api";
import { conversations as conversationsApi } from "../api/conversations";
import { createLogger } from "../utils/logger";
import { getSyncManager } from "../sync/SyncManager";
import { isSearchResultsVisible, renderSearchResults } from "./SearchResults";
import { renderTrashEntry, renderTrashView } from "./TrashView";
import { selectionCheckbox } from "./SidebarSelection";
import { holdRenderWhilePressed, watchListPresses } from "./sidebar-press-hold";
import { isConversationSelected } from "../state/slices/selection";
import {
  LOAD_MORE_THRESHOLD_PX,
  INFINITE_SCROLL_DEBOUNCE_MS,
  CONVERSATION_ITEM_HEIGHT_PX,
  CONVERSATIONS_MIN_PAGE_SIZE,
  VIEWPORT_BUFFER_MULTIPLIER,
  SIDEBAR_TIME_REFRESH_INTERVAL_MS,
  SIDEBAR_DRAWER_BELOW_PX,
} from "../config";
import { folderHead, listNotice } from "./FolderView";
import { createLoadingLine } from "./PageParts";

const log = createLogger("sidebar");

// Track if infinite scroll listener is set up
let scrollListenerCleanup: (() => void) | null = null;

// Track if archive infinite scroll listener is set up
let archiveScrollListenerCleanup: (() => void) | null = null;

/**
 * Check if the planner entry should be shown.
 * Only visible when user has Todoist or Google Calendar connected.
 */
function shouldShowPlanner(user: User | null): boolean {
  if (!user) return false;
  // The user's integration flags (from /auth/me and sign-in)
  return user.todoist_connected || user.calendar_connected;
}

const el = createElement;

/** A place (planner, agents, sports, language): its icon, with any badges on it, over its label. */
function navEntry(
  name: string,
  label: string,
  icon: IconHtml,
  isActive: boolean,
  title: string,
  badges: HTMLElement[] = [],
): HTMLElement {
  const symbol = createIconElement("nav-entry-icon", icon);
  symbol.append(...badges);
  return el(
    "div",
    {
      class: `nav-entry ${name}-entry ${isActive ? "active" : ""}`,
      "data-route": name,
      title,
      role: "button",
      tabindex: "0",
    },
    [symbol, el("span", { class: "nav-entry-label" }, [label])],
  );
}

/**
 * The agents entry in the sidebar's list of places. Shows three types of indicators:
 * - Purple unread badge: number of unread assistant messages
 * - Amber waiting badge: number of agents waiting for approval
 * - Red error dot: agents with failed last execution
 */
function agentsEntry(
  isActive: boolean,
  unreadCount: number,
  waitingCount: number,
  errorsCount: number,
): HTMLElement {
  const unreadTooltip = unreadCount === 1 ? "1 unread message" : `${unreadCount} unread messages`;
  const waitingTooltip =
    waitingCount === 1
      ? "1 agent waiting for approval"
      : `${waitingCount} agents waiting for approval`;
  const count = (n: number): string => (n > 99 ? "99+" : String(n));
  // One badge only: waiting approvals need action, so they win; the tooltip
  // carries both.
  const badge =
    waitingCount > 0
      ? el("span", { class: "waiting-badge", title: waitingTooltip }, [count(waitingCount)])
      : unreadCount > 0
        ? el("span", { class: "unread-badge", title: unreadTooltip }, [count(unreadCount)])
        : null;
  const errorTooltip = errorsCount === 1 ? "1 agent failed" : `${errorsCount} agents failed`;
  const errorIndicator =
    errorsCount > 0 ? el("span", { class: "error-indicator", title: errorTooltip }) : null;
  const title = [
    "Agents",
    waitingCount > 0 ? waitingTooltip : "",
    unreadCount > 0 ? unreadTooltip : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return navEntry(
    "agents",
    "Agents",
    ROBOT_ICON,
    isActive,
    title,
    [errorIndicator, badge].filter((e): e is HTMLElement => !!e),
  );
}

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
    renderArchiveView(container);
    return true;
  }
  if (useStore.getState().isTrashView) {
    renderTrashView(container, renderConversationsList);
    return true;
  }
  return false;
}

/** The agents entry with the command center's unread, waiting and error counts. */
function agentsEntryWithCounts(
  isAgentsView: boolean,
  commandCenterData: JobsOverviewResponse | null,
): HTMLElement {
  return agentsEntry(
    isAgentsView,
    commandCenterData?.total_unread ?? 0,
    commandCenterData?.jobs_waiting ?? 0,
    commandCenterData?.jobs_with_errors ?? 0,
  );
}

/** The places above the chats: planner, agents, sports, language; none when none show. */
function navEntries(): HTMLElement[] {
  const { user, isPlannerView, isSportsView, isLanguageView, commandCenterData, ...state } =
    useStore.getState();
  const isAgentsView = state.isAgentsView || !!state.currentConversation?.is_agent;
  // Before sign-in finishes, the row the chat list kept on the device implies
  // (else it appears later above the list and pushes the chats down)
  const cachedNav = user ? null : cachedNavShown();
  const showPlanner = cachedNav ? cachedNav.planner : shouldShowPlanner(user);
  // Agents, sports and language: every signed-in user
  const showAgents = !!user || !!cachedNav;
  const showSports = showAgents;
  const showLanguage = showAgents;
  return [
    showPlanner && navEntry("planner", "Planner", PLANNER_ICON, isPlannerView, "Planner"),
    showAgents && agentsEntryWithCounts(isAgentsView, commandCenterData),
    showSports && navEntry("sports", "Sports", SPORTS_ICON, isSportsView, "Sports"),
    showLanguage && navEntry("language", "Language", LANGUAGE_ICON, isLanguageView, "Language"),
  ].filter((entry): entry is HTMLElement => !!entry);
}

/** The places as the list's first row: they scroll away with the chats. */
function placesNav(): HTMLElement[] {
  const entries = navEntries();
  if (!entries.length) return [];
  const inert = useStore.getState().isSelecting ? { inert: "" } : {};
  return [
    el(
      "nav",
      { id: "sidebar-nav", class: "sidebar-nav", "aria-label": "Places", ...inert },
      entries,
    ),
  ];
}

function groupLabel(text: string): HTMLElement {
  return el("div", { class: "conversation-group-label" }, [text]);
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

/** Rows under recency labels (Today, Yesterday...), in the given order. */
function recencyRows(conversations: Conversation[], activeId: string | undefined): HTMLElement[] {
  const rows: HTMLElement[] = [];
  let lastGroup: string | null = null;
  for (const conv of conversations) {
    const group = groupForDate(conv.updated_at);
    if (group !== lastGroup) rows.push(groupLabel(group));
    lastGroup = group;
    rows.push(conversationItem(conv, conv.id === activeId));
  }
  return rows;
}

/**
 * A project's chats as the sidebar shows chats - the same rows, recency
 * groups and actions (the project page; newest first).
 */
export function projectConversationRows(conversations: Conversation[]): HTMLElement[] {
  return recencyRows(conversations, undefined);
}

/** Three bouncing dots under a list while more rows can load. */
function loadMoreDots(className: string, loading: boolean): HTMLElement {
  return el("div", { class: `${className} ${loading ? "loading" : ""}` }, [
    el("div", { class: "loading-dots" }, [el("span"), el("span"), el("span")]),
  ]);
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

  // Set up infinite scroll if not already set up
  setupInfiniteScroll(container);
}

/**
 * Roving tabindex: exactly one conversation row should be reachable via
 * Tab (the active one, or the first). Arrow keys move focus from there.
 */
function ensureListTabStop(container: HTMLElement): void {
  const items = container.querySelectorAll<HTMLElement>(".conversation-item");
  if (items.length === 0) return;
  const hasStop = Array.from(items).some((el) => el.getAttribute("tabindex") === "0");
  if (!hasStop) {
    items[0]?.setAttribute("tabindex", "0");
  }
}

/** A row's relative time (null without an update time). */
function conversationTime(conv: Conversation): HTMLElement | null {
  return conv.updated_at
    ? el("span", { class: "conversation-time" }, [formatRelativeTime(conv.updated_at)])
    : null;
}

/** A clock when the chat has reminders, watchers or recurring checks (the
 *  header's chip, at a glance): the count from two on. */
function conversationJobs(conv: Conversation): HTMLElement | null {
  const count = conv.scheduled_count ?? 0;
  if (count < 1) return null;
  const label = count === 1 ? "1 scheduled job" : `${count} scheduled jobs`;
  return el("span", { class: "conversation-jobs", title: label, "aria-label": label }, [
    createIconElement("conversation-jobs-icon", CLOCK_ICON),
    count > 1 ? String(count) : null,
  ]);
}

/** "⋯ More" on a swiped row. */
function moreButton(dataAttribute: string, id: string): HTMLButtonElement {
  return el(
    "button",
    { class: "conversation-more-swipe", [dataAttribute]: id, "aria-label": "More actions" },
    ["⋯"],
  );
}

/**
 * A single conversation item
 */
function conversationItem(conv: Conversation, isActive: boolean): HTMLElement {
  const id = conv.id;
  // Bulk delete selection mode: a checkbox per row (none outside it)
  const state = useStore.getState();
  const selected = state.isSelecting && isConversationSelected(state, conv);
  const unread = conv.unreadCount ?? 0;

  return el(
    "div",
    {
      class: `conversation-item-wrapper ${isActive ? "active" : ""}${selected ? " selected" : ""}`,
      "data-conv-id": id,
    },
    [
      el(
        "div",
        {
          class: "conversation-item",
          role: "button",
          tabindex: isActive ? "0" : "-1",
          ...(isActive ? { "aria-current": "true" } : {}),
        },
        [
          selectionCheckbox(conv),
          el("div", { class: "conversation-text" }, [
            el("div", { class: "conversation-title" }, [
              conv.is_whats_new
                ? createIconElement("conversation-title-icon", SPARKLES_ICON)
                : null,
              chatName(conv),
            ]),
            conv.pinned ? projectLabel(conv) : null,
            // One-line snippet of the newest message (iMessage-style
            // scanability); per-device settings toggle
            !!conv.last_message_preview &&
              isSidebarPreviewsEnabled() &&
              !areChatTitlesHidden() &&
              el("div", { class: "conversation-preview" }, [conv.last_message_preview]),
          ]),
          unread > 0 &&
            el("span", { class: "unread-badge" }, [unread > 99 ? "99+" : String(unread)]),
          conversationJobs(conv),
          conversationTime(conv),
          rowMenuButton("data-more-id", id),
        ],
      ),
      swipeActions(id),
    ],
  );
}

/** A row's hover button: every action in one menu, in the timestamp's place. */
function rowMenuButton(dataAttribute: string, id: string): HTMLElement {
  return el("div", { class: "conversation-actions" }, [
    createIconButton(
      {
        class: "conversation-more",
        [dataAttribute]: id,
        "aria-label": "More actions",
        title: "More actions",
      },
      MORE_ICON,
    ),
  ]);
}

/** "in <project>" under a chat's title where its project is not obvious (Pinned, Archive). */
function projectLabel(conv: Conversation): HTMLElement | null {
  if (!conv.project_id) return null;
  const project = useStore.getState().projects.find((p) => p.id === conv.project_id);
  return project
    ? el("div", { class: "conversation-project" }, [
        createIconElement("conversation-project-icon", FOLDER_ICON),
        project.name,
      ])
    : null;
}

/**
 * Swipe-revealed action row: ⋯ More plus one quick action. Which quick
 * action (Archive or Delete) is a per-device preference - some people
 * delete far more often than they archive. Delete reuses the existing
 * data-delete-id delegation, so the confirm dialog still applies.
 */
export function swipeActions(convId: string): HTMLElement {
  const quickAction =
    getSwipeQuickAction() === "delete"
      ? createIconButton(
          { class: "conversation-delete-swipe", "data-delete-id": convId, "aria-label": "Delete" },
          DELETE_ICON,
        )
      : createIconButton(
          {
            class: "conversation-archive-swipe",
            "data-archive-id": convId,
            "aria-label": "Archive",
          },
          ARCHIVE_ICON,
        );
  return el("div", { class: "conversation-actions-swipe" }, [
    moreButton("data-more-id", convId),
    quickAction,
  ]);
}

/**
 * A single archived conversation item
 */
function archivedConversationItem(conv: Conversation): HTMLElement {
  const id = conv.id;
  return el("div", { class: "conversation-item-wrapper", "data-conv-id": id }, [
    el("div", { class: "conversation-item", role: "button", tabindex: "-1" }, [
      el("div", { class: "conversation-text" }, [
        el("div", { class: "conversation-title" }, [chatName(conv)]),
        projectLabel(conv),
      ]),
      conversationTime(conv),
      rowMenuButton("data-more-archived-id", id),
    ]),
    el("div", { class: "conversation-actions-swipe" }, [
      moreButton("data-more-archived-id", id),
      createIconButton(
        {
          class: "conversation-unarchive-swipe",
          "data-unarchive-id": id,
          "aria-label": "Unarchive",
        },
        UNARCHIVE_ICON,
      ),
    ]),
  ]);
}

/** A user-menu item: its icon, label and extras. */
function menuItem(
  attributes: Record<string, string>,
  icon: IconHtml,
  label: string,
  extras: HTMLElement[] = [],
): HTMLButtonElement {
  return el("button", { ...attributes, role: "menuitem" }, [
    iconNodes(icon),
    el("span", {}, [label]),
    ...extras,
  ]);
}

/**
 * Render user info in sidebar footer
 */
export function renderUserInfo(): void {
  const container = getElementById<HTMLDivElement>("user-info");
  if (!container) return;

  const { user } = useStore.getState();

  if (!user) {
    clearElement(container);
    return;
  }

  const name = user.name || user.email;

  container.replaceChildren(
    el(
      "button",
      {
        id: "user-menu-btn",
        class: "user-menu-btn",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
      },
      [
        createUserAvatarElement(user.picture || undefined, name),
        el("span", { class: "user-name" }, [name]),
      ],
    ),
    el("div", { class: "user-menu hidden", role: "menu" }, [
      menuItem({ id: "settings-btn", class: "user-menu-item" }, SETTINGS_ICON, "Settings"),
      menuItem({ id: "memories-btn", class: "user-menu-item" }, DATABASE_ICON, "Library"),
      el("hr", { class: "user-menu-divider" }),
      menuItem(
        { class: "user-menu-item user-menu-archive", "data-route": "archive" },
        ARCHIVE_ICON,
        "Archive",
        [el("span", { class: "archive-count" }, [])],
      ),
      menuItem(
        { class: "user-menu-item user-menu-trash", "data-route": "trash" },
        DELETE_ICON,
        "Trash",
        [el("span", { class: "archive-count trash-count" }, [])],
      ),
      menuItem({ id: "new-project-btn", class: "user-menu-item" }, FOLDER_ICON, "New project"),
      menuItem({ id: "select-chats-btn", class: "user-menu-item" }, CHECK_ICON, "Select chats"),
      el("hr", { class: "user-menu-divider" }),
      menuItem({ id: "cost-history-btn", class: "user-menu-item" }, COST_ICON, "Cost history"),
      ...(user.is_admin
        ? [menuItem({ id: "admin-btn", class: "user-menu-item" }, ACTIVITY_ICON, "Admin")]
        : []),
      el("hr", { class: "user-menu-divider" }),
      menuItem(
        { id: "logout-btn", class: "user-menu-item user-menu-item-danger" },
        LOGOUT_ICON,
        "Log out",
      ),
    ]),
  );

  // Re-apply archive/trash badge state (the menu was just re-rendered)
  renderArchiveEntry();
  renderTrashEntry();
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

/**
 * Set active conversation in sidebar
 */
export function setActiveConversation(convId: string | null): void {
  // Remove active from all conversations
  document
    .querySelectorAll<HTMLDivElement>(".conversation-item-wrapper.active")
    .forEach((el) => el.classList.remove("active"));

  clearActiveNavEntry();

  // Add active to current conversation
  if (convId) {
    const wrapper = document.querySelector<HTMLDivElement>(
      `.conversation-item-wrapper[data-conv-id="${convId}"]`,
    );
    wrapper?.classList.add("active");
    // An agent's chat belongs to Agents
    const { currentConversation, conversations } = useStore.getState();
    const open =
      currentConversation?.id === convId
        ? currentConversation
        : conversations.find((c) => c.id === convId);
    if (open?.is_agent) setAgentsActive(true);
  }
}

function clearActiveNavEntry(): void {
  document
    .querySelectorAll(".nav-entry.active")
    .forEach((entry) => entry.classList.remove("active"));
}

/** Mark one place as the open one; marking it clears the other marks. */
function setNavEntryActive(
  name: "planner" | "agents" | "sports" | "language",
  active: boolean,
): void {
  const entry = document.querySelector<HTMLElement>(`.${name}-entry`);
  if (!entry) return;
  if (active) {
    document
      .querySelectorAll(".conversation-item-wrapper.active")
      .forEach((row) => row.classList.remove("active"));
    clearActiveNavEntry();
  }
  entry.classList.toggle("active", active);
}

export const setPlannerActive = (active: boolean): void => setNavEntryActive("planner", active);
export const setAgentsActive = (active: boolean): void => setNavEntryActive("agents", active);
export const setSportsActive = (active: boolean): void => setNavEntryActive("sports", active);
export const setLanguageActive = (active: boolean): void => setNavEntryActive("language", active);

/**
 * Toggle sidebar visibility (mobile)
 */
export function toggleSidebar(): void {
  useStore.getState().toggleSidebar();
  updateSidebarVisibility();
}

/** Open the sidebar where it is a drawer */
export function openSidebar(): void {
  if (window.innerWidth < SIDEBAR_DRAWER_BELOW_PX && !useStore.getState().isSidebarOpen)
    toggleSidebar();
}

/**
 * Close sidebar (mobile)
 */
export function closeSidebar(): void {
  useStore.getState().closeSidebar();
  updateSidebarVisibility();
}

/**
 * Update sidebar visibility based on state
 */
function updateSidebarVisibility(): void {
  const sidebar = getElementById<HTMLElement>("sidebar");
  const app = getElementById<HTMLDivElement>("app");
  if (!sidebar || !app) return;

  const { isSidebarOpen } = useStore.getState();
  const wasOpen = sidebar.classList.contains("open");

  if (isSidebarOpen) {
    sidebar.classList.add("open");
    // Create overlay for mobile
    let overlay = app.querySelector<HTMLDivElement>(".sidebar-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.className = "sidebar-overlay";
      overlay.addEventListener("click", closeSidebar);
      app.appendChild(overlay);
    }
    overlay.classList.add("visible");
  } else {
    sidebar.classList.remove("open");
    const overlay = app.querySelector<HTMLDivElement>(".sidebar-overlay");
    overlay?.classList.remove("visible");
  }
  updateDrawerFocus(sidebar, isSidebarOpen, wasOpen);
}

const isDrawer = (): boolean => window.innerWidth < SIDEBAR_DRAWER_BELOW_PX;

/**
 * An open drawer holds the focus: the page behind it is inert and the drawer
 * takes the focus (as a whole, so a phone's keyboard stays down); closing it
 * gives the focus back to the menu button.
 */
function updateDrawerFocus(sidebar: HTMLElement, isOpen: boolean, wasOpen: boolean): void {
  const main = document.querySelector<HTMLElement>(".main");
  const drawerOpen = isOpen && isDrawer();
  if (main) main.inert = drawerOpen;
  if (drawerOpen) {
    if (!sidebar.contains(document.activeElement)) sidebar.focus({ preventScroll: true });
    return;
  }
  // Closing: focus in the drawer, or lost from it (its search blurs on Escape)
  const active = document.activeElement;
  const focusLeftWithIt = sidebar.contains(active) || active === document.body;
  if (wasOpen && isDrawer() && focusLeftWithIt)
    getElementById("menu-btn")?.focus({ preventScroll: true });
}

/** Escape closes the drawer (after any popup in it); widening past the
 * drawer breakpoint lets go of the page behind it. */
export function initDrawerFocus(): void {
  const sidebar = getElementById<HTMLElement>("sidebar");
  if (!sidebar) return;
  sidebar.tabIndex = -1;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !isDrawer()) return;
    if (!useStore.getState().isSidebarOpen) return;
    e.preventDefault();
    closeSidebar();
  });
  window.matchMedia(`(min-width: ${SIDEBAR_DRAWER_BELOW_PX}px)`).addEventListener("change", () => {
    const { isSidebarOpen } = useStore.getState();
    updateDrawerFocus(sidebar, isSidebarOpen, isSidebarOpen);
  });
}

/**
 * Load archived conversations from API and update store.
 */
// UI-local (F2): a request-race token - overlapping loads answer out of
// order under load, and a stale answer put the badge back to an old count
let archiveLoadGeneration = 0;

export async function loadArchivedConversations(): Promise<void> {
  const generation = ++archiveLoadGeneration;
  try {
    const result = await conversationsApi.listArchived();
    if (generation !== archiveLoadGeneration) return; // a newer load owns the list
    useStore.getState().setArchivedConversations(result.conversations, result.pagination);
    renderConversationsList();
  } catch (error) {
    log.error("Failed to load archived conversations", { error });
    if (generation !== archiveLoadGeneration) return;
    useStore.getState().setArchiveLoadFailed(true);
    renderConversationsList();
  }
}

/**
 * Render the archive entry in its own pinned container (between conversations and footer).
 * Hidden when archive view is active (the full view replaces conversations-list).
 */
function renderArchiveEntry(): void {
  const archiveItem = document.querySelector<HTMLButtonElement>(".user-menu-archive");
  if (!archiveItem) return;

  const { archivedConversations, archivedPagination } = useStore.getState();

  const total = archivedPagination.totalCount || archivedConversations.length;
  const badge = archiveItem.querySelector(".archive-count");
  if (badge) badge.textContent = total ? String(total) : "";
}

/**
 * Render the full archive view (replaces conversation list content).
 */
function renderArchiveView(container: HTMLDivElement): void {
  // Clear archive entry when showing full archive view
  renderArchiveEntry();
  const { archivedConversations, archivedPagination, archiveLoadFailed } = useStore.getState();
  const header = folderHead({
    title: "Archive",
    count: archivedPagination.totalCount,
    backAttribute: "data-archive-back",
  });

  if (archivedConversations.length === 0) {
    const notice = archivedPagination.isLoadingMore
      ? createLoadingLine("Loading the archive…")
      : archiveLoadFailed
        ? listNotice(
            "Couldn’t load the archive",
            "Check your connection and try again.",
            () => void loadArchivedConversations(),
          )
        : listNotice("No archived chats", "Archived chats leave the list but stay searchable.");
    container.replaceChildren(header, notice);
    return;
  }

  container.replaceChildren(
    header,
    ...archivedConversations.map(archivedConversationItem),
    // Load more indicator
    ...(archivedPagination.hasMore
      ? [loadMoreDots("archive-load-more", archivedPagination.isLoadingMore)]
      : []),
  );
  ensureListTabStop(container);

  // Set up infinite scroll for archive
  setupArchiveInfiniteScroll(container);
}

/**
 * Set up infinite scroll for the archive view.
 */
function setupArchiveInfiniteScroll(container: HTMLDivElement): void {
  if (archiveScrollListenerCleanup) return;

  let debounceTimeout: ReturnType<typeof setTimeout> | null = null;

  const handleScroll = () => {
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
    }

    debounceTimeout = setTimeout(() => {
      const { archivedPagination } = useStore.getState();

      if (archivedPagination.isLoadingMore || !archivedPagination.hasMore) {
        return;
      }

      const scrollTop = container.scrollTop;
      const scrollHeight = container.scrollHeight;
      const clientHeight = container.clientHeight;
      const distanceFromBottom = scrollHeight - scrollTop - clientHeight;

      if (distanceFromBottom < LOAD_MORE_THRESHOLD_PX) {
        void loadMoreArchivedConversations();
      }
    }, INFINITE_SCROLL_DEBOUNCE_MS);
  };

  container.addEventListener("scroll", handleScroll);

  archiveScrollListenerCleanup = () => {
    container.removeEventListener("scroll", handleScroll);
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
    }
  };

  log.debug("Archive infinite scroll set up");
}

/**
 * Clean up archive infinite scroll listener.
 */
export function cleanupArchiveInfiniteScroll(): void {
  if (archiveScrollListenerCleanup) {
    archiveScrollListenerCleanup();
    archiveScrollListenerCleanup = null;
    log.debug("Archive infinite scroll cleaned up");
  }
}

/**
 * Load more archived conversations from API (pagination).
 */
async function loadMoreArchivedConversations(): Promise<void> {
  const store = useStore.getState();
  const { archivedPagination } = store;

  if (!archivedPagination.hasMore || archivedPagination.isLoadingMore) {
    return;
  }

  log.debug("Loading more archived conversations", { cursor: archivedPagination.nextCursor });

  store.setLoadingMoreArchived(true);
  renderConversationsList();

  try {
    const result = await conversationsApi.listArchived(
      undefined,
      archivedPagination.nextCursor ?? undefined,
    );

    store.appendArchivedConversations(result.conversations, result.pagination);

    log.info("Loaded more archived conversations", {
      count: result.conversations.length,
      hasMore: result.pagination.has_more,
    });
  } catch (error) {
    log.error("Failed to load more archived conversations", { error });
  } finally {
    store.setLoadingMoreArchived(false);
    renderConversationsList();
  }
}

/**
 * Set up infinite scroll for the conversations list.
 * When user scrolls near the bottom and there are more pages, load more conversations.
 */
function setupInfiniteScroll(container: HTMLDivElement): void {
  // If listener already set up, don't add another
  if (scrollListenerCleanup) return;

  let debounceTimeout: ReturnType<typeof setTimeout> | null = null;

  const handleScroll = () => {
    // Debounce the scroll handler
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
    }

    debounceTimeout = setTimeout(() => {
      const { conversationsPagination } = useStore.getState();

      // Don't load more if already loading or no more pages
      if (conversationsPagination.isLoadingMore || !conversationsPagination.hasMore) {
        return;
      }

      // Check if user is near the bottom
      const scrollTop = container.scrollTop;
      const scrollHeight = container.scrollHeight;
      const clientHeight = container.clientHeight;
      const distanceFromBottom = scrollHeight - scrollTop - clientHeight;

      if (distanceFromBottom < LOAD_MORE_THRESHOLD_PX) {
        void loadMoreConversations(container);
      }
    }, INFINITE_SCROLL_DEBOUNCE_MS);
  };

  container.addEventListener("scroll", handleScroll);

  // Store cleanup function
  scrollListenerCleanup = () => {
    container.removeEventListener("scroll", handleScroll);
    if (debounceTimeout) {
      clearTimeout(debounceTimeout);
    }
  };

  log.debug("Infinite scroll set up");
}

/**
 * Clean up infinite scroll listener.
 * Should be called when navigating away or when store is reset.
 */
export function cleanupInfiniteScroll(): void {
  if (scrollListenerCleanup) {
    scrollListenerCleanup();
    scrollListenerCleanup = null;
    log.debug("Infinite scroll cleaned up");
  }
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
