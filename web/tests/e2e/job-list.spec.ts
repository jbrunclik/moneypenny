/**
 * The Agents page's job list against the real backend (standing chats
 * phase 3): an agent's job and a chat item in one list, pause and resume,
 * run, cancel - on desktop and mobile.
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';

async function seedAgent(page: Page, name: string): Promise<string> {
  const response = await page.request.post('/test/seed-agent', { data: { name } });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { job_id: string }).job_id;
}

async function seedChatItem(page: Page): Promise<void> {
  const response = await page.request.post('/test/seed', {
    data: {
      conversations: [
        {
          title: "Dog's tail",
          messages: [{ role: 'user', content: 'Check the school job board daily' }],
          scheduled_items: [
            { kind: 'watcher', text: "the school's job board", end_condition: 'a teacher job is posted', interval_hours: 24 },
          ],
        },
      ],
    },
  });
  expect(response.ok()).toBeTruthy();
}

/** Pick from a row's More menu. */
async function choose(page: Page, row: Locator, item: string): Promise<void> {
  await row.locator('.job-more').click();
  await page.getByRole('menuitem', { name: item }).click();
}

for (const [label, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 375, height: 812 }],
] as const) {
  test.describe(`Job list (${label})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(viewport);
    });

    test('lists an agent job and a chat item', async ({ page }) => {
      await seedAgent(page, 'Coach');
      await seedChatItem(page);

      await page.goto('/#/agents');

      const rows = page.locator('.job-row');
      await expect(rows).toHaveCount(2);
      await expect(page.locator('.job-row', { hasText: 'Coach' }).getByRole('button', { name: /^Run now/ })).toBeVisible();
      const item = page.locator('.job-row', { hasText: "the school's job board" });
      await expect(item.locator('.job-schedule')).toContainText("Dog's tail");
    });

    test('pauses then resumes an agent job', async ({ page }) => {
      await seedAgent(page, 'Coach');
      await page.goto('/#/agents');
      const row = page.locator('.job-row', { hasText: 'Coach' });

      await choose(page, row, 'Pause schedule');
      await expect(row.locator('.job-state')).toHaveText('Paused');

      await row.getByRole('button', { name: /^Resume/ }).click();
      await expect(row.locator('.job-state')).toHaveCount(0);
      await expect(row.getByRole('button', { name: /^Run now/ })).toBeVisible();
    });

    test('runs an agent job', async ({ page }) => {
      await seedAgent(page, 'Coach');
      await page.goto('/#/agents');
      const row = page.locator('.job-row', { hasText: 'Coach' });

      await row.getByRole('button', { name: /^Run now/ }).click();

      await row.locator('.job-runs summary').click();
      await expect(row.locator('.job-run')).toHaveCount(1);
    });

    test('cancels a chat item', async ({ page }) => {
      await seedChatItem(page);
      await page.goto('/#/agents');

      await choose(page, page.locator('.job-row', { hasText: "the school's job board" }), 'Cancel');

      await expect(page.locator('.agents-empty')).toBeVisible();
    });
  });
}
