/**
 * Bottom action sheet (mobile) / menu by the button that opened it, or
 * centered without one (desktop): a list of actions
 * for one subject, replacing crammed multi-button swipe rows. One instance
 * at a time; backdrop tap and Escape dismiss.
 */
import { MENU_GAP_PX, MOBILE_BREAKPOINT_PX } from '../config';
import { createElement } from '../utils/dom';
import { hapticTick } from '../utils/haptics';
import { CLOSE_ICON, createIconButton, createIconElement, type IconHtml } from '../utils/icons';
import { registerPopupEscapeHandler } from '../utils/popupEscapeHandler';
import { attachSheetDismiss } from '../utils/sheet-gesture';

export interface SheetAction {
  label: string;
  icon: IconHtml;
  danger?: boolean;
  /** Starts a new group: a rule above it */
  startsGroup?: boolean;
  onSelect: () => void;
}

interface ActionSheetOptions {
  /** A quiet line above the actions (when the message was sent) */
  caption?: string | undefined;
  /** A quiet line under the actions (what the chat has cost, say) */
  note?: string | undefined;
  /** The button that opened it: the desktop menu opens beside it */
  anchor?: Element | undefined;
}

const SHEET_ID = 'action-sheet';

function closeActionSheet(): void {
  document.getElementById(SHEET_ID)?.remove();
}

/** Place the menu by its button, inside the window: under it, or above when there is no room. */
function placeByAnchor(sheet: HTMLElement, anchor: DOMRect): void {
  const { offsetWidth: width, offsetHeight: height } = sheet;
  const alignRight = anchor.left > window.innerWidth / 2;
  const left = alignRight ? anchor.right - width : anchor.left;
  const below = anchor.bottom + MENU_GAP_PX;
  const top = below + height + MENU_GAP_PX > window.innerHeight ? anchor.top - MENU_GAP_PX - height : below;
  const clamp = (value: number, size: number, limit: number): number =>
    Math.max(MENU_GAP_PX, Math.min(value, limit - size - MENU_GAP_PX));
  sheet.style.left = `${clamp(left, width, window.innerWidth)}px`;
  sheet.style.top = `${clamp(top, height, window.innerHeight)}px`;
}

export function showActionSheet(title: string, actions: SheetAction[], { caption, note, anchor }: ActionSheetOptions = {}): void {
  closeActionSheet();
  // A button in the floating bar: the menu clears the bar, not just the button
  const button = window.innerWidth > MOBILE_BREAKPOINT_PX ? anchor?.getBoundingClientRect() : undefined;
  const bar = anchor?.closest('.chat-header')?.getBoundingClientRect();
  const anchorRect = button && bar ? new DOMRect(button.left, bar.top, button.width, bar.height) : button;

  const overlay = document.createElement('div');
  overlay.id = SHEET_ID;
  overlay.className = `action-sheet-overlay${anchorRect ? ' anchored' : ''}`;
  const items = actions.map((action, index) =>
    createElement(
      'button',
      {
        class: `action-sheet-item${action.danger ? ' danger' : ''}${action.startsGroup ? ' starts-group' : ''}`,
        'data-action-index': String(index),
        role: 'menuitem',
      },
      [createIconElement('action-sheet-icon', action.icon), createElement('span', {}, [action.label])]
    )
  );
  overlay.appendChild(
    createElement('div', { class: 'action-sheet', role: 'menu', 'aria-label': title }, [
      createElement('div', { class: 'action-sheet-head' }, [
        createElement('div', { class: 'action-sheet-title dialog-title' }, [title]),
        createIconButton({ class: 'action-sheet-cancel dialog-close', 'aria-label': 'Close' }, CLOSE_ICON),
      ]),
      caption ? createElement('div', { class: 'action-sheet-caption' }, [caption]) : null,
      createElement('div', { class: 'action-sheet-list' }, items),
      note ? createElement('div', { class: 'action-sheet-note' }, [note]) : null,
    ])
  );

  overlay.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (target === overlay || target.closest('.action-sheet-cancel')) {
      closeActionSheet();
      return;
    }
    const item = target.closest<HTMLElement>('[data-action-index]');
    if (item) {
      const action = actions[Number(item.dataset.actionIndex)];
      closeActionSheet();
      action?.onSelect();
    }
  });

  document.body.appendChild(overlay);
  const sheet = overlay.querySelector<HTMLElement>('.action-sheet');
  if (sheet && anchorRect) placeByAnchor(sheet, anchorRect);
  if (sheet) attachSheetDismiss(sheet, closeActionSheet);
  hapticTick();
}

// Escape dismisses the sheet (shares the central popup escape stack)
registerPopupEscapeHandler(SHEET_ID, closeActionSheet);
