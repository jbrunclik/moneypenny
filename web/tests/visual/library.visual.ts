/**
 * Visual: the Library - memories, notes, documents and the app's own data.
 */
import { test, expect } from '../global-setup';
import { pageSettled } from '../e2e/waits';

// Timestamps are generated relative to the test run and sit mid-bucket
// ("Nmo ago"), so the rendered relative time is identical on every run.
// Fixed ISO dates here are a time bomb: the snapshot silently expires
// whenever wall-clock time crosses a bucket boundary.
const DAY_MS = 86_400_000;
const daysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString();

const MOCK_MEMORIES = [
  {
    id: 'mem-1',
    content: 'User prefers dark mode for all applications',
    category: 'preference',
    created_at: daysAgo(135),
    updated_at: daysAgo(135), // "4mo ago"
  },
  {
    id: 'mem-2',
    content: 'Works as a software engineer at a Prague-based company',
    category: 'fact',
    created_at: daysAgo(105),
    updated_at: daysAgo(105), // "3mo ago"
  },
  {
    id: 'mem-3',
    content: 'Currently learning Czech language, intermediate level',
    category: 'context',
    created_at: daysAgo(75),
    updated_at: daysAgo(75), // "2mo ago"
  },
  {
    id: 'mem-4',
    content: 'Training for Prague Half Marathon in April 2026',
    category: 'goal',
    created_at: daysAgo(45),
    updated_at: daysAgo(45), // "1mo ago"
  },
];

const MOCK_NAMESPACES = [
  { namespace: 'fitness', key_count: 2 },
  { namespace: 'lang:czech', key_count: 3 },
  // Long mono nowrap name - regression guard: this used to blow the
  // container past the mobile viewport and widen every card on the page
  { namespace: 'agent:81c0fe14-0cbf-48a1-a5b3-8266bc3b370d', key_count: 2 },
  { namespace: 'news', key_count: 2 },
];

const MOCK_KEYS: Record<string, { key: string; value: string }[]> = {
  fitness: [
    { key: 'goals', value: '{"monthly_km": 100, "target_pace": "5:15/km", "race": {"name": "Prague Half Marathon", "date": "2026-04-05"}}' },
    { key: 'weekly_summary', value: '{"week": "2026-W09", "runs": 3, "total_km": 22.5, "avg_pace": "5:32/km", "calories": 1850}' },
  ],
  'lang:czech': [
    { key: 'daily_streak', value: '{"current": 7, "longest": 14}' },
    { key: 'difficult_words', value: '{"words": ["zahrádka", "příležitost", "následující"]}' },
    { key: 'vocabulary_progress', value: '{"total_words": 150, "mastered": 42, "learning": 78, "new": 30}' },
  ],
  news: [
    { key: 'latest_headlines', value: '{"source": "Reuters", "articles": [{"title": "Tech stocks rally on AI optimism"}, {"title": "Central banks hold rates steady"}]}' },
    { key: 'preferences', value: '{"topics": ["technology", "finance", "science"], "language": "en", "max_articles": 10}' },
  ],
};

async function setupStoragePage(page: import('@playwright/test').Page, options?: {
  memories?: typeof MOCK_MEMORIES | null;
  namespaces?: typeof MOCK_NAMESPACES | null;
  keys?: typeof MOCK_KEYS | null;
}) {
  const mems = options?.memories !== undefined ? options.memories : MOCK_MEMORIES;
  const ns = options?.namespaces !== undefined ? options.namespaces : MOCK_NAMESPACES;
  const ks = options?.keys !== undefined ? options.keys : MOCK_KEYS;

  if (mems !== null) {
    await page.request.post('/test/set-memories-data', {
      data: { memories: mems },
    });
  }
  if (ns !== null) {
    await page.request.post('/test/set-kv-store-data', {
      data: { namespaces: ns, keys: ks },
    });
  }
}

// Saved documents (document memory): two live ones, one with a last day, and
// one recently deleted
async function seedDocuments(page: import('@playwright/test').Page): Promise<void> {
  for (const data of [
    {
      title: 'Equity waterfall',
      summary: 'Equity value per exit valuation (50-400 M EUR), vested and unvested options, after-tax',
      use_for: 'Exit scenarios, liquidity planning',
      filename: 'equity-waterfall.pdf',
    },
    { title: 'Flat lease', valid_until: '2027-09-30' },
    { title: 'Old car insurance', deleted: true },
  ]) {
    await page.request.post('/test/seed-document', { data });
  }
}

async function openLibrary(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/#/storage');
  await page.waitForSelector('.library-page .knowledge-section');
  await pageSettled(page);
}

async function openDocuments(page: import('@playwright/test').Page): Promise<void> {
  await setupStoragePage(page, { memories: [], namespaces: [] });
  await seedDocuments(page);
  await openLibrary(page);
}

async function openAppData(page: import('@playwright/test').Page): Promise<void> {
  await setupStoragePage(page, { memories: [] });
  await openLibrary(page);
  await page.locator('.app-data-group summary').first().click();
  await page.waitForSelector('.app-data-entry');
  await pageSettled(page);
}

// A temporary memory (its last day is a fixed calendar date, not relative)
// and one whose earlier text is kept, with that text opened
const HISTORY_MEMORIES = [
  {
    id: 'mem-until',
    content: 'Away in Vienna for a conference, back on Saturday',
    category: 'context',
    created_at: daysAgo(15),
    updated_at: daysAgo(15), // "2w ago"
    valid_until: '2026-11-21',
  },
  {
    id: 'mem-previous',
    content: 'Has a golden retriever',
    category: 'fact',
    created_at: daysAgo(105),
    updated_at: daysAgo(45), // "1mo ago"
    previous_content: 'Has a golden retriever named Max, adopted as a puppy in 2020, loves playing fetch',
  },
];

async function openPreviousVersion(page: import('@playwright/test').Page): Promise<void> {
  await setupStoragePage(page, { memories: HISTORY_MEMORIES as typeof MOCK_MEMORIES, namespaces: [] });
  await openLibrary(page);
  await page.locator('.knowledge-more').last().click();
  await page.getByRole('menuitem', { name: 'Show previous version' }).click();
  await page.waitForSelector('#memory-previous');
  await pageSettled(page);
}

// A note as a home passport: sections, a list and a decision
async function openNote(page: import('@playwright/test').Page): Promise<void> {
  await setupStoragePage(page, { memories: [], namespaces: [] });
  const body =
    '## Installed\n- **Tap**: Example T100, 150 mm spacing\n- **Cartridge**: C35, 35 mm\n\n' +
    '## Service\nTurn off the water under the sink first.\n\n## Open\n- Who sells the spare hose';
  await page.request.post('/test/seed-note', { data: { title: 'Bathroom / shower', body } });
  await openLibrary(page);
  await page.locator('.note-section .knowledge-open').click();
  await page.waitForSelector('#note-details');
  await pageSettled(page);
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 375, height: 667 }],
] as const) {
  test.describe(`Visual: Library (${name})`, () => {
    test.use({ viewport });

    test('memories, documents and app data', async ({ page }) => {
      await setupStoragePage(page);
      await openLibrary(page);
      await expect(page.locator('.main')).toHaveScreenshot(`library-${name}.png`);
    });

    test('empty', async ({ page }) => {
      await setupStoragePage(page, { memories: [], namespaces: [] });
      await openLibrary(page);
      await expect(page.locator('.main')).toHaveScreenshot(`library-empty-${name}.png`);
    });

    test('saved documents', async ({ page }) => {
      await openDocuments(page);
      await expect(page.locator('.main')).toHaveScreenshot(`library-documents-${name}.png`);
    });

    test('an open note', async ({ page }) => {
      await openNote(page);
      await expect(page).toHaveScreenshot(`library-note-${name}.png`);
    });

    test("a memory's previous version", async ({ page }) => {
      await openPreviousVersion(page);
      await expect(page).toHaveScreenshot(`library-previous-version-${name}.png`);
    });

    test('an open group of app data', async ({ page }) => {
      await openAppData(page);
      await expect(page.locator('.main')).toHaveScreenshot(`library-app-data-${name}.png`);
    });
  });
}
