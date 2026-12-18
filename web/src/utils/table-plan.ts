/**
 * A wide table whose rows are steps with instructions (a training session, an
 * itinerary) reads badly squeezed into a narrow column: the instructions turn
 * into a one-word strip. Such a table also renders as a list - each row titled
 * by its name column, the short values beside their labels and the sentences
 * underneath - and CSS shows the list while the table has too little room.
 */

export interface TablePlan {
  /** Column that names each row; -1 when none does (the items go untitled) */
  title: number;
  /** Short values shown with their labels */
  facts: number[];
  /** Columns of sentences, shown full width */
  notes: number[];
}

export type PlanTier = 'compact' | 'regular' | 'large' | 'xlarge';

const MIN_COLUMNS = 4;
const MAX_COLUMNS = 10;
const PROSE_MEDIAN_CHARS = 40;
const SENTENCE_WORDS = 5;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const upper = sorted[mid] ?? 0;
  return sorted.length % 2 ? upper : ((sorted[mid - 1] ?? upper) + upper) / 2;
}

/** Share of a column's characters that are digits: names are words, orders and times are numbers. */
function digitShare(values: readonly string[]): number {
  const text = values.join('');
  return text.length ? (text.match(/\d/g)?.length ?? 0) / text.length : 0;
}

const isSentence = (text: string): boolean => /[,;]/.test(text) && text.split(/\s+/).length >= SENTENCE_WORDS;

/** A column of sentences: long cells, or mostly sentences. */
function isProse(values: readonly string[]): boolean {
  return median(values.map((v) => v.length)) >= PROSE_MEDIAN_CHARS || values.filter(isSentence).length * 2 > values.length;
}

/**
 * A name column's claim, or null when it cannot name the rows: how many rows
 * it tells apart, discounted by its share of digits (amounts, times and orders
 * vary too, but are not names), then longer names.
 */
function nameScore(values: readonly string[], rowCount: number): [score: number, length: number] | null {
  const distinct = new Set(values).size;
  // One row (also the first while a reply streams) has nothing to tell apart
  if (values.length < rowCount || (rowCount > 1 && distinct < 2)) return null;
  return [distinct * (1 - digitShare(values)), median(values.map((v) => v.length))];
}

/**
 * The list form of a table, from its cells' plain text, or null when it should
 * stay a table: too few or too many columns, mostly numbers, or no column of
 * sentences. A list from the first row on: no switch once a streamed reply's
 * second row arrives.
 */
export function planFromTable(header: readonly string[], rows: readonly (readonly string[])[], numeric: ReadonlySet<number>): TablePlan | null {
  const n = header.length;
  if (n < MIN_COLUMNS || n > MAX_COLUMNS || !rows.length || numeric.size * 2 >= n) return null;
  const notes: number[] = [];
  let title = -1;
  let best: [number, number] = [-1, -1];
  header.forEach((_, col) => {
    const values = rows.map((row) => row[col]?.trim() ?? '').filter(Boolean);
    if (numeric.has(col) || !values.length) return;
    if (isProse(values)) {
      notes.push(col);
      return;
    }
    const score = nameScore(values, rows.length);
    if (score && (score[0] > best[0] || (score[0] === best[0] && score[1] > best[1]))) {
      title = col;
      best = score;
    }
  });
  if (!notes.length) return null;
  const facts = header.map((_, col) => col).filter((col) => col !== title && !notes.includes(col));
  return { title, facts, notes };
}

/** How much room the table form needs: every column, and sentences count twice. */
export function planTier(columns: number, notes: number): PlanTier {
  const weight = columns + notes;
  if (weight <= 6) return 'compact';
  if (weight <= 8) return 'regular';
  return weight <= 10 ? 'large' : 'xlarge';
}
