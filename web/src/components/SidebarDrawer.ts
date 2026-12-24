/**
 * The sidebar as a drawer on small screens: opening, closing, its overlay and focus.
 */

import { getElementById } from '../utils/dom';
import { useStore } from '../state/store';
import { SIDEBAR_DRAWER_BELOW_PX } from '../config';

/**
 * Toggle sidebar visibility (mobile)
 */
export function toggleSidebar(): void {
  useStore.getState().toggleSidebar();
  updateSidebarVisibility();
}

/** Open the sidebar where it is a drawer */
export function openSidebar(): void {
  if (window.innerWidth < SIDEBAR_DRAWER_BELOW_PX && !useStore.getState().isSidebarOpen) toggleSidebar();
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
  const sidebar = getElementById<HTMLElement>('sidebar');
  const app = getElementById<HTMLDivElement>('app');
  if (!sidebar || !app) return;

  const { isSidebarOpen } = useStore.getState();
  const wasOpen = sidebar.classList.contains('open');

  if (isSidebarOpen) {
    sidebar.classList.add('open');
    // Create overlay for mobile
    let overlay = app.querySelector<HTMLDivElement>('.sidebar-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'sidebar-overlay';
      overlay.addEventListener('click', closeSidebar);
      app.appendChild(overlay);
    }
    overlay.classList.add('visible');
  } else {
    sidebar.classList.remove('open');
    const overlay = app.querySelector<HTMLDivElement>('.sidebar-overlay');
    overlay?.classList.remove('visible');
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
  const main = document.querySelector<HTMLElement>('.main');
  const drawerOpen = isOpen && isDrawer();
  if (main) main.inert = drawerOpen;
  if (drawerOpen) {
    if (!sidebar.contains(document.activeElement)) sidebar.focus({ preventScroll: true });
    return;
  }
  // Closing: focus in the drawer, or lost from it (its search blurs on Escape)
  const active = document.activeElement;
  const focusLeftWithIt = sidebar.contains(active) || active === document.body;
  if (wasOpen && isDrawer() && focusLeftWithIt) getElementById('menu-btn')?.focus({ preventScroll: true });
}

/** Escape closes the drawer (after any popup in it); widening past the
 * drawer breakpoint lets go of the page behind it. */
export function initDrawerFocus(): void {
  const sidebar = getElementById<HTMLElement>('sidebar');
  if (!sidebar) return;
  sidebar.tabIndex = -1;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !isDrawer()) return;
    if (!useStore.getState().isSidebarOpen) return;
    e.preventDefault();
    closeSidebar();
  });
  window.matchMedia(`(min-width: ${SIDEBAR_DRAWER_BELOW_PX}px)`).addEventListener('change', () => {
    const { isSidebarOpen } = useStore.getState();
    updateDrawerFocus(sidebar, isSidebarOpen, isSidebarOpen);
  });
}
