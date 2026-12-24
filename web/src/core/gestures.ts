/**
 * Gestures module.
 * Handles touch gestures and swipe handling for mobile.
 */

import { toggleSidebar, closeSidebar } from '../components/SidebarDrawer';
import { getElementById } from '../utils/dom';
import { createSwipeHandler, isTouchDevice, resetSwipeStates, type SwipeHandlers } from '../gestures/swipe';
import { hapticTick } from '../utils/haptics';
import { useStore } from '../state/store';
import { SIDEBAR_EDGE_SWIPE_ZONE_PX, SWIPE_THRESHOLD_PX } from '../config';

// Constants
const SWIPE_THRESHOLD = SWIPE_THRESHOLD_PX;
const SWIPE_DISTANCE = 160; // 2 buttons x 80px (more, archive/unarchive)
const EDGE_ZONE = SIDEBAR_EDGE_SWIPE_ZONE_PX;

type ActiveSwipeType = 'none' | 'conversation' | 'sidebar';

/** Gesture state shared by the conversation-row and sidebar swipes. */
interface SwipeState {
  activeSwipeType: ActiveSwipeType;
}

/** The conversation-row swipe; shares the active swipe type with the sidebar's. */
function createConversationSwipe(swipe: SwipeState): SwipeHandlers {
  return createSwipeHandler({
    shouldStart: (e) => {
      if (swipe.activeSwipeType === 'sidebar') return false;
      // Selection mode (bulk delete): rows toggle on tap, no swipe actions
      if (useStore.getState().isSelecting) return false;
      const wrapper = (e.target as HTMLElement).closest('.conversation-item-wrapper');
      if (!wrapper) {
        resetSwipeStates();
        return false;
      }
      // Prevent starting new swipe if clicking action buttons
      if ((e.target as HTMLElement).closest('.conversation-more-swipe')) return false;
      if ((e.target as HTMLElement).closest('.conversation-archive-swipe')) return false;
      if ((e.target as HTMLElement).closest('.conversation-delete-swipe')) return false;
      if ((e.target as HTMLElement).closest('.conversation-unarchive-swipe')) return false;
      // Note: We set activeSwipeType in onSwipeMove (when actual swiping starts),
      // not here, to avoid blocking sidebar swipes after a tap (non-swipe touch)
      return true;
    },
    getTarget: (e) => {
      const wrapper = (e.target as HTMLElement).closest('.conversation-item-wrapper');
      return wrapper?.querySelector('.conversation-item') as HTMLElement | null;
    },
    getTransform: (deltaX, isOpen, { maxDistance }) => {
      if (isOpen && deltaX < 0) {
        const translateX = Math.max(deltaX + maxDistance, 0);
        return `translateX(-${translateX}px)`;
      } else if (!isOpen && deltaX > 0) {
        const translateX = Math.min(deltaX, maxDistance);
        return `translateX(-${translateX}px)`;
      }
      return null;
    },
    getInitialState: (target) => {
      return target?.closest('.conversation-item-wrapper')?.classList.contains('swiped') || false;
    },
    onSwipeMove: () => {
      // Mark as conversation swipe once actual swiping starts
      // This prevents sidebar swipes from interfering mid-gesture
      swipe.activeSwipeType = 'conversation';
    },
    onComplete: (target, deltaX) => {
      swipe.activeSwipeType = 'none';
      const wrapper = target.closest('.conversation-item-wrapper');
      if (!wrapper) return;

      const isOpen = wrapper.classList.contains('swiped');
      if (isOpen && deltaX < -SWIPE_THRESHOLD) {
        wrapper.classList.remove('swiped');
      } else if (!isOpen && deltaX > SWIPE_THRESHOLD) {
        resetSwipeStates(wrapper as HTMLElement);
        wrapper.classList.add('swiped');
        hapticTick();
      }
    },
    onSnapBack: (target) => {
      swipe.activeSwipeType = 'none';
      const wrapper = target.closest('.conversation-item-wrapper');
      wrapper?.classList.remove('swiped');
    },
    threshold: SWIPE_THRESHOLD,
    maxDistance: SWIPE_DISTANCE,
  });
}

/** The sidebar edge/close swipe handlers; share the active swipe type with the rows'. */
function createSidebarSwipeHandlers(
  sidebar: HTMLElement,
  swipe: SwipeState
): {
  handleSidebarTouchStart: (e: TouchEvent) => void;
  handleSidebarTouchMove: (e: TouchEvent) => void;
  handleSidebarTouchEnd: () => void;
  handleSidebarTouchCancel: () => void;
} {
  let sidebarSwipeStartX = 0;
  let sidebarSwipeStartY = 0;
  let sidebarSwipeCurrentX = 0;
  let isSidebarSwiping = false;
  const sidebarWidth = 280; // matches CSS --sidebar-width

  const handleSidebarTouchStart = (e: TouchEvent): void => {
    if (swipe.activeSwipeType === 'conversation') return;

    const touch = e.touches[0];
    if (!touch) return;
    const target = e.target as HTMLElement;
    const startX = touch.clientX;
    const isSidebarOpen = sidebar.classList.contains('open');

    // Don't start sidebar swipe if touching a conversation item (let conversation swipe handle it)
    if (target.closest('.conversation-item-wrapper')) {
      // Reset activeSwipeType if it was stuck on 'sidebar' from a previous incomplete swipe
      if (swipe.activeSwipeType === 'sidebar') {
        swipe.activeSwipeType = 'none';
      }
      return;
    }

    // Start swipe if:
    // - Closed: in edge zone (swipe right to open)
    // - Open: anywhere on sidebar or overlay (swipe left to close)
    const shouldStartSwipe = isSidebarOpen
      ? target.closest('.sidebar') || target.closest('.sidebar-overlay')
      : startX < EDGE_ZONE;

    if (shouldStartSwipe) {
      sidebarSwipeStartX = startX;
      sidebarSwipeStartY = touch.clientY;
      sidebarSwipeCurrentX = startX;
      isSidebarSwiping = false;
      swipe.activeSwipeType = 'sidebar';
    } else {
      // Reset if we're not starting a sidebar swipe
      if (swipe.activeSwipeType === 'sidebar') {
        swipe.activeSwipeType = 'none';
      }
    }
  };

  const handleSidebarTouchMove = (e: TouchEvent): void => {
    const touch = e.touches[0];
    if (swipe.activeSwipeType !== 'sidebar' || !touch) return;

    sidebarSwipeCurrentX = touch.clientX;
    const deltaX = sidebarSwipeCurrentX - sidebarSwipeStartX;
    const deltaY = touch.clientY - sidebarSwipeStartY;
    const isSidebarOpen = sidebar.classList.contains('open');
    const clearlyVertical = Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 10;

    // Edge-OPEN gesture (sidebar closed => the touch started in the left edge
    // zone, gated in touchstart): iOS Safari's native swipe-back commits
    // within the first few px, BEFORE a 10px horizontal threshold could claim
    // the gesture - so from the very-left edge the page navigated back. Bail
    // to native scrolling only once the drag is clearly vertical; otherwise
    // treat every move as the open-swipe and suppress the back-swipe below.
    if (!isSidebarOpen && !isSidebarSwiping && clearlyVertical) {
      swipe.activeSwipeType = 'none';
      return;
    }

    if (!isSidebarSwiping && Math.abs(deltaX) > 10 && Math.abs(deltaX) >= Math.abs(deltaY)) {
      isSidebarSwiping = true;
    }

    // Suppress Safari's native left-edge swipe-back (and native scroll):
    // - edge-open: from the FIRST move (until proven vertical above), so the
    //   very-edge case can't sneak a back-navigation in before the threshold;
    // - close: once the drag is clearly horizontal.
    // Requires the listener to be passive:false (see registration below).
    if ((!isSidebarOpen || isSidebarSwiping) && e.cancelable) {
      e.preventDefault();
    }

    if (isSidebarSwiping) {
      let translateX: number;

      if (isSidebarOpen) {
        // Sidebar is open - allow swiping left to close
        translateX = Math.max(Math.min(deltaX, 0), -sidebarWidth);
      } else {
        // Sidebar is closed - allow swiping right to open
        translateX = Math.min(Math.max(deltaX - sidebarWidth, -sidebarWidth), 0);
      }

      sidebar.style.transform = `translateX(${translateX}px)`;
      sidebar.style.transition = 'none';
      sidebar.classList.add('dragging'); // a closed drawer is hidden
    }
  };

  const handleSidebarTouchEnd = (): void => {
    if (swipe.activeSwipeType !== 'sidebar') return;

    const deltaX = sidebarSwipeCurrentX - sidebarSwipeStartX;
    const isSidebarOpen = sidebar.classList.contains('open');

    sidebar.style.transform = '';
    sidebar.style.transition = '';
    sidebar.classList.remove('dragging');

    if (isSidebarSwiping) {
      if (isSidebarOpen && deltaX < -SWIPE_THRESHOLD) {
        // Close sidebar
        closeSidebar();
      } else if (!isSidebarOpen && deltaX > SWIPE_THRESHOLD) {
        // Open sidebar
        toggleSidebar();
      }
    }

    isSidebarSwiping = false;
    swipe.activeSwipeType = 'none';
  };

  // Handle touch cancel (iOS Safari can cancel touches during gestures)
  const handleSidebarTouchCancel = (): void => {
    sidebar.style.transform = '';
    sidebar.style.transition = '';
    sidebar.classList.remove('dragging');
    isSidebarSwiping = false;
    swipe.activeSwipeType = 'none';
  };

  return { handleSidebarTouchStart, handleSidebarTouchMove, handleSidebarTouchEnd, handleSidebarTouchCancel };
}

/**
 * Setup touch gestures for mobile devices.
 */
export function setupTouchGestures(): void {
  if (!isTouchDevice()) return;

  const conversationsList = getElementById('conversations-list');
  const sidebar = getElementById('sidebar');
  const main = document.querySelector<HTMLElement>('.main');

  if (!conversationsList || !sidebar || !main) return;

  // Track active swipe type to prevent conflicts
  const swipe: SwipeState = { activeSwipeType: 'none' };

  // Swipe to reveal rename and delete on conversations
  const conversationSwipe = createConversationSwipe(swipe);

  conversationsList.addEventListener('touchstart', conversationSwipe.handleTouchStart, { passive: true });
  conversationsList.addEventListener('touchmove', conversationSwipe.handleTouchMove, { passive: true });
  conversationsList.addEventListener('touchend', conversationSwipe.handleTouchEnd, { passive: true });
  conversationsList.addEventListener('touchcancel', conversationSwipe.handleTouchCancel, { passive: true });
  // A project page's chat rows are the sidebar's rows: they swipe the same way
  const messages = getElementById('messages');
  if (messages) {
    messages.addEventListener('touchstart', conversationSwipe.handleTouchStart, { passive: true });
    messages.addEventListener('touchmove', conversationSwipe.handleTouchMove, { passive: true });
    messages.addEventListener('touchend', conversationSwipe.handleTouchEnd, { passive: true });
    messages.addEventListener('touchcancel', conversationSwipe.handleTouchCancel, { passive: true });
  }

  // Sidebar edge swipe - swipe from left edge to open, swipe left to close
  const { handleSidebarTouchStart, handleSidebarTouchMove, handleSidebarTouchEnd, handleSidebarTouchCancel } =
    createSidebarSwipeHandlers(sidebar, swipe);

  // Attach sidebar swipe to main area (for edge swipe to open).
  // touchmove is passive:false so it can preventDefault the edge swipe and
  // suppress Safari's native swipe-back (see handleSidebarTouchMove).
  main.addEventListener('touchstart', handleSidebarTouchStart, { passive: true });
  main.addEventListener('touchmove', handleSidebarTouchMove, { passive: false });
  main.addEventListener('touchend', handleSidebarTouchEnd, { passive: true });
  main.addEventListener('touchcancel', handleSidebarTouchCancel, { passive: true });

  // Attach to sidebar itself (for swipe left to close)
  sidebar.addEventListener('touchstart', handleSidebarTouchStart, { passive: true });
  sidebar.addEventListener('touchmove', handleSidebarTouchMove, { passive: false });
  sidebar.addEventListener('touchend', handleSidebarTouchEnd, { passive: true });
  sidebar.addEventListener('touchcancel', handleSidebarTouchCancel, { passive: true });

  // Listen on document for overlay swipes and edge swipes
  document.addEventListener('touchstart', (e) => {
    const touch = e.touches[0];
    if (!touch) return;
    const target = e.target as HTMLElement;
    const startX = touch.clientX;
    // Handle overlay swipes or edge swipes outside sidebar
    if (target.closest('.sidebar-overlay') || (startX < EDGE_ZONE && !target.closest('.sidebar'))) {
      handleSidebarTouchStart(e);
    }
  }, { passive: true });

  document.addEventListener('touchmove', handleSidebarTouchMove, { passive: true });
  document.addEventListener('touchend', handleSidebarTouchEnd, { passive: true });
  document.addEventListener('touchcancel', handleSidebarTouchCancel, { passive: true });

  // Close swipe on outside touch
  document.addEventListener('touchstart', (e) => {
    if (!(e.target as HTMLElement).closest('.conversation-item-wrapper')) {
      resetSwipeStates();
    }
  }, { passive: true });
}
