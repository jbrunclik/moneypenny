import { describe, expect, it } from 'vitest';
import { planFromTable, planTier } from '@/utils/table-plan';

const HEADER = ['Blok', 'Pořadí / Série', 'Cvik', 'Náčiní', 'Objem', 'Pauza', 'Technika / Pokyny'];
const NOTE: [string, string, string] = [
  'První série 4 op., druhá 4, třetí 3; lopatky dolů před každým opakováním',
  'Pevný střed, lokty 45°, celkem 48 op.; poslední série do RPE 8',
  'Hinge, ne dřep; výdech nahoře, dráha 3,5 m volná',
];
type Row = [string, string, string, string, string, string, string];
const ROWS: Row[] = [
  ['A', '1A–3A (3 kola)', 'Shyby – klastry', 'Kruhy 01', '4, 4, 3 op.', '45 s', NOTE[0]],
  ['A', '1B–3B (3 kola)', 'Kliky na zemi', 'Vlastní', '3× 16 op.', '60 s', NOTE[1]],
  ['B', '1–5', 'Kettlebell swing', 'KB 20 kg', '5× 10 op.', '60 s', NOTE[2]],
];

describe('planFromTable', () => {
  it('turns a session plan into titled steps with the instructions apart', () => {
    expect(planFromTable(HEADER, ROWS, new Set())).toEqual({ title: 2, facts: [0, 1, 3, 4, 5], notes: [6] });
  });

  it('keeps a table whose columns are mostly numbers', () => {
    const header = ['Tarif', 'Leden', 'Únor', 'Březen', 'Poznámka'];
    const rows = [
      ['Basic', '199 Kč', '199 Kč', '249 Kč', 'Cena se od března zvedá, smlouva na rok, bez závazku po roce'],
      ['Plus', '299 Kč', '299 Kč', '349 Kč', 'Obsahuje roaming v EU, data navíc za poplatek, smlouva na rok'],
    ];
    expect(planFromTable(header, rows, new Set([1, 2, 3]))).toBeNull();
  });

  it('keeps tables with no sentences, too few or too many columns', () => {
    const short = ROWS.map((row) => row.slice(0, 6));
    expect(planFromTable(HEADER.slice(0, 6), short, new Set())).toBeNull();
    expect(planFromTable(['Cvik', 'Objem', 'Pokyny'], ROWS.map((r) => [r[2], r[4], r[6]]), new Set())).toBeNull();
    const eleven = [...HEADER, 'a', 'b', 'c', 'd'];
    expect(planFromTable(eleven, ROWS.map((r) => [...r, 'a', 'b', 'c', 'd']), new Set())).toBeNull();
  });

  it('is a list from the first row, so a streamed reply does not switch at its second', () => {
    expect(planFromTable(HEADER, ROWS.slice(0, 1), new Set())).toEqual({ title: 2, facts: [0, 1, 3, 4, 5], notes: [6] });
  });

  it('leaves the items untitled when no column names the rows', () => {
    const repeats = ROWS.map((r) => ['A', 'stejné', 'stejné', 'x', r[6]]);
    expect(planFromTable(['Blok', 'Cvik', 'Náčiní', 'Typ', 'Pokyny'], repeats, new Set())).toEqual({
      title: -1,
      facts: [0, 1, 2, 3],
      notes: [4],
    });
  });

  it('names the step after the exercise, not after its varied amounts or a repeated block letter', () => {
    const header = ['Blok', 'Pořadí', 'Cvik', 'Náčiní', 'Objem', 'Pauza', 'Pokyny'];
    const rows = [
      ['Rozcv.', '5 min', 'Rozcvička 4.0', 'Vlastní + tyč', '1 kolo', '—', NOTE[0]],
      ['A', '1A–3A', 'Shyby – klastry', 'Kruhy 01', '4, 4, 3 op.', '45 s', NOTE[1]],
      ['A', '1B–3B', 'Kliky na zemi', 'Vlastní', '3× 16 op.', '60 s', NOTE[2]],
      ['A', '4–6', 'Shyby – klastry', 'Kruhy 01', '3× 3 op.', '45 s', NOTE[0]],
      ['B', '1–5', 'Kettlebell swing', 'KB 20 kg', '5× 10 op.', '60 s', NOTE[1]],
      ['C', '1–2', 'Farmer carry', '2× KB 20 kg', '2× 3,5 m tam a zpět', '90 s', NOTE[2]],
    ];
    expect(planFromTable(header, rows, new Set())?.title).toBe(2);
  });

  it('names the step after the column with the most different values and the fewest digits', () => {
    const rows = [['A', 'Den 1', 'x', 'y', NOTE[0]], ['A', 'Den 2', 'x', 'y', NOTE[1]], ['B', 'Den 3', 'x', 'y', NOTE[2]]];
    expect(planFromTable(['Blok', 'Den', 'Typ', 'Místo', 'Poznámka'], rows, new Set())?.title).toBe(1);
    const timed = ROWS.map((r, i) => [`${8 + i}:30`, r[2]!, r[3]!, r[5]!, r[6]]);
    expect(planFromTable(['Čas', 'Zastávka', 'Náčiní', 'Pauza', 'Pokyny'], timed, new Set())?.title).toBe(1);
  });
});

describe('planTier', () => {
  it('needs more room for more columns and for more prose', () => {
    expect(planTier(5, 1)).toBe('compact');
    expect(planTier(7, 1)).toBe('regular');
    expect(planTier(7, 2)).toBe('large');
    expect(planTier(10, 2)).toBe('xlarge');
  });
});
