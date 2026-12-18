/**
 * Version update notice
 *
 * When a new version of the app is available, a toast that stays until it
 * is acted on - pinned nearest the composer - offers Reload. It was a
 * full-width strip across the top until Dec 18 2026, which covered the
 * floating header and sidebar (Astra design QA).
 *
 * The initial version is injected into the HTML template by Flask
 * (data-version attribute on #app), avoiding an initial API call.
 * Subsequent version checks use the /api/version endpoint.
 */

import { version } from '../api/app';
import { useStore } from '../state/store';
import { REFRESH_ICON } from '../utils/icons';
import { showToast } from './Toast';
import { createLogger } from '../utils/logger';
import { STORAGE_KEY_VERSION_DISMISSED, VERSION_CHECK_INTERVAL_MS } from '../config';

const log = createLogger('version');

// Constants
const VERSION_CHECK_INTERVAL = VERSION_CHECK_INTERVAL_MS;
const DISMISSED_VERSION_KEY = STORAGE_KEY_VERSION_DISMISSED;

// UI-local (F2): the notice's toast while it shows
let noticeId: string | null = null;
// UI-local (F2): the update check's timer and throttle
let checkInterval: number | null = null;
let lastCheckTime = 0;

/**
 * Initialize the version banner
 * Creates the DOM element and starts version checking
 */
export function initVersionBanner(): void {
  // Read initial version from HTML (injected by Flask)
  const appElement = document.getElementById('app');
  const initialVersion = appElement?.dataset.version || null;

  // Store initial version in Zustand if we have one
  if (initialVersion) {
    const store = useStore.getState();
    if (!store.appVersion) {
      store.setAppVersion(initialVersion);
    }
  }

  startVersionChecking();
  setupVisibilityListener();
}

/** × on the notice: quiet for this version (a newer one shows again) */
function dismissNotice(): void {
  noticeId = null;
  useStore.getState().dismissVersionBanner();
  const serverVersion = localStorage.getItem(DISMISSED_VERSION_KEY + '-pending');
  if (serverVersion) {
    localStorage.setItem(DISMISSED_VERSION_KEY, serverVersion);
    localStorage.removeItem(DISMISSED_VERSION_KEY + '-pending');
  }
}

/**
 * Start periodic version checking
 */
function startVersionChecking(): void {
  // Check if we need to check immediately (e.g., after PWA resume)
  const now = Date.now();
  if (now - lastCheckTime >= VERSION_CHECK_INTERVAL) {
    void checkForNewVersion();
  }

  // Clear any existing interval
  if (checkInterval) {
    clearInterval(checkInterval);
  }

  // Start periodic checks
  checkInterval = window.setInterval(checkForNewVersion, VERSION_CHECK_INTERVAL);
}

/**
 * Stop version checking (when tab is hidden)
 */
function stopVersionChecking(): void {
  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }
}

/**
 * Check for new version from API
 */
async function checkForNewVersion(): Promise<void> {
  lastCheckTime = Date.now();

  try {
    const { version: serverVersion } = await version.get();
    if (!serverVersion) return;

    const store = useStore.getState();

    // If we don't have an initial version stored, this is first load
    // (shouldn't happen normally since we read from HTML, but handle gracefully)
    if (!store.appVersion) {
      store.setAppVersion(serverVersion);
      return;
    }

    // Compare versions
    if (serverVersion !== store.appVersion) {
      log.info('New version available', { current: store.appVersion, server: serverVersion });
      store.setNewVersionAvailable(true);

      // Store pending version for dismiss tracking
      localStorage.setItem(DISMISSED_VERSION_KEY + '-pending', serverVersion);

      // Check if this version was already dismissed
      const dismissedVersion = localStorage.getItem(DISMISSED_VERSION_KEY);
      if (dismissedVersion !== serverVersion) {
        // New version since last dismiss, show banner
        showVersionBanner();
      } else if (!store.versionBannerDismissed) {
        // Same dismissed version but banner wasn't dismissed in this session
        showVersionBanner();
      }
    }
  } catch (error) {
    // Silently ignore version check errors
    log.debug('Version check failed', { error });
  }
}

/** Show the notice, once however often the server is polled. */
function showVersionBanner(): void {
  if (noticeId) return;
  noticeId = showToast({
    type: 'info',
    message: 'New version available',
    icon: REFRESH_ICON,
    action: { label: 'Reload', onClick: () => window.location.reload() },
    duration: 0,
    pinned: true,
    dismissLabel: 'Dismiss update',
    onDismiss: dismissNotice,
  });
}

/**
 * Handle visibility changes to pause/resume polling
 * For PWA: check immediately on refocus if last check was > 5 minutes ago
 */
function setupVisibilityListener(): void {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopVersionChecking();
    } else {
      // When becoming visible, check if we need to check immediately
      const now = Date.now();
      if (now - lastCheckTime >= VERSION_CHECK_INTERVAL) {
        // More than 5 minutes since last check, check immediately
        void checkForNewVersion();
      }
      startVersionChecking();
    }
  });
}

// Expose test helper on window for development/testing
// Usage in browser console: window.__testVersionBanner()
if (typeof window !== 'undefined') {
  (window as Window & { __testVersionBanner?: () => void }).__testVersionBanner = () => {
    useStore.getState().setNewVersionAvailable(true);
    showVersionBanner();
    log.info('Version banner shown for testing');
  };
}