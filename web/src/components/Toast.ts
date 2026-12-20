/**
 * Toast notification component for displaying transient messages.
 *
 * Usage:
 *   import { showToast, initToast } from './components/Toast';
 *
 *   // Initialize once on app startup
 *   initToast();
 *
 *   // Show notifications
 *   showToast({ type: 'success', message: 'Saved!' });
 *   showToast({ type: 'error', message: 'Failed to save.' });
 *   showToast({
 *     type: 'error',
 *     message: 'Connection lost.',
 *     action: { label: 'Retry', onClick: () => reconnect() }
 *   });
 */

import { useStore } from '../state/store';
import type { Notification } from '../state/slices/ui';
import { hapticError } from '../utils/haptics';
import { createElement } from '../utils/dom';
import { ALERT_CIRCLE_ICON, CLOSE_ICON, CHECK_ICON, WARNING_ICON, INFO_ICON, createIconElement, setIcon, type IconHtml } from '../utils/icons';
import { TOAST_ACTION_DURATION_MS, TOAST_DEFAULT_DURATION_MS } from '../config';

// Default duration in milliseconds (0 = persistent)
const DEFAULT_DURATION = TOAST_DEFAULT_DURATION_MS;

// Cap the visible stack; older toasts collapse into a "+N more" indicator
// and surface as newer ones dismiss
const MAX_VISIBLE_TOASTS = 3;

// Icons for each notification type
const TYPE_ICONS: Record<string, IconHtml> = {
  success: CHECK_ICON,
  error: ALERT_CIRCLE_ICON,
  warning: WARNING_ICON,
  info: INFO_ICON,
};

// Toast container element
let toastContainer: HTMLDivElement | null = null;

// Track active toast timeouts for cleanup
const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Initialize the toast notification system.
 * Call this once during app initialization.
 */
export function initToast(): void {
  // Create container if it doesn't exist
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  // Subscribe to store changes
  useStore.subscribe(
    (state) => state.notifications,
    (notifications) => {
      renderToasts(notifications);
    }
  );

  // Handle click events via delegation
  toastContainer.addEventListener('click', handleToastClick);

  // Clean up timeouts on page unload to prevent memory leaks
  window.addEventListener('beforeunload', cleanupToastTimeouts);
}

/**
 * Clean up all toast timeouts (called on page unload).
 */
function cleanupToastTimeouts(): void {
  toastTimeouts.forEach((timeout) => clearTimeout(timeout));
  toastTimeouts.clear();
}

/**
 * How long a toast stays when the caller doesn't say.
 *
 * A problem that offers a fix (error/warning + Retry/Refresh) stays until
 * dismissed - the user still needs to act. A confirmation that offers an
 * optional action (success/info + Undo) auto-hides, just a bit later than
 * a plain toast so the button is reachable.
 */
function defaultDuration(type: Notification['type'], hasAction: boolean): number {
  if (!hasAction) return DEFAULT_DURATION;
  return type === 'error' || type === 'warning' ? 0 : TOAST_ACTION_DURATION_MS;
}

/**
 * Show a toast notification.
 */
export function showToast(options: {
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  action?: { label: string; onClick: () => void };
  duration?: number;
  pinned?: boolean;
  icon?: IconHtml;
  onDismiss?: () => void;
  dismissLabel?: string;
}): string {
  const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const duration = options.duration ?? defaultDuration(options.type, options.action !== undefined);

  // Errors are rare and important - back them with a haptic buzz
  if (options.type === 'error') hapticError();

  useStore.getState().addNotification({
    id,
    type: options.type,
    message: options.message,
    ...(options.action && { action: options.action }),
    duration,
    ...(options.pinned && { pinned: true }),
    ...(options.icon && { icon: options.icon }),
    ...(options.onDismiss && { onDismiss: options.onDismiss }),
    ...(options.dismissLabel && { dismissLabel: options.dismissLabel }),
  });

  // Auto-dismiss after duration (if not persistent)
  if (duration > 0) {
    const timeout = setTimeout(() => {
      dismissToast(id);
    }, duration);
    toastTimeouts.set(id, timeout);
  }

  return id;
}

/**
 * Dismiss a toast notification.
 */
export function dismissToast(id: string): void {
  // Clear any pending timeout
  const timeout = toastTimeouts.get(id);
  if (timeout) {
    clearTimeout(timeout);
    toastTimeouts.delete(id);
  }

  // Start exit animation
  const toastEl = document.querySelector(`[data-toast-id="${id}"]`);
  if (toastEl) {
    toastEl.classList.add('toast-exit');
    // Remove from store after animation completes
    setTimeout(() => {
      useStore.getState().dismissNotification(id);
    }, 200); // Match CSS animation duration
  } else {
    // No element found, just remove from store
    useStore.getState().dismissNotification(id);
  }
}

/**
 * Dismiss all toast notifications.
 */
export function dismissAllToasts(): void {
  const notifications = useStore.getState().notifications;
  notifications.forEach((n) => dismissToast(n.id));
}

/**
 * Handle click events on toasts.
 */
function handleToastClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;

  // Handle dismiss button click
  const dismissBtn = target.closest('.toast-dismiss');
  if (dismissBtn) {
    const toastEl = dismissBtn.closest('[data-toast-id]');
    const id = toastEl?.getAttribute('data-toast-id');
    if (id) {
      useStore.getState().notifications.find((n) => n.id === id)?.onDismiss?.();
      dismissToast(id);
    }
    return;
  }

  // Handle action button click
  const actionBtn = target.closest('.toast-action');
  if (actionBtn) {
    const toastEl = actionBtn.closest('[data-toast-id]');
    // Still clickable during its exit animation: a double tap on Undo
    // would run the action twice
    if (toastEl?.classList.contains('toast-exit')) return;
    const id = toastEl?.getAttribute('data-toast-id');
    if (id) {
      const notification = useStore
        .getState()
        .notifications.find((n) => n.id === id);
      if (notification?.action?.onClick) {
        notification.action.onClick();
        dismissToast(id);
      }
    }
    return;
  }
}

/**
 * Render all toasts to the container.
 */
function renderToasts(notifications: Notification[]): void {
  if (!toastContainer) return;

  // A pinned toast (the update notice) sits nearest the composer and
  // never counts against the cap
  const pinned = notifications.filter((n) => n.pinned);
  const ordinary = notifications.filter((n) => !n.pinned);
  const visible = ordinary.slice(-MAX_VISIBLE_TOASTS);
  const hiddenCount = ordinary.length - visible.length;
  const overflow =
    hiddenCount > 0 &&
    createElement('div', { class: 'toast toast-overflow' }, [
      `+${hiddenCount} more notification${hiddenCount === 1 ? '' : 's'}`,
    ]);

  // Build the visible toasts
  const toasts = [...visible, ...pinned].map((n) => {
    const dismiss = createElement('button', { class: 'toast-dismiss', 'aria-label': n.dismissLabel ?? 'Dismiss' });
    setIcon(dismiss, CLOSE_ICON);
    // Lasting (no timeout, or pinned): the thread keeps room for it (core/notice-insets)
    const lasting = n.pinned || n.duration === 0;
    const attrs = {
      class: `toast toast-${n.type}${n.pinned ? ' toast-pinned' : ''}${lasting ? ' toast-lasting' : ''}`,
      'data-toast-id': n.id,
    };
    return createElement('div', { ...attrs, role: n.pinned ? 'status' : 'alert' }, [
      createIconElement('toast-icon', n.icon ?? TYPE_ICONS[n.type] ?? INFO_ICON),
      createElement('span', { class: 'toast-message' }, [n.message]),
      n.action && createElement('button', { class: 'toast-action' }, [n.action.label]),
      dismiss,
    ]);
  });

  toastContainer.replaceChildren(...(overflow ? [overflow] : []), ...toasts);
}

// Convenience functions for common toast types
export const toast = {
  success: (
    message: string,
    options?: { action?: { label: string; onClick: () => void }; duration?: number }
  ) => showToast({ type: 'success', message, ...options }),

  error: (
    message: string,
    options?: { action?: { label: string; onClick: () => void }; duration?: number }
  ) => showToast({ type: 'error', message, ...options }),

  warning: (message: string, options?: { duration?: number }) =>
    showToast({ type: 'warning', message, ...options }),

  info: (message: string, options?: { duration?: number }) =>
    showToast({ type: 'info', message, ...options }),

  /**
   * Show a persistent loading toast.
   * Returns an object with dismiss() to manually dismiss the toast.
   */
  loading: (message: string) => {
    const id = showToast({ type: 'info', message, duration: 0 });
    return {
      dismiss: () => dismissToast(id),
    };
  },
};
