/**
 * Component tests for Sidebar
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { useStore } from "@/state/store";
import { clearListCache, showCachedNav } from "@/state/list-cache";
import { renderConversationsList, toggleProjectsGroup, initSidebarTimeRefresh, cleanupSidebarTimeRefresh } from "@/components/Sidebar";
import { renderUserInfo } from "@/components/UserMenu";
import { setActiveConversation, setPlannerActive, setSportsActive } from "@/components/SidebarNav";
import { toggleSidebar, closeSidebar, initDrawerFocus } from "@/components/SidebarDrawer";
import type { Conversation, Project, User } from "@/types/api";

// Helper to create mock conversation
function createConversation(id: string, title: string): Conversation {
  return {
    id,
    title,
    model: "gemini-3-flash-preview",
    created_at: "2024-01-01T00:00:00Z",
    updated_at: "2024-01-01T00:00:00Z",
  };
}

// Helper to create mock user
function createUser(): User {
  return {
    id: "user-1",
    email: "test@example.com",
    name: "Test User",
    picture: "https://example.com/pic.jpg",
    is_admin: false,
    todoist_connected: false,
    calendar_connected: false,
  };
}

// Reset store state
function resetStore() {
  useStore.setState({
    conversations: [],
    currentConversation: null,
    isLoading: false,
    isSidebarOpen: false,
    user: null,
    token: null,
    googleClientId: null,
    models: [],
    defaultModel: "gemini-3-flash-preview",
    streamingEnabled: true,
    forceTools: [],
    pendingFiles: [],
    uploadConfig: {
      maxFileSize: 20 * 1024 * 1024,
      maxVideoFileSize: 100 * 1024 * 1024,
      maxFilesPerMessage: 10,
      allowedFileTypes: [],
    },
    appVersion: null,
    newVersionAvailable: false,
    versionBannerDismissed: false,
    archivedConversations: [],
    archivedPagination: {
      nextCursor: null,
      hasMore: false,
      totalCount: 0,
      isLoadingMore: false,
    },
    isArchiveView: false,
  });
}

describe("Sidebar", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="app">
        <aside id="sidebar">
          <div id="conversations-list"></div>
          <div id="user-info"></div>
        </aside>
      </div>
    `;
    resetStore();
  });

  describe("renderConversationsList", () => {
    it("renders empty state when no conversations", () => {
      renderConversationsList();

      const container = document.getElementById("conversations-list");
      expect(container?.innerHTML).toContain("No chats yet");
      expect(container?.innerHTML).toContain("Your chats will appear here");
    });

    it("renders skeleton rows when loading with no conversations", () => {
      useStore.setState({ isLoading: true });

      renderConversationsList();

      const container = document.getElementById("conversations-list");
      expect(container?.querySelectorAll(".conversation-skeleton").length).toBe(3);
    });

    it("replaces skeletons with empty state once loading completes", () => {
      // Regression: with zero conversations, a render during loading left
      // skeletons up forever unless something re-rendered afterwards
      // (loadInitialData now re-renders in its finally block)
      useStore.setState({ isLoading: true });
      renderConversationsList();

      useStore.setState({ isLoading: false });
      renderConversationsList();

      const container = document.getElementById("conversations-list");
      expect(container?.querySelectorAll(".conversation-skeleton").length).toBe(0);
      expect(container?.innerHTML).toContain("No chats yet");
    });

    it("marks the What's new chat with its icon", () => {
      useStore.setState({
        conversations: [
          { ...createConversation("w", "Novinky"), is_whats_new: true },
          createConversation("2", "Chat"),
        ],
      });

      renderConversationsList();

      const rows = document.querySelectorAll(".conversation-item-wrapper");
      expect(rows[0]?.querySelector(".conversation-title-icon svg")).not.toBeNull();
      expect(rows[1]?.querySelector(".conversation-title-icon")).toBeNull();
    });

    it("renders conversations list", () => {
      useStore.setState({
        conversations: [
          createConversation("1", "First Chat"),
          createConversation("2", "Second Chat"),
        ],
      });

      renderConversationsList();

      const container = document.getElementById("conversations-list");
      const items = container?.querySelectorAll(".conversation-item-wrapper");

      expect(items?.length).toBe(2);
      expect(container?.innerHTML).toContain("First Chat");
      expect(container?.innerHTML).toContain("Second Chat");
    });

    it("groups conversations by recency with labels and relative times", () => {
      const today = new Date().toISOString();
      const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
      useStore.setState({
        conversations: [
          { ...createConversation("1", "Fresh Chat"), updated_at: today },
          { ...createConversation("2", "Old Chat"), updated_at: tenDaysAgo },
        ],
      });

      renderConversationsList();

      const container = document.getElementById("conversations-list");
      const labels = Array.from(container?.querySelectorAll(".conversation-group-label") ?? []).map(
        (el) => el.textContent,
      );
      expect(labels).toEqual(["Today", "Previous 30 days"]);
      expect(container?.querySelectorAll(".conversation-time").length).toBe(2);
    });

    it("marks current conversation as active", () => {
      const conv = createConversation("1", "Active Chat");
      useStore.setState({
        conversations: [conv, createConversation("2", "Other")],
        currentConversation: conv,
      });

      renderConversationsList();

      const activeWrapper = document.querySelector('[data-conv-id="1"]');
      const otherWrapper = document.querySelector('[data-conv-id="2"]');

      expect(activeWrapper?.classList.contains("active")).toBe(true);
      expect(otherWrapper?.classList.contains("active")).toBe(false);
    });

    it("escapes HTML in conversation titles", () => {
      useStore.setState({
        conversations: [createConversation("1", '<script>alert("xss")</script>')],
      });

      renderConversationsList();

      const container = document.getElementById("conversations-list");
      expect(container?.innerHTML).not.toContain("<script>");
      expect(container?.innerHTML).toContain("&lt;script&gt;");
    });

    it("uses default title for untitled conversations", () => {
      useStore.setState({
        conversations: [{ ...createConversation("1", ""), title: "" }],
      });

      renderConversationsList();

      const container = document.getElementById("conversations-list");
      expect(container?.innerHTML).toContain("New chat");
    });

    it("gives every row one More button and its swipe actions", () => {
      useStore.setState({
        conversations: [createConversation("a", "First"), createConversation("b", "Second")],
      });
      renderConversationsList();
      const ids = (selector: string, attribute: string) =>
        [...document.querySelectorAll(selector)].map((el) => el.getAttribute(attribute));
      expect(ids(".conversation-more", "data-more-id")).toEqual(["a", "b"]);
      expect(ids(".conversation-more-swipe", "data-more-id")).toEqual(["a", "b"]);
      expect(ids(".conversation-archive-swipe", "data-archive-id")).toEqual(["a", "b"]);
    });

    it("shows load more indicator when hasMore is true", () => {
      useStore.setState({
        conversations: [createConversation("1", "Test")],
        conversationsPagination: {
          nextCursor: "cursor-123",
          hasMore: true,
          totalCount: 10,
          isLoadingMore: false,
        },
      });

      renderConversationsList();

      const loadMore = document.querySelector(".conversations-load-more");
      expect(loadMore).not.toBeNull();
      expect(loadMore?.classList.contains("loading")).toBe(false);
    });

    it("shows loading dots when isLoadingMore is true", () => {
      useStore.setState({
        conversations: [createConversation("1", "Test")],
        conversationsPagination: {
          nextCursor: "cursor-123",
          hasMore: true,
          totalCount: 10,
          isLoadingMore: true,
        },
      });

      renderConversationsList();

      const loadMore = document.querySelector(".conversations-load-more");
      expect(loadMore?.classList.contains("loading")).toBe(true);

      const loadingDots = loadMore?.querySelector(".loading-dots");
      expect(loadingDots).not.toBeNull();
      expect(loadingDots?.querySelectorAll("span")).toHaveLength(3);
    });

    it("does not show load more indicator when hasMore is false", () => {
      useStore.setState({
        conversations: [createConversation("1", "Test")],
        conversationsPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          isLoadingMore: false,
        },
      });

      renderConversationsList();

      const loadMore = document.querySelector(".conversations-load-more");
      expect(loadMore).toBeNull();
    });

    it("loader visibility updates when loading state changes", () => {
      useStore.setState({
        conversations: [createConversation("1", "Test")],
        conversationsPagination: {
          nextCursor: "cursor-123",
          hasMore: true,
          totalCount: 10,
          isLoadingMore: false,
        },
      });

      renderConversationsList();

      // Initially not loading
      const loadMore = document.querySelector(".conversations-load-more");
      expect(loadMore?.classList.contains("loading")).toBe(false);

      // Set loading state
      useStore.getState().setLoadingMoreConversations(true);
      renderConversationsList();

      // Should now show loading
      const loadMoreLoading = document.querySelector(".conversations-load-more");
      expect(loadMoreLoading?.classList.contains("loading")).toBe(true);

      // Reset loading state
      useStore.getState().setLoadingMoreConversations(false);
      renderConversationsList();

      // Should no longer show loading
      const loadMoreDone = document.querySelector(".conversations-load-more");
      expect(loadMoreDone?.classList.contains("loading")).toBe(false);
    });

    it("keeps a conversation id with quotes inside its attributes", () => {
      const id = 'c1" data-evil="1';
      useStore.setState({ conversations: [createConversation(id, "Quoted")] });

      renderConversationsList();

      expect(document.querySelector("[data-evil]")).toBeNull();
      expect(
        document.querySelector<HTMLElement>(".conversation-item-wrapper")?.dataset.convId,
      ).toBe(id);
      expect(document.querySelector(".conversation-more")?.getAttribute("data-more-id")).toBe(id);
      expect(document.querySelector(".conversation-more-swipe")?.getAttribute("data-more-id")).toBe(
        id,
      );
    });

    it("keeps an archived conversation id with quotes inside its attributes", () => {
      const id = 'c1" data-evil="1';
      useStore.setState({
        isArchiveView: true,
        archivedConversations: [createConversation(id, "Quoted")],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          isLoadingMore: false,
        },
      });

      renderConversationsList();

      expect(document.querySelector("[data-evil]")).toBeNull();
      expect(
        document.querySelector(".conversation-more")?.getAttribute("data-more-archived-id"),
      ).toBe(id);
      expect(
        document.querySelector(".conversation-more-swipe")?.getAttribute("data-more-archived-id"),
      ).toBe(id);
    });

    it("shows archive menu item when archivedPagination.totalCount > 0", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active Chat")],
        archivedConversations: [createConversation("2", "Archived Chat")],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          isLoadingMore: false,
        },
      });

      renderUserInfo();
      renderConversationsList();

      const archiveItem = document.querySelector(".user-menu-archive");
      expect(archiveItem?.classList.contains("hidden")).toBe(false);
      expect(archiveItem?.querySelector(".archive-count")?.textContent).toBe("1");
    });

    it("renders archive entry when archivedConversations length > 0 with totalCount > 0", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active")],
        archivedConversations: [
          createConversation("arch-1", "Old Chat"),
          createConversation("arch-2", "Another Old Chat"),
        ],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 2,
          isLoadingMore: false,
        },
      });

      renderUserInfo();
      renderConversationsList();

      const archiveItem = document.querySelector(".user-menu-archive");
      expect(archiveItem?.classList.contains("hidden")).toBe(false);
      expect(archiveItem?.querySelector(".archive-count")?.textContent).toBe("2");
    });

    it("keeps the archive entry without a count when nothing is archived", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active Chat")],
        archivedConversations: [],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 0,
          isLoadingMore: false,
        },
      });

      renderUserInfo();
      renderConversationsList();

      const archiveItem = document.querySelector(".user-menu-archive");
      expect(archiveItem?.textContent?.trim()).toBe("Archive");
    });

    it("re-renders the trash entry badge on list render (after a delete)", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active Chat")],
        trashedConversations: [],
        trashPagination: { nextCursor: null, hasMore: false, totalCount: 0, isLoadingMore: false },
      });
      renderUserInfo();
      expect(document.querySelector(".trash-count")?.textContent).toBe("");

      // A delete adds the row to the trash store, then re-renders the list only
      useStore.getState().addTrashedConversation(createConversation("2", "Deleted"));
      renderConversationsList();

      const trashItem = document.querySelector(".user-menu-trash");
      expect(trashItem?.querySelector(".trash-count")?.textContent).toBe("1");
    });

    it("re-renders the trash entry badge when the last conversation was deleted", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Only Chat")],
        trashedConversations: [],
        trashPagination: { nextCursor: null, hasMore: false, totalCount: 0, isLoadingMore: false },
      });
      renderUserInfo();

      useStore.getState().addTrashedConversation(createConversation("1", "Only Chat"));
      useStore.setState({ conversations: [] });
      renderConversationsList();

      expect(document.querySelector(".trash-count")?.textContent).toBe("1");
    });

    it("renders archive view with back button and items when isArchiveView is true", () => {
      useStore.setState({
        conversations: [createConversation("1", "Active")],
        archivedConversations: [createConversation("arch-1", "Archived Chat")],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          isLoadingMore: false,
        },
        isArchiveView: true,
      });

      renderConversationsList();

      const header = document.querySelector(".archive-view-header");
      expect(header).not.toBeNull();
      const backBtn = document.querySelector(".archive-back-btn");
      expect(backBtn).not.toBeNull();
      const unarchiveBtn = document.querySelector(".conversation-unarchive-swipe");
      expect(unarchiveBtn).not.toBeNull();
      expect(unarchiveBtn?.getAttribute("data-unarchive-id")).toBe("arch-1");
    });

    it("renders unarchive button for each archived item in archive view", () => {
      useStore.setState({
        conversations: [createConversation("1", "Active")],
        archivedConversations: [
          createConversation("a1", "Archived One"),
          createConversation("a2", "Archived Two"),
        ],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 2,
          isLoadingMore: false,
        },
        isArchiveView: true,
      });

      renderConversationsList();

      const unarchiveBtns = document.querySelectorAll(".conversation-unarchive-swipe");
      expect(unarchiveBtns.length).toBe(2);
      expect(unarchiveBtns[0]?.getAttribute("data-unarchive-id")).toBe("a1");
      expect(unarchiveBtns[1]?.getAttribute("data-unarchive-id")).toBe("a2");
    });

    it("does not render archived items in normal view (only archive menu item)", () => {
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active")],
        archivedConversations: [createConversation("arch-1", "Archived Chat")],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 1,
          isLoadingMore: false,
        },
        isArchiveView: false,
      });

      renderUserInfo();
      renderConversationsList();

      // Archive shows as a user-menu item but items should not be visible
      const archiveItem = document.querySelector(".user-menu-archive");
      expect(archiveItem?.classList.contains("hidden")).toBe(false);
      const unarchiveBtn = document.querySelector(".conversation-unarchive-swipe");
      expect(unarchiveBtn).toBeNull();
    });

    it("shows archive entry with totalCount even when local list is empty", () => {
      // totalCount > 0 but archivedConversations not yet loaded
      useStore.setState({
        user: createUser(),
        conversations: [createConversation("1", "Active")],
        archivedConversations: [],
        archivedPagination: {
          nextCursor: null,
          hasMore: false,
          totalCount: 3,
          isLoadingMore: false,
        },
      });

      renderUserInfo();
      renderConversationsList();

      const archiveItem = document.querySelector(".user-menu-archive");
      expect(archiveItem?.classList.contains("hidden")).toBe(false);
      expect(archiveItem?.querySelector(".archive-count")?.textContent).toBe("3");
    });

    it("loader state persists correctly after re-render", () => {
      useStore.setState({
        conversations: [createConversation("1", "Test")],
        conversationsPagination: {
          nextCursor: "cursor-123",
          hasMore: true,
          totalCount: 10,
          isLoadingMore: true, // Start in loading state
        },
      });

      renderConversationsList();

      // Should show loading
      const loadMore = document.querySelector(".conversations-load-more");
      expect(loadMore?.classList.contains("loading")).toBe(true);

      // Re-render without changing state
      renderConversationsList();

      // Should still show loading (regression: state should persist)
      const loadMoreAfterRerender = document.querySelector(".conversations-load-more");
      expect(loadMoreAfterRerender?.classList.contains("loading")).toBe(true);
      expect(useStore.getState().conversationsPagination.isLoadingMore).toBe(true);
    });
  });

  describe("agents entry badges", () => {
    function renderWithCounts(unread: number, waiting: number): HTMLElement | null {
      useStore.setState({
        user: createUser(),
        commandCenterData: {
          jobs: [],
          pending_approvals: [],
          total_unread: unread,
          jobs_waiting: waiting,
          jobs_with_errors: 0,
          stats: {
            days: 7,
            total_runs: 0,
            total_completed: 0,
            total_failed: 0,
            total_cost_display: "",
          },
        },
      });
      renderConversationsList();
      return document.querySelector(".agents-entry");
    }

    it("shows a single badge - waiting approvals win over unread", () => {
      const entry = renderWithCounts(5, 1);
      expect(entry?.querySelectorAll(".unread-badge, .waiting-badge")).toHaveLength(1);
      expect(entry?.querySelector(".waiting-badge")?.textContent).toBe("1");
      expect(entry?.getAttribute("title")).toContain("5 unread messages");
    });

    it("shows the unread badge when nothing waits for approval", () => {
      const entry = renderWithCounts(5, 0);
      expect(entry?.querySelector(".unread-badge")?.textContent).toBe("5");
      expect(entry?.querySelector(".waiting-badge")).toBeNull();
    });
  });

  describe("renderUserInfo", () => {
    it("offers the Admin entry only to admins", () => {
      useStore.setState({ user: createUser() });
      renderUserInfo();
      expect(document.getElementById("admin-btn")).toBeNull();

      useStore.setState({ user: { ...createUser(), is_admin: true } });
      renderUserInfo();
      expect(document.getElementById("admin-btn")?.textContent).toContain("Admin");
    });

    it("renders empty when no user", () => {
      renderUserInfo();

      const container = document.getElementById("user-info");
      expect(container?.innerHTML).toBe("");
    });

    it("renders user profile with name", async () => {
      useStore.setState({ user: createUser() });

      renderUserInfo();

      const container = document.getElementById("user-info");
      expect(container?.innerHTML).toContain("Test User");
      expect(container?.innerHTML).toContain("user-avatar");
    });

    it("renders logout button", () => {
      useStore.setState({ user: createUser() });

      renderUserInfo();

      const logoutBtn = document.getElementById("logout-btn");
      expect(logoutBtn).not.toBeNull();
    });

    it("renders the user menu items and no spending", () => {
      useStore.setState({ user: createUser() });

      renderUserInfo();

      expect(document.getElementById("user-menu-btn")?.textContent).not.toMatch(/\d/);
      expect(document.getElementById("user-menu-btn")).not.toBeNull();
      expect(document.getElementById("settings-btn")).not.toBeNull();
      expect(document.getElementById("cost-history-btn")).not.toBeNull();
      expect(document.querySelector(".user-menu-archive")).not.toBeNull();
    });

    it("escapes HTML in user name", () => {
      useStore.setState({
        user: { ...createUser(), name: "<b>Bold Name</b>" },
      });

      renderUserInfo();

      // Check that the displayed user name text is escaped (not rendered as HTML)
      const userName = document.querySelector(".user-name");
      expect(userName?.innerHTML).toContain("&lt;b&gt;");
      expect(userName?.textContent).toBe("<b>Bold Name</b>");
    });

    it("falls back to email if no name", () => {
      useStore.setState({
        user: { ...createUser(), name: "" },
      });

      renderUserInfo();

      const container = document.getElementById("user-info");
      expect(container?.innerHTML).toContain("test@example.com");
    });
  });

  describe("no-op re-renders", () => {
    // Sync polls and the time refresh re-render constantly: an unchanged
    // list must keep its nodes (scroll position, hover, a pressed row)
    const row = (id: string) => document.querySelector(`[data-conv-id="${id}"]`);

    beforeEach(() => {
      useStore.setState({
        conversations: [createConversation("1", "First"), createConversation("2", "Second")],
      });
      renderConversationsList();
    });

    it("keeps the rows when nothing changed", () => {
      const first = row("1");
      useStore.setState({
        conversations: [createConversation("1", "First"), createConversation("2", "Second")],
      });
      renderConversationsList();
      expect(row("1")).toBe(first);
    });

    it("re-renders when a row changed", () => {
      const first = row("1");
      useStore.setState({
        conversations: [createConversation("1", "Renamed"), createConversation("2", "Second")],
      });
      renderConversationsList();
      expect(row("1")).not.toBe(first);
      expect(row("1")?.querySelector(".conversation-title")?.textContent).toBe("Renamed");
    });

    it("compares against what it wrote, not the live rows", () => {
      // A class toggled on the live row (setActiveConversation) is not a change of the list
      const first = row("1");
      setActiveConversation("1");
      renderConversationsList();
      expect(row("1")).toBe(first);
    });

    it("re-renders after another view wrote to the container", () => {
      document.getElementById("conversations-list")!.replaceChildren(document.createElement("p"));
      renderConversationsList();
      expect(row("1")).not.toBeNull();
    });
  });

  describe("initSidebarTimeRefresh", () => {
    afterEach(() => {
      cleanupSidebarTimeRefresh();
      vi.useRealTimers();
    });

    it("refreshes stale relative-time labels periodically", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-06-01T12:00:00Z"));

      const conv = createConversation("1", "Test");
      conv.updated_at = "2024-06-01T11:59:30.000Z"; // 30s ago -> "now"
      useStore.setState({ conversations: [conv] });
      renderConversationsList();
      expect(document.querySelector(".conversation-time")?.textContent?.trim()).toBe("now");

      initSidebarTimeRefresh();
      // After 5 minutes the label must have aged even though no store
      // change or sync poll triggered a re-render
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(document.querySelector(".conversation-time")?.textContent?.trim()).toBe("5m");
    });

    it("does not refresh while the tab is hidden", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-06-01T12:00:00Z"));

      const conv = createConversation("1", "Test");
      conv.updated_at = "2024-06-01T11:59:30.000Z";
      useStore.setState({ conversations: [conv] });
      renderConversationsList();

      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      initSidebarTimeRefresh();
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(document.querySelector(".conversation-time")?.textContent?.trim()).toBe("now");
    });
  });

  describe("setActiveConversation", () => {
    beforeEach(() => {
      useStore.setState({
        conversations: [createConversation("1", "First"), createConversation("2", "Second")],
      });
      renderConversationsList();
    });

    it("sets active class on correct conversation", () => {
      setActiveConversation("1");

      const wrapper1 = document.querySelector('[data-conv-id="1"]');
      const wrapper2 = document.querySelector('[data-conv-id="2"]');

      expect(wrapper1?.classList.contains("active")).toBe(true);
      expect(wrapper2?.classList.contains("active")).toBe(false);
    });

    it("removes active class from previous active", () => {
      setActiveConversation("1");
      setActiveConversation("2");

      const wrapper1 = document.querySelector('[data-conv-id="1"]');
      const wrapper2 = document.querySelector('[data-conv-id="2"]');

      expect(wrapper1?.classList.contains("active")).toBe(false);
      expect(wrapper2?.classList.contains("active")).toBe(true);
    });

    it("removes all active classes when null", () => {
      setActiveConversation("1");
      setActiveConversation(null);

      const activeItems = document.querySelectorAll(".active");
      expect(activeItems.length).toBe(0);
    });
  });

  describe("toggleSidebar", () => {
    it("toggles sidebar open state in store", () => {
      expect(useStore.getState().isSidebarOpen).toBe(false);

      toggleSidebar();
      expect(useStore.getState().isSidebarOpen).toBe(true);

      toggleSidebar();
      expect(useStore.getState().isSidebarOpen).toBe(false);
    });

    it("adds open class to sidebar when opened", () => {
      toggleSidebar();

      const sidebar = document.getElementById("sidebar");
      expect(sidebar?.classList.contains("open")).toBe(true);
    });

    it("creates overlay when opened", () => {
      toggleSidebar();

      const overlay = document.querySelector(".sidebar-overlay");
      expect(overlay).not.toBeNull();
      expect(overlay?.classList.contains("visible")).toBe(true);
    });

    it("removes open class when closed", () => {
      toggleSidebar(); // Open
      toggleSidebar(); // Close

      const sidebar = document.getElementById("sidebar");
      expect(sidebar?.classList.contains("open")).toBe(false);
    });
  });

  describe("closeSidebar", () => {
    it("closes sidebar", () => {
      toggleSidebar(); // Open
      closeSidebar();

      expect(useStore.getState().isSidebarOpen).toBe(false);
      const sidebar = document.getElementById("sidebar");
      expect(sidebar?.classList.contains("open")).toBe(false);
    });

    it("removes visible class from overlay", () => {
      toggleSidebar(); // Open - creates overlay
      closeSidebar();

      const overlay = document.querySelector(".sidebar-overlay");
      expect(overlay?.classList.contains("visible")).toBe(false);
    });
  });
});

describe("sidebar message previews toggle", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '<div id="conversations-list"></div>';
    useStore.setState({
      conversations: [
        {
          id: "c1",
          title: "Dinner plans",
          model: "m",
          created_at: "2026-08-22T10:00:00Z",
          updated_at: "2026-08-22T10:00:00Z",
          last_message_preview: "How about goulash?",
        },
      ],
      currentConversation: null,
    });
  });

  it("shows previews by default", () => {
    renderConversationsList();
    expect(document.querySelector(".conversation-preview")?.textContent).toBe("How about goulash?");
  });

  it("hides previews when the setting is disabled", async () => {
    const { setSidebarPreviewsEnabled } = await import("@/utils/preferences");
    setSidebarPreviewsEnabled(false);
    renderConversationsList();
    expect(document.querySelector(".conversation-preview")).toBeNull();
  });
});

describe("Sidebar list layout", () => {
  const conv = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
    id,
    title: id,
    model: "m",
    created_at: "2026-08-22T10:00:00Z",
    updated_at: "2026-08-22T10:00:00Z",
    ...extra,
  });

  const bikes: Project = {
    id: "p1",
    name: "Bikes",
    owner_id: "user-1",
    is_owner: true,
    shared: false,
    member_names: [],
    member_ids: ["user-1"],
    chat_count: 1,
    unread_count: 0,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    deleted_at: null,
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="conversations-list"></div>';
    resetStore();
  });

  const nav = (): HTMLElement | null =>
    document.querySelector("#conversations-list > #sidebar-nav:first-child");

  it("shows the list of places only to a signed-in user, with the planner once connected", () => {
    useStore.setState({ conversations: [conv("a")] });
    renderConversationsList();
    expect(nav()).toBeNull();

    useStore.setState({ user: createUser() });
    renderConversationsList();
    const row = nav() as HTMLElement;
    expect(row.querySelector(".planner-entry")).toBeNull();
    expect(row.querySelector(".agents-entry")).not.toBeNull();
    expect(row.querySelector(".sports-entry")).not.toBeNull();
    expect(row.querySelector(".language-entry")).not.toBeNull();

    useStore.setState({ user: { ...createUser(), todoist_connected: true } });
    renderConversationsList();
    expect(nav()?.querySelector(".planner-entry")).not.toBeNull();
  });

  it("draws the nav row of the list kept on the device before sign-in finishes", () => {
    // Without it the row would appear above the list once the user loads,
    // pushing the chats down while they may be tapped
    useStore.setState({ conversations: [conv("a")], isLoading: true });
    showCachedNav({ planner: true });
    renderConversationsList();
    const row = nav() as HTMLElement;
    expect(row.querySelector(".planner-entry")).not.toBeNull();
    expect(row.querySelector(".agents-entry")).not.toBeNull();
    expect(document.querySelector('[data-conv-id="a"]')).not.toBeNull();
    clearListCache();
    renderConversationsList();
    expect(nav()).toBeNull();
  });

  it("puts pinned conversations in their own group first", () => {
    useStore.setState({ conversations: [conv("a"), conv("b", { pinned: true })] });
    renderConversationsList();

    const list = document.getElementById("conversations-list") as HTMLElement;
    const labels = [...list.querySelectorAll(".conversation-group-label")].map(
      (l) => l.textContent,
    );
    expect(labels[0]).toBe("Pinned");
    const ids = [...list.querySelectorAll<HTMLElement>("[data-conv-id]")].map(
      (el) => el.dataset.convId,
    );
    expect(ids).toEqual(["b", "a"]);
  });

  it("hides unpinned project chats and keeps a pinned one in Pinned", () => {
    useStore.setState({
      conversations: [
        conv("a"),
        conv("b", { project_id: "p1" }),
        conv("c", { project_id: "p1", pinned: true }),
      ],
    });
    renderConversationsList();

    const list = document.getElementById("conversations-list") as HTMLElement;
    const ids = [...list.querySelectorAll<HTMLElement>("[data-conv-id]")].map(
      (el) => el.dataset.convId,
    );
    expect(ids).toEqual(["c", "a"]);
  });

  it("lists projects in their own group, with shared marker and unread dot", () => {
    const project = (id: string, name: string, extra: Partial<Project> = {}): Project => ({
      id,
      name,
      owner_id: "user-1",
      is_owner: true,
      shared: false,
      member_names: ["Test User"],
      member_ids: ["user-1"],
      chat_count: 1,
      unread_count: 0,
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      deleted_at: null,
      ...extra,
    });
    useStore.setState({
      conversations: [conv("a"), conv("b", { project_id: "p2", unreadCount: 2 })],
      projects: [
        project("p1", "Bikes", { shared: true, member_names: ["Test User", "Jana"] }),
        project("p2", "Home"),
      ],
      isProjectView: true,
      activeProjectId: "p1",
    });
    renderConversationsList();

    const list = document.getElementById("conversations-list") as HTMLElement;
    expect(list.querySelector(".sidebar-section-toggle")?.textContent).toContain("Projects");
    expect(list.querySelector(".sidebar-section-toggle")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    const rows = [...list.querySelectorAll<HTMLElement>(".project-item")];
    expect(rows.map((r) => r.dataset.projectId)).toEqual(["p1", "p2"]);
    expect(rows[0]?.classList.contains("active")).toBe(true);
    expect(rows[0]?.querySelector(".project-item-shared")).not.toBeNull();
    expect(rows[0]?.querySelector(".project-item-unread")).toBeNull();
    expect(rows[1]?.querySelector(".project-item-unread")).not.toBeNull();

    // Folded: the heading keeps the unread dot, and the choice is remembered
    toggleProjectsGroup();
    expect(list.querySelectorAll(".project-item")).toHaveLength(0);
    expect(list.querySelector(".sidebar-section-toggle .project-item-unread")).not.toBeNull();
    expect(localStorage.getItem("sidebar_projects_folded")).toBe("true");
    toggleProjectsGroup();
    expect(list.querySelectorAll(".project-item")).toHaveLength(2);
    useStore.setState({ projects: [], isProjectView: false, activeProjectId: null });
  });

  it("hides the places while the archive takes the whole height", () => {
    useStore.setState({ user: createUser(), conversations: [conv("a")] });
    renderConversationsList();
    expect(nav()).not.toBeNull();
    useStore.setState({ isArchiveView: true });
    renderConversationsList();
    expect(nav()).toBeNull();
    useStore.setState({ isArchiveView: false });
    renderConversationsList();
    expect(nav()).not.toBeNull();
  });

  it("marks one place at a time, and none once a chat opens", () => {
    useStore.setState({
      user: { ...createUser(), todoist_connected: true },
      conversations: [conv("a")],
    });
    renderConversationsList();
    const marked = () =>
      [...document.querySelectorAll<HTMLElement>(".nav-entry.active")].map(
        (el) => el.dataset.route,
      );
    setPlannerActive(true);
    setSportsActive(true);
    expect(marked()).toEqual(["sports"]);
    setActiveConversation("a");
    expect(marked()).toEqual([]);
  });

  it("names a pinned chat's project", () => {
    useStore.setState({
      conversations: [conv("a", { project_id: "p1", pinned: true })],
      projects: [bikes],
    });
    renderConversationsList();

    expect(
      document.querySelector('[data-conv-id="a"] .conversation-project')?.textContent?.trim(),
    ).toBe("Bikes");
    useStore.setState({ projects: [] });
  });

  it("marks the open chat's project in the Projects group, not while another view is open", () => {
    useStore.setState({
      conversations: [conv("a")],
      currentConversation: conv("b", { project_id: "p1" }),
      projects: [bikes],
    });
    renderConversationsList();
    expect(
      document.querySelector('.project-item[data-project-id="p1"]')?.classList.contains("active"),
    ).toBe(true);

    useStore.setState({ isStorageView: true });
    renderConversationsList();
    expect(
      document.querySelector('.project-item[data-project-id="p1"]')?.classList.contains("active"),
    ).toBe(false);
    useStore.setState({ projects: [], currentConversation: null, isStorageView: false });
  });

  it("shows no Projects group without projects", () => {
    useStore.setState({ conversations: [conv("a")], projects: [] });
    renderConversationsList();
    expect(document.querySelector(".project-item")).toBeNull();
  });

  it("does not highlight the special view conversation as a row", () => {
    useStore.setState({
      conversations: [conv("a")],
      currentConversation: conv("a"),
      isPlannerView: true,
    });
    renderConversationsList();
    expect(document.querySelector(".conversation-item-wrapper.active")).toBeNull();

    useStore.setState({ isPlannerView: false });
    renderConversationsList();
    expect(document.querySelector(".conversation-item-wrapper.active")).not.toBeNull();
  });

  it("caps the unread badge at 99+", () => {
    useStore.setState({
      conversations: [conv("a", { unreadCount: 150 }), conv("b", { unreadCount: 0 })],
    });
    renderConversationsList();
    expect(document.querySelector('[data-conv-id="a"] .unread-badge')?.textContent).toBe("99+");
    expect(document.querySelector('[data-conv-id="b"] .unread-badge')).toBeNull();
  });

  it("leaves the DOM alone when nothing changed", () => {
    useStore.setState({ conversations: [conv("a")] });
    renderConversationsList();
    const row = document.querySelector('[data-conv-id="a"]');
    renderConversationsList();
    expect(document.querySelector('[data-conv-id="a"]')).toBe(row);

    useStore.setState({ conversations: [conv("a", { title: "Renamed" })] });
    renderConversationsList();
    expect(document.querySelector('[data-conv-id="a"]')).not.toBe(row);
    expect(document.querySelector(".conversation-title")?.textContent).toBe("Renamed");
  });
});

describe("the phone drawer and the focus", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="app">
        <aside id="sidebar"><button id="row">Chat</button></aside>
        <main class="main"><button id="menu-btn">Menu</button></main>
      </div>`;
    resetStore();
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn() })),
    );
    initDrawerFocus();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const main = (): HTMLElement => document.querySelector<HTMLElement>(".main") as HTMLElement;

  it("holds the focus while open and gives it back to the menu button", () => {
    document.getElementById("menu-btn")?.focus();
    toggleSidebar();
    expect(main().inert).toBe(true);
    expect(document.activeElement?.id).toBe("sidebar");

    document.getElementById("row")?.focus();
    closeSidebar();
    expect(main().inert).toBe(false);
    expect(document.activeElement?.id).toBe("menu-btn");
  });

  it("closes on Escape, but not when a popup took the Escape first", () => {
    toggleSidebar();
    const taken = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    taken.preventDefault();
    document.dispatchEvent(taken);
    expect(useStore.getState().isSidebarOpen).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    expect(useStore.getState().isSidebarOpen).toBe(false);
  });

  it("leaves the page alone where the sidebar is not a drawer", () => {
    vi.stubGlobal("innerWidth", 1280);
    toggleSidebar();
    expect(main().inert).toBe(false);
  });
});
