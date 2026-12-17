/**
 * A form or editor in a dialog: the info popups' sheet (title, close, body)
 * with an optional row of buttons at its foot. Built when opened and removed
 * when closed. Escape, the dimmed page and (on phones) a swipe down close it;
 * the button that opened it gets the focus back.
 */
import { createElement } from '../utils/dom';
import { CLOSE_ICON, createIconButton } from '../utils/icons';
import { registerPopupEscapeHandler } from '../utils/popupEscapeHandler';
import { attachSheetDismiss } from '../utils/sheet-gesture';

interface DialogContent {
  title: string;
  body: HTMLElement[];
  footer?: HTMLElement[];
}

export interface DialogOptions extends DialogContent {
  /** The element's id; opening it again replaces it */
  id: string;
  className?: string;
  /** Stays under the title while the body scrolls: the sections of Settings */
  nav?: HTMLElement;
  /** Runs once, whichever way it closes */
  onClose?: () => void;
}

export interface Dialog {
  close: () => void;
  /** Show something else in it: a list's item, or the list again */
  show: (content: DialogContent) => void;
}

// UI-local (F2): the dialogs on screen
const open = new Map<string, () => void>();

export function closeDialog(id: string): void {
  open.get(id)?.();
}

export function openDialog(options: DialogOptions): Dialog {
  const { id, className, nav, onClose } = options;
  closeDialog(id);
  const opener = document.activeElement;

  const closeButton = createIconButton({ type: 'button', class: 'info-popup-close dialog-close', 'aria-label': 'Close' }, CLOSE_ICON);
  const title = createElement('h3', { id: `${id}-title`, class: 'dialog-title' });
  const body = createElement('div', { class: 'info-popup-body' });
  const footer = createElement('div', { class: 'dialog-footer' });
  const show = (content: DialogContent): void => {
    title.textContent = content.title;
    body.replaceChildren(...content.body);
    body.scrollTop = 0;
    footer.replaceChildren(...(content.footer ?? []));
  };
  show(options);
  const panel = createElement(
    'div',
    { class: 'info-popup-content', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-title` },
    [
      createElement('div', { class: 'info-popup-header' }, [title, closeButton]),
      nav ?? null,
      body,
      footer,
    ]
  );
  const overlay = createElement('div', { id, class: `info-popup${className ? ` ${className}` : ''}` }, [panel]);

  const close = (): void => {
    if (!open.delete(id)) return;
    unregister();
    onClose?.();
    overlay.remove();
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
  const unregister = registerPopupEscapeHandler(id, close);
  open.set(id, close);

  closeButton.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  attachSheetDismiss(panel, close);
  document.body.appendChild(overlay);
  return { close, show };
}
