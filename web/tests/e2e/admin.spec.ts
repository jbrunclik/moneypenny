/**
 * E2E tests for the admin tools and the spend warning banner (S12). The E2E
 * server lists the auth-bypass user in ADMIN_EMAILS.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';

async function seedSpend(page: Page, usd: number): Promise<void> {
  const response = await page.request.post('/test/seed', {
    data: {
      conversations: [
        {
          title: 'Busy day',
          messages: [
            { role: 'user', content: 'Plan everything' },
            { role: 'assistant', content: 'Done', cost_usd: usd },
          ],
        },
      ],
    },
  });
  expect(response.ok()).toBe(true);
}

async function openUserMenu(page: Page): Promise<void> {
  await page.click('#user-menu-btn');
  await expect(page.locator('.user-menu')).toBeVisible();
}

test.describe('Admin tools', () => {
  test('opens from the user menu and shows every section', async ({ page }) => {
    await seedSpend(page, 1.5);
    await page.goto('/');
    await openUserMenu(page);
    await page.click('#admin-btn');

    const admin = page.locator('#admin-tools');
    await expect(admin.locator('#admin-people tbody tr')).not.toHaveCount(0);
    for (const title of ['Daily spending', 'People', 'AI providers', 'Health']) {
      await expect(admin.locator('h4', { hasText: title })).toBeVisible();
    }
    await expect(admin.locator('.spend-bar')).toHaveCount(30);
    // Health stays folded: its state shows without opening a part
    const system = admin.locator('.admin-fold', { hasText: 'System' });
    await expect(system).toContainText('Backup');
    await expect(system.locator('.detail-rows')).toBeHidden();
    await system.locator('summary').click();
    await expect(system.locator('.detail-rows')).toContainText('Latest migration');
  });

  test('switches the model provider; the picker still shows the three tiers', async ({ page }) => {
    await page.goto('/');
    await openUserMenu(page);
    await page.click('#admin-btn');

    const section = page.locator('.model-provider-field');
    const gemini = section.locator('.model-provider-option[data-provider="gemini"]');
    const openai = section.locator('.model-provider-option[data-provider="openai"]');
    await expect(gemini).toHaveAttribute('aria-pressed', 'true');
    await openai.click();
    await expect(openai).toHaveAttribute('aria-pressed', 'true');
    await expect(gemini).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.press('Escape');
    await page.reload();
    await page.click('#model-selector-btn');
    const names = page.locator('#model-dropdown .model-option .model-name');
    await expect(names).toHaveText(['Fast', 'Balanced', 'Advanced']);
    await expect(page.locator('#model-dropdown')).not.toContainText(/gemini|gpt/i);
  });

  test('closes with Escape and with its button', async ({ page }) => {
    await page.goto('/');
    await openUserMenu(page);
    await page.click('#admin-btn');
    await expect(page.locator('#admin-tools')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#admin-tools')).toHaveCount(0);

    await openUserMenu(page);
    await page.click('#admin-btn');
    await page.click('#admin-tools .info-popup-close');
    await expect(page.locator('#admin-tools')).toHaveCount(0);
  });
});

test.describe('Cost history', () => {
  test('shows this month by day, and takes an admin on to the admin tools', async ({ page }) => {
    await seedSpend(page, 1.5);
    await page.goto('/');
    await openUserMenu(page);
    await page.click('#cost-history-btn');

    const history = page.locator('#cost-history-popup');
    await expect(history.locator('#cost-days tbody tr')).toHaveCount(1);
    const total = await history.locator('.money-total').innerText();
    await expect(history.locator('#cost-days tfoot')).toContainText(total);

    await history.locator('.money-link').click();
    await expect(history).toHaveCount(0);
    await expect(page.locator('#admin-people')).toBeVisible();
  });
});

test.describe('Spend warning banner', () => {
  test('appears past the daily threshold and stays dismissed for the day', async ({ page }) => {
    await seedSpend(page, 12);
    await page.goto('/');
    const banner = page.locator('.spend-banner');
    await expect(banner).toContainText('let the admin know');

    await banner.locator('.spend-banner-dismiss').click();
    await expect(banner).toHaveCount(0);
    // A dismissed day skips the status call entirely: wait for the page's
    // own startup instead, then check the banner stayed away
    await page.reload();
    await expect(page.locator('.user-cost')).not.toHaveText('—');
    await expect(page.locator('.spend-banner')).toHaveCount(0);
  });

  test('stays away under the threshold', async ({ page }) => {
    await seedSpend(page, 2);
    // Assert only after the status answer arrived, or the check is vacuous
    const status = page.waitForResponse('**/api/users/me/spend-status');
    await page.goto('/');
    const body = await (await status).json();
    expect(body.over_threshold).toBe(false);
    await expect(page.locator('.spend-banner')).toHaveCount(0);
  });
});
