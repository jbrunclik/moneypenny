/** UI text for grounding annotations (the UI is English; answers may be in any language). */
import type { ClaimVerdict } from '../../types/api';

export interface GroundingStrings {
  checking: string;
  notChecked: string;
  sources: (n: number) => string;
  supported: (n: number) => string;
  unsourced: (n: number) => string;
  partial: (n: number) => string;
  contradicted: (n: number) => string;
  headings: Record<Exclude<ClaimVerdict, 'supported'>, string>;
  verdictLabels: Record<ClaimVerdict, string>;
  defaultReason: string;
  lookUp: string;
  lookedUpBelow: string;
  lookUpMessage: (quote: string) => string;
  sheetTitle: string;
  sourceNumber: (n: number) => string;
  sheetMeta: (pages: number, sourced: number, total: number) => string;
}

const EN: GroundingStrings = {
  checking: 'Checking against sources…',
  notChecked: "Couldn't check this against the sources",
  sources: (n) => `${n} ${n === 1 ? 'source' : 'sources'}`,
  supported: (n) => `${n} supported`,
  unsourced: (n) => `${n} unverified`,
  partial: (n) => `${n} partly supported`,
  contradicted: (n) => `${n} ${n === 1 ? 'conflict' : 'conflicts'}`,
  headings: { not_found: 'Not in the sources', partial: 'Partly in the sources', contradicted: 'The source says otherwise' },
  verdictLabels: { supported: 'Supported', partial: 'Partly supported', not_found: 'Unverified', contradicted: 'Conflict' },
  defaultReason: 'Not found in the pages I read for this answer.',
  lookUp: 'Look it up',
  lookedUpBelow: 'Looked up below ↓',
  lookUpMessage: (quote) => `Look up and verify: ${quote}`,
  sheetTitle: 'Source check',
  sourceNumber: (n) => `Source ${n}`,
  sheetMeta: (pages, sourced, total) =>
    `Compared with ${pages} ${pages === 1 ? 'page' : 'pages'} · ${sourced} of ${total} claims supported`,
};

export function groundingStrings(): GroundingStrings {
  return EN;
}
