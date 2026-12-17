/**
 * Visual regression tests for Sports Training feature
 */
import { test, expect, waitForSidebarSettled } from '../global-setup';
import { pageSettled } from '../e2e/waits';

const SAMPLE_PROGRAMS = [
  {
    id: 'pushups',
    name: 'Push-ups',
    emoji: '\uD83D\uDCAA',
    created_at: '2026-01-01T00:00:00',
  },
  {
    id: 'running',
    name: 'Morning Run',
    emoji: '\uD83C\uDFC3',
    created_at: '2026-01-15T00:00:00',
  },
];

test.describe('Visual: Sports Sidebar Entry', () => {
  test('sports entry default state', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.sports-entry');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('sports-entry-default.png');
  });

  test('sports entry hover state', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.sports-entry');
    await waitForSidebarSettled(page);

    await page.locator('.sports-entry').hover();
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('sports-entry-hover.png');
  });

  test('sports entry active state', async ({ page }) => {
    await page.goto('/#/sports');
    await page.waitForSelector('.sports-entry.active');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('sports-entry-active.png');
  });

  test('sidebar nav row with three entries', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.sidebar-nav .sports-entry');
    await pageSettled(page);

    await expect(page.locator('.sidebar-nav')).toHaveScreenshot(
      'sidebar-nav-row-three-entries.png',
    );
  });
});

test.describe('Visual: Sports Programs List', () => {
  test('programs empty state', async ({ page }) => {
    await page.goto('/#/sports');
    await page.waitForSelector('.programs-page .empty-state');
    await pageSettled(page);

    await expect(page.locator('.main')).toHaveScreenshot('programs-empty.png');
  });

  test('programs with data', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports');
    await page.waitForSelector('.program-row');
    await pageSettled(page);

    await expect(page.locator('.main')).toHaveScreenshot('programs-with-data.png');
  });

  test('program row hover state', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports');
    await page.waitForSelector('.program-row');

    await page.locator('.program-open').first().hover();
    await pageSettled(page);

    await expect(page.locator('.main')).toHaveScreenshot('program-card-hover.png');
  });
});

test.describe('Visual: New Program Modal', () => {
  test('new program modal', async ({ page }) => {
    await page.goto('/#/sports');
    await page.waitForSelector('.programs-page .btn-primary');

    await page.locator('.programs-page .btn-primary').click();
    await page.waitForSelector('#new-program-dialog');
    await pageSettled(page);

    await expect(page.locator('#new-program-dialog')).toHaveScreenshot('new-program-modal.png');
  });

  test('new program modal filled with emoji', async ({ page }) => {
    await page.goto('/#/sports');
    await page.waitForSelector('.programs-page .btn-primary');

    await page.locator('.programs-page .btn-primary').click();
    await page.waitForSelector('#new-program-dialog');

    // Open emoji popover and select a different emoji
    await page.locator('.emoji-field-input').click();
    await page.waitForSelector('.emoji-field.open');
    await page.locator('.emoji-field-option').nth(2).click();
    await page.locator('#new-program-dialog input[name=name]').fill('Cycling');
    await pageSettled(page);

    await expect(page.locator('#new-program-dialog')).toHaveScreenshot('new-program-filled.png');
  });
});

test.describe('Visual: Program Chat Header', () => {
  test('program header default', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports/pushups');
    await page.waitForSelector('.chat-header-more');
    await pageSettled(page);

    await expect(page.locator('#chat-header')).toHaveScreenshot(
      'program-header-default.png',
    );
  });

  test('program menu', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports/pushups');

    // The chat's cost arrives after the reply; the menu names it when it opens
    await expect(async () => {
      await page.keyboard.press('Escape');
      await page.locator('.chat-header-more').click();
      await expect(page.locator('.action-sheet-note')).toBeVisible({ timeout: 500 });
    }).toPass();
    await pageSettled(page);

    await expect(page.locator('.action-sheet')).toHaveScreenshot('program-menu.png');
  });
});

test.describe('Visual: Sports Mobile', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('programs mobile view', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports');
    await page.waitForSelector('.program-row');
    await pageSettled(page);

    await expect(page.locator('.main')).toHaveScreenshot('programs-mobile.png');
  });

  test('program view mobile', async ({ page }) => {
    await page.request.post('/test/set-sports-programs', {
      data: { programs: SAMPLE_PROGRAMS },
    });

    await page.goto('/#/sports/pushups');
    await page.waitForSelector('.message.assistant');
    await pageSettled(page);

    await expect(page.locator('.main')).toHaveScreenshot('program-view-mobile.png');
  });
});
