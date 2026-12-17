/**
 * Every claim of one answer, problems first. Bottom sheet on mobile, popover
 * on desktop; a row scrolls to the claim in the answer and flashes it.
 */
import { CLAIM_FLASH_MS, MENU_GAP_PX, MOBILE_BREAKPOINT_PX } from '../config';
import { useStore } from '../state/store';
import type { ClaimAnnotation, ClaimVerdict, Message, Source } from '../types/api';
import { createElement, prefersReducedMotion } from '../utils/dom';
import { CLOSE_ICON, createIconButton } from '../utils/icons';
import { attachSheetDismiss } from '../utils/sheet-gesture';
import { closeClaimCard, plainQuote } from './ClaimCard';
import { displayHost, getMessageAnnotations, getMessageGrounding } from './messages/annotations';
import { groundingStrings } from './messages/grounding-strings';
import { trapTabKey } from '../utils/focus-trap';

const SHEET_ID = 'claims-sheet';
const ORDER: ClaimVerdict[] = ['contradicted', 'not_found', 'partial', 'supported'];

function storedMessage(messageEl: HTMLElement): Message | undefined {
  const convId = useStore.getState().currentConversation?.id;
  return convId
    ? useStore.getState().getMessages(convId).find((m) => m.id === messageEl.dataset.messageId)
    : undefined;
}

/** "2 · example.cz" for a cited claim; "Source 2" when the source list is unknown. */
function citation(ann: ClaimAnnotation, sources: Source[] | null | undefined): string {
  if (!ann.source) return '';
  const url = sources?.[ann.source - 1]?.url;
  return url ? `${ann.source} · ${displayHost(url)}` : groundingStrings().sourceNumber(ann.source);
}

function row(ann: ClaimAnnotation, index: number, sources?: Source[] | null): HTMLButtonElement {
  const s = groundingStrings();
  const detail = ann.verdict === 'supported' ? citation(ann, sources) : (ann.reason ?? '');
  const quote = createElement('span', { class: 'claims-sheet__quote' }, [plainQuote(ann.quote)]);
  const note = detail ? createElement('span', { class: 'claims-sheet__detail' }, [detail]) : null;
  // What the page says comes before what the answer got wrong
  const correctionFirst = ann.verdict === 'contradicted' && note;
  const parts = correctionFirst ? [note, quote] : [quote, note];
  return createElement('button', {
    type: 'button',
    class: `claims-sheet__row${correctionFirst ? ' claims-sheet__row--corrected' : ''}`,
    'data-claim': String(index),
  }, [
    createElement('span', { class: `claims-sheet__verdict claims-sheet__verdict--${ann.verdict}` }, [
      s.verdictLabels[ann.verdict],
    ]),
    ...parts.flatMap((part) => (part ? [' ', part] : [])), // the spaces between them show
  ]);
}

let opener: HTMLElement | null = null;

function closeClaimsSheet(restoreFocus = false): void {
  const sheet = document.getElementById(SHEET_ID);
  if (!sheet) return;
  sheet.remove();
  if (restoreFocus) opener?.focus();
  opener = null;
}

function flash(target: HTMLElement): void {
  target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  target.classList.add('claim--flash');
  window.setTimeout(() => target.classList.remove('claim--flash'), CLAIM_FLASH_MS);
}

function openClaimsSheet(messageEl: HTMLElement): void {
  const annotations = getMessageAnnotations(messageEl);
  const grounding = getMessageGrounding(messageEl);
  if (!annotations?.length || !grounding) return;
  closeClaimCard();
  closeClaimsSheet();
  const stored = storedMessage(messageEl);
  const s = groundingStrings();
  const sourced = annotations.filter((a) => a.verdict === 'supported').length;
  const rows = annotations
    .map((ann, i) => ({ ann, i }))
    .sort((a, b) => ORDER.indexOf(a.ann.verdict) - ORDER.indexOf(b.ann.verdict) || a.i - b.i);
  const mobile = window.innerWidth < MOBILE_BREAKPOINT_PX;
  const sheet = document.createElement('div');
  sheet.id = SHEET_ID;
  sheet.className = `claims-sheet ${mobile ? 'claims-sheet--sheet' : 'claims-sheet--popover'}`;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const meta =
    !grounding.legacy &&
    createElement('p', { class: 'claims-sheet__meta' }, [
      s.sheetMeta(grounding.source_count ?? 0, sourced, annotations.length),
    ]);
  sheet.append(
    createElement('div', { class: 'claims-sheet__backdrop' }),
    createElement('div', { class: 'claims-sheet__panel' }, [
      mobile && createElement('div', { class: 'claims-sheet__grab' }),
      createIconButton({ type: 'button', class: 'info-popup-close dialog-close claims-sheet__close', 'aria-label': 'Close' }, CLOSE_ICON),
      createElement('h4', { class: 'claims-sheet__title' }, [s.sheetTitle]),
      meta,
      createElement(
        'div',
        { class: 'claims-sheet__rows' },
        rows.map(({ ann, i }) => row(ann, i, stored?.sources))
      ),
    ])
  );
  for (const closer of sheet.querySelectorAll('.claims-sheet__backdrop, .claims-sheet__close')) {
    closer.addEventListener('click', () => closeClaimsSheet(true));
  }
  sheet.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('.claims-sheet__row');
    if (!row) return;
    closeClaimsSheet();
    const target = messageEl.querySelector<HTMLElement>(`[data-claim="${row.dataset.claim}"]`);
    if (target) flash(target);
  });
  document.body.appendChild(sheet);
  const panel = sheet.querySelector<HTMLElement>('.claims-sheet__panel');
  if (mobile && panel) attachSheetDismiss(panel, () => closeClaimsSheet(true));
  opener = messageEl.querySelector<HTMLElement>('.grounding-footer');
  sheet.querySelector<HTMLElement>('.claims-sheet__row')?.focus();
  if (!mobile && opener && panel) placeByFooter(panel, opener);
}

/** Under the line it explains, so the answer stays readable; above it when there is no room. */
function placeByFooter(panel: HTMLElement, footerEl: HTMLElement): void {
  const footer = footerEl.getBoundingClientRect();
  const below = footer.bottom + MENU_GAP_PX;
  const fits = below + panel.offsetHeight + MENU_GAP_PX <= window.innerHeight;
  panel.style.left = `${footer.left}px`;
  panel.style.top = `${fits ? below : Math.max(MENU_GAP_PX, footer.top - panel.offsetHeight - MENU_GAP_PX)}px`;
}

export function initClaimsSheet(): void {
  const messages = document.getElementById('messages');
  if (!messages) return;
  messages.addEventListener('click', (e) => {
    const footer = (e.target as Element).closest<HTMLElement>('.grounding-footer[role="button"]');
    if (!footer) return;
    const messageEl = footer.closest<HTMLElement>('.message');
    if (messageEl) openClaimsSheet(messageEl);
  });
  messages.addEventListener('keydown', (e) => {
    const footer = (e.target as Element).closest<HTMLElement>('.grounding-footer[role="button"]');
    if (footer && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      footer.click();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeClaimsSheet(true);
    // aria-modal: Tab cycles inside the open sheet (F9)
    const sheet = document.getElementById('claims-sheet');
    if (sheet) trapTabKey(sheet, e);
  });
}
