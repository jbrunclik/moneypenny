/**
 * Visual regression tests for projects: a project's page (hero, chats, what
 * Moneypenny knows), the new-chat screen inside a project, and the sidebar's
 * Projects group.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { pageSettled } from '../e2e/waits';

async function seedProject(page: Page): Promise<string> {
  const created = await page.request.post('/api/projects', {
    data: { name: 'Bikes', instructions: 'Metric units and Czech shops. Prefer Shimano GRX parts.' },
  });
  const { id } = (await created.json()) as { id: string };
  await page.request.post('/api/projects', { data: { name: 'Home' } });
  for (const title of ['Canyon Grizl setup', 'Gravel tyres for winter']) {
    const conv = await page.request.post('/api/conversations', { data: { project_id: id } });
    const { id: convId } = (await conv.json()) as { id: string };
    await page.request.patch(`/api/conversations/${convId}`, { data: { title } });
  }
  for (const content of ['Rides a Canyon Grizl CF SL 7, size M', 'Tubeless on both bikes since 2025']) {
    await page.request.post('/test/seed-project-memory', { data: { project_id: id, content } });
  }
  return id;
}

async function openProject(page: Page): Promise<void> {
  const id = await seedProject(page);
  await page.goto(`/#/projects/${id}`);
  await page.waitForSelector('.project-page .project-chat-list [data-conv-id]');
  await pageSettled(page);
}

/** The project page's New Chat: the welcome names the project and what it knows. */
async function openProjectNewChat(page: Page, mobile: boolean): Promise<void> {
  await openProject(page);
  if (mobile) await page.click('#menu-btn');
  await page.click('#new-chat-btn');
  await page.waitForSelector('.welcome-project-stats');
  await pageSettled(page);
}

test.describe('Visual: Project page - Desktop', () => {
  test('a new chat in a project names the project', async ({ page }) => {
    await openProjectNewChat(page, false);
    await expect(page.locator('.main')).toHaveScreenshot('project-new-chat.png');
  });

  test('project page with chats, instructions and memory', async ({ page }) => {
    await openProject(page);
    await expect(page.locator('.main')).toHaveScreenshot('project-page.png');
  });

  test('a hovered chat row shows its More button', async ({ page }) => {
    const conv = await page.request.post('/api/conversations', { data: {} });
    const { id } = (await conv.json()) as { id: string };
    await page.request.patch(`/api/conversations/${id}`, { data: { title: 'Problémy s kůží a vlasy' } });
    await openProject(page);
    const row = page.locator(`#conversations-list [data-conv-id="${id}"] .conversation-item`);
    await row.hover();
    await expect(row.locator('.conversation-actions')).toHaveCSS('opacity', '1');
    await expect(row).toHaveScreenshot('sidebar-row-hover.png');
  });

  test('a hovered row action stands out from the hovered row', async ({ page }) => {
    const conv = await page.request.post('/api/conversations', { data: {} });
    const { id } = (await conv.json()) as { id: string };
    await page.request.patch(`/api/conversations/${id}`, { data: { title: 'Wallbox' } });
    await openProject(page);
    // the end state, not a frame of the hover transition
    await page.addStyleTag({ content: '* { transition: none !important; }' });
    const row = page.locator(`#conversations-list [data-conv-id="${id}"] .conversation-item`);
    await row.hover();
    const rowBg = await row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const button = row.locator('.conversation-more');
    await button.hover();
    await expect(button).not.toHaveCSS('background-color', rowBg);
    await expect(button).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(row).toHaveScreenshot('sidebar-row-action-hover.png');
  });

  test('sidebar with projects', async ({ page }) => {
    await openProject(page);
    await expect(page.locator('#sidebar')).toHaveScreenshot('project-sidebar.png');
  });

  test("a row's menu opens beside its button", async ({ page }) => {
    const conv = await page.request.post('/api/conversations', { data: {} });
    const { id } = (await conv.json()) as { id: string };
    await page.request.patch(`/api/conversations/${id}`, { data: { title: 'Wallbox' } });
    await openProject(page);
    const row = page.locator(`#conversations-list [data-conv-id="${id}"] .conversation-item`);
    await row.hover();
    await row.locator('.conversation-more').click();
    await expect(page).toHaveScreenshot('sidebar-row-menu.png');
  });
});

test.describe('Visual: Project page - Mobile', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('a new chat in a project on mobile', async ({ page }) => {
    await openProjectNewChat(page, true);
    await expect(page.locator('.main')).toHaveScreenshot('project-new-chat-mobile.png');
  });

  test('project page on mobile', async ({ page }) => {
    await openProject(page);
    await expect(page.locator('.main')).toHaveScreenshot('project-page-mobile.png');
    await page.getByRole('button', { name: 'Knowledge', exact: true }).click();
    await expect(page.locator('.main')).toHaveScreenshot('project-knowledge-mobile.png');
  });

  test('New project on mobile', async ({ page }) => {
    await openProject(page);
    await page.click('#menu-btn');
    await page.click('#user-menu-btn');
    await page.click('#new-project-btn');
    await page.waitForSelector('#new-project-dialog');
    await pageSettled(page);
    await expect(page).toHaveScreenshot('project-new-mobile.png');
  });
});
