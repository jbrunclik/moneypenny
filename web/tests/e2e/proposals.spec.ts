/**
 * Proposal cards: a reply's card is approved on its button or by replying
 * "ano" - either way the server stores exactly the card's reminder and the
 * card collapses to the outcome (desktop and mobile).
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady } from './waits';

async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { value, writable: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 375, height: 667 },
]) {
  test.describe(`Proposal cards (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test.beforeEach(async ({ page }) => {
      const seed = await page.request.post('/test/seed-proposal');
      const { conversation_id: conversationId } = (await seed.json()) as { conversation_id: string };
      await page.goto(`/#/conversations/${conversationId}`);
      await appReady(page);
    });

    test('approve on the card sets the reminder', async ({ page }) => {
      const card = page.locator('.proposal-card');
      await expect(card.locator('.proposal-card__summary')).toHaveText('Reminder: "Call the plumber"');
      await expect(card.locator('.proposal-card__row dt')).toHaveText(['When', 'Repeat']);

      await card.getByRole('button', { name: 'Set it up' }).click();

      await expect(card).toHaveClass(/proposal-card--approved/);
      await expect(card).toContainText('Reminder set - Fri 13 Nov 2099 08:00, then done.');
      await expect(card.getByRole('button')).toHaveCount(0);
    });

    test('a card filed after the reply shows without a reload', async ({ page }) => {
      // The memory review files its card on the latest reply after the reply was shown
      const seed = await page.request.post('/test/seed', {
        data: { conversations: [{ title: 'Boiler', messages: [
          { role: 'user', content: 'I have to call the plumber by Friday' },
          { role: 'assistant', content: 'Good idea - the boiler cannot wait.' },
        ] }] },
      });
      const { conversation_ids: [conversationId] } = (await seed.json()) as { conversation_ids: string[] };
      await page.goto(`/#/conversations/${conversationId}`);
      await appReady(page);
      await expect(page.locator('.message.assistant')).toContainText('the boiler cannot wait');
      await expect(page.locator('.proposal-card')).toHaveCount(0);

      const filed = await page.request.post('/test/file-late-proposal', {
        data: { conversation_id: conversationId },
      });
      expect(filed.status()).toBe(200);
      // Coming back to the app syncs the open chat
      await setVisibility(page, 'hidden');
      await setVisibility(page, 'visible');

      const card = page.locator('.message.assistant').last().locator('.proposal-card');
      await expect(card.locator('.proposal-card__summary')).toHaveText('Reminder: "Call the plumber"', {
        timeout: 15_000,
      });
      await expect(card.getByRole('button', { name: 'Set it up' })).toBeVisible();
    });

    test('typing ano approves it', async ({ page }) => {
      await page.locator('#message-input').fill('ano');
      await page.locator('#send-btn').click();

      const card = page.locator('.message.assistant').first().locator('.proposal-card');
      await expect(card).toHaveClass(/proposal-card--approved/, { timeout: 15_000 });
    });
  });
}
