/**
 * Modal dialog component for alerts, confirmations, and prompts.
 * Replaces native browser dialogs (alert, confirm, prompt) with
 * styled, accessible, keyboard-navigable modals.
 *
 * Usage:
 *   import { showAlert, showConfirm, showPrompt, initModal } from './components/Modal';
 *
 *   // Initialize once on app startup
 *   initModal();
 *
 *   // Alert (OK button only)
 *   await showAlert({ title: 'Error', message: 'Something went wrong.' });
 *
 *   // Confirm (Cancel/OK buttons). `subject` is what it is about, in bold
 *   // before the message; `quiet` words a step that can be undone
 *   const confirmed = await showConfirm({
 *     title: 'Delete',
 *     message: 'Are you sure?',
 *     confirmLabel: 'Delete',
 *     danger: true
 *   });
 *
 *   // Prompt (input + Cancel/OK buttons)
 *   const value = await showPrompt({
 *     title: 'Rename',
 *     message: 'Enter new name:',
 *     defaultValue: 'Untitled',
 *     placeholder: 'Name'
 *   });
 */

import { createElement } from '../utils/dom';
import { trapTabKey } from '../utils/focus-trap';
import { CLOSE_ICON, createIconButton } from '../utils/icons';
import { attachSheetDismiss } from '../utils/sheet-gesture';

// Modal container element
let modalContainer: HTMLDivElement | null = null;

// Current modal state
let currentResolve: ((value: boolean | string | null) => void) | null = null;
// UI-local (F2): the open dialog's kind
let modalType: 'alert' | 'confirm' | 'prompt' = 'alert';

/**
 * Initialize the modal system.
 * Call this once during app initialization.
 */
export function initModal(): void {
  // Create container if it doesn't exist
  if (!modalContainer) {
    modalContainer = document.createElement('div');
    modalContainer.id = 'modal-container';
    modalContainer.className = 'modal-container modal-hidden';
    document.body.appendChild(modalContainer);

    // Handle click events via delegation
    modalContainer.addEventListener('click', handleModalClick);

    // Handle keyboard events
    document.addEventListener('keydown', handleModalKeydown);
  }
}

/**
 * Show an alert modal (OK button only).
 * Returns a promise that resolves when dismissed.
 */
export function showAlert(options: {
  title?: string;
  message: string;
}): Promise<void> {
  return new Promise((resolve) => {
    modalType = 'alert';
    currentResolve = () => resolve();
    renderModal({
      ...options,
      showCancel: false,
      confirmLabel: 'OK',
    });
    showModalContainer();
  });
}

/**
 * Show a confirm modal (Cancel/Confirm buttons).
 * Returns a promise that resolves to true (confirmed) or false (cancelled).
 */
export function showConfirm(options: {
  title?: string;
  subject?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  quiet?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    modalType = 'confirm';
    currentResolve = resolve as (value: boolean | string | null) => void;
    renderModal({
      ...options,
      showCancel: true,
      confirmLabel: options.confirmLabel || 'OK',
      cancelLabel: options.cancelLabel || 'Cancel',
    });
    showModalContainer();
  });
}

/**
 * Show a prompt modal (input + Cancel/Confirm buttons).
 * Returns a promise that resolves to the input value, or null if cancelled.
 */
export function showPrompt(options: {
  title?: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  /** Longest text the input takes, chars */
  maxLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    modalType = 'prompt';
    currentResolve = resolve as (value: boolean | string | null) => void;
    renderModal({
      ...options,
      showCancel: true,
      confirmLabel: options.confirmLabel || 'OK',
      cancelLabel: options.cancelLabel || 'Cancel',
      showInput: true,
    });
    showModalContainer();

    // Focus the input
    setTimeout(() => {
      const input = modalContainer?.querySelector('.modal-input') as HTMLInputElement;
      if (input) {
        input.focus();
        input.select();
      }
    }, 50);
  });
}

/**
 * Close the current modal.
 */
export function closeModal(result: boolean | string | null = null): void {
  if (!modalContainer || !currentResolve) return;

  // Start exit animation
  const modalEl = modalContainer.querySelector('.modal');
  if (modalEl) {
    modalEl.classList.add('modal-exit');
  }
  modalContainer.classList.add('modal-overlay-exit');

  // Resolve and cleanup after animation
  setTimeout(() => {
    hideModalContainer();
    if (currentResolve) {
      currentResolve(result);
      currentResolve = null;
    }
  }, 120); // --duration-fast, the CSS exit
}

/**
 * Dismiss without choosing (overlay, close button, Escape, swipe down):
 * an alert just closes, a confirm resolves false, a prompt null.
 */
function dismissModal(): void {
  if (modalType === 'alert') {
    closeModal();
  } else {
    closeModal(modalType === 'confirm' ? false : null);
  }
}

/**
 * Handle click events on modal elements.
 */
function handleModalClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;

  // Handle overlay click (close modal)
  if (target.classList.contains('modal-container')) {
    dismissModal();
    return;
  }

  // Handle close button click
  if (target.closest('.modal-close')) {
    dismissModal();
    return;
  }

  // Handle cancel button click
  if (target.closest('.modal-cancel')) {
    closeModal(modalType === 'confirm' ? false : null);
    return;
  }

  // Handle confirm button click
  if (target.closest('.modal-confirm')) {
    if (modalType === 'prompt') {
      const input = modalContainer?.querySelector('.modal-input') as HTMLInputElement;
      closeModal(input?.value ?? '');
    } else {
      closeModal(modalType === 'confirm' ? true : null);
    }
    return;
  }
}

/**
 * Handle keyboard events for modal.
 */
function handleModalKeydown(e: KeyboardEvent): void {
  if (!modalContainer || modalContainer.classList.contains('modal-hidden')) {
    return;
  }

  // Escape to close
  if (e.key === 'Escape') {
    e.preventDefault();
    dismissModal();
    return;
  }

  // Enter to confirm
  if (e.key === 'Enter') {
    // Don't interfere with input field (unless it's a single-line input)
    const input = modalContainer.querySelector('.modal-input') as HTMLInputElement;
    if (input && document.activeElement === input) {
      e.preventDefault();
      closeModal(input.value);
      return;
    }

    // Confirm if not focused on cancel button
    if (!document.activeElement?.classList.contains('modal-cancel')) {
      e.preventDefault();
      if (modalType === 'prompt') {
        closeModal(input?.value ?? '');
      } else {
        closeModal(modalType === 'confirm' ? true : null);
      }
    }
    return;
  }

  // Tab for focus trapping
  trapTabKey(modalContainer, e);
}

/**
 * Render the modal content.
 */
function renderModal(options: {
  title?: string;
  subject?: string;
  message: string;
  showCancel: boolean;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  quiet?: boolean;
  showInput?: boolean;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
}): void {
  if (!modalContainer) return;

  const confirmClass = `modal-confirm${options.danger ? ' modal-danger' : ''}${options.quiet ? ' modal-quiet' : ''}`;

  const modal = createElement(
    'div',
    { class: 'modal', role: 'dialog', 'aria-modal': 'true', ...(options.title ? { 'aria-labelledby': 'modal-title' } : {}) },
    [
      createIconButton({ class: 'modal-close dialog-close', 'aria-label': 'Close' }, CLOSE_ICON),
      !!options.title && createElement('h2', { id: 'modal-title', class: 'modal-title dialog-title' }, [options.title]),
      createElement('p', { class: 'modal-message' }, [
        !!options.subject && createElement('strong', { class: 'modal-subject' }, [options.subject]),
        options.message,
      ]),
      !!options.showInput &&
        createElement('input', {
          type: 'text',
          class: 'modal-input',
          value: options.defaultValue || '',
          placeholder: options.placeholder || '',
          ...(options.maxLength ? { maxlength: String(options.maxLength) } : {}),
        }),
      createElement('div', { class: 'modal-actions' }, [
        options.showCancel && createElement('button', { class: 'modal-cancel' }, [options.cancelLabel || 'Cancel']),
        createElement('button', { class: confirmClass }, [options.confirmLabel]),
      ]),
    ]
  );
  modalContainer.replaceChildren(modal);
  // A bottom sheet on mobile: drag it down to dismiss
  attachSheetDismiss(modal, dismissModal);
}

/**
 * Show the modal container.
 */
function showModalContainer(): void {
  if (!modalContainer) return;
  modalContainer.classList.remove('modal-hidden');

  // Focus first focusable element after layout is complete
  // Using double requestAnimationFrame ensures the modal is rendered and visible
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!modalContainer) return;
      const focusable = modalContainer.querySelector(
        'input, button.modal-confirm, button.modal-cancel'
      ) as HTMLElement;
      if (focusable && document.body.contains(focusable)) {
        focusable.focus();
      }
    });
  });
}

/**
 * Hide the modal container.
 */
function hideModalContainer(): void {
  if (!modalContainer) return;
  modalContainer.classList.add('modal-hidden');
  modalContainer.classList.remove('modal-overlay-exit');
  const modal = modalContainer.querySelector('.modal');
  if (modal) {
    modal.classList.remove('modal-exit');
  }
}
