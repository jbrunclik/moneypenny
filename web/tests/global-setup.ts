/**
 * Global setup that runs before each test file
 */
import { test as base, expect } from '@playwright/test';

import { v4 as uuidv4 } from 'uuid';

/**
 * Extended test with automatic database reset and isolation via X-Test-Execution-Id
 */
export const test = base.extend<{
  testExecutionId: string;
}>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring
  testExecutionId: async ({}, use) => {
    const id = uuidv4();
    await use(id);
  },

  context: async ({ context, testExecutionId }, use, testInfo) => {
    await context.setExtraHTTPHeaders({
      'X-Test-Execution-Id': testExecutionId,
    });
    // Visual baselines must not depend on the minute they were rendered in:
    // pin every message clock (send-to-top keeps a reply's action row, and
    // so its time, in view in most conversation screenshots)
    if (testInfo.file.includes('/visual/')) {
      await context.addInitScript(() => {
        const pin = (): void => {
          for (const el of document.querySelectorAll('.message-time')) {
            if (el.textContent !== '12:00 PM') el.textContent = '12:00 PM';
          }
          // The day too: the welcome screen's date, and until when the trash keeps a chat
          const date = document.querySelector('.welcome-date-text > span:first-child, p.welcome-date');
          if (date && date.textContent !== 'Wednesday, 16 December') date.textContent = 'Wednesday, 16 December';
          const greeting = document.querySelector('.welcome-head h2');
          const evening = greeting?.textContent?.replace(/^Good \w+/, 'Good evening');
          if (greeting && evening !== greeting.textContent) greeting.textContent = evening ?? '';
          for (const el of document.querySelectorAll('.modal-message')) {
            for (const node of el.childNodes) {
              const pinned = node.nodeValue?.replace(/until \d{1,2} [A-Z][a-z]+/, 'until 30 December');
              if (pinned && pinned !== node.nodeValue) node.nodeValue = pinned;
            }
          }
        };
        new MutationObserver(pin).observe(document, { childList: true, subtree: true });
      });
    }
    // SCROLL_ENGINE=session runs any spec on the new scroll engine
    if (process.env.SCROLL_ENGINE === 'session') {
      await context.addInitScript(() => localStorage.setItem('scrollEngine', 'session'));
    }
    // The web fonts ship as unicode-range subsets with font-display: swap, so
    // a face only starts loading the first time text uses it. A visual test
    // that injects a popup with the first display-font heading on the page
    // raced that load and captured the fallback font (settings popup / alert
    // modal headings). Start the loads at page load so document.fonts.ready
    // - which toHaveScreenshot waits for - already covers them.
    await context.addInitScript(() => {
      window.addEventListener('load', () => {
        const faces = [
          '400 1em "Inter Variable"',
          '500 1em "Inter Variable"',
          '600 1em "Inter Variable"',
          '700 1em "Inter Variable"',
          '600 1em "Bricolage Grotesque Variable"',
          '700 1em "Bricolage Grotesque Variable"',
        ];
        // "Kč" pulls the latin-ext subset the sidebar cost label needs too
        for (const face of faces) void document.fonts.load(face, 'Kč');
      });
    });
    await use(context);
  },

  page: async ({ page }, use) => {
    // Reset database before each test for isolation
    // page.request uses the browser context which already has the header
    const response = await page.request.post('/test/reset');
    expect(response.ok()).toBeTruthy();

    await use(page);
  },

  request: async ({ playwright, testExecutionId, baseURL }, use) => {
    const apiContext = await playwright.request.newContext({
      ...(baseURL !== undefined && { baseURL }),
      extraHTTPHeaders: {
        'X-Test-Execution-Id': testExecutionId,
      },
    });
    await use(apiContext);
    await apiContext.dispose();
  },
});

export { expect } from '@playwright/test';

/**
 * Wait for the sidebar conversation list to leave its loading state.
 *
 * Boot shows skeleton placeholders until the conversations fetch resolves
 * (since the Aug 18 "boot shows a loader, never the welcome screen" change).
 * Sidebar screenshots taken before they disappear capture skeletons instead
 * of the settled list/empty state and flake on slow CI runners.
 */
export async function waitForSidebarSettled(page: import('@playwright/test').Page): Promise<void> {
  await expect(page.locator('.conversation-skeleton')).toHaveCount(0);
}
