/**
 * E2E: projects - create one from the user menu, start a chat in it from its
 * page; the chat lives on the project page, not in the main list, and its
 * header links back to the project. Desktop and mobile.
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { rowAction } from './row-menu';
import { appReady, serverReplySaved } from './waits';

async function seedChats(page: Page, titles: string[]): Promise<void> {
  const seeded = await page.request.post('/test/seed', {
    data: {
      conversations: titles.map((title) => ({
        title,
        messages: [
          { role: 'user', content: `${title}?` },
          { role: 'assistant', content: `${title}!` },
        ],
      })),
    },
  });
  expect(seeded.ok()).toBeTruthy();
}

/** How far an icon's middle sits from the middle of the text beside it. */
async function iconOffsetPx(row: Locator): Promise<number> {
  await expect(row).toBeVisible();
  return row.evaluate((el) => {
    const middle = (box: DOMRect): number => box.top + box.height / 2;
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (texts.nextNode()) {
      if (texts.currentNode.textContent?.trim()) range.selectNodeContents(texts.currentNode);
    }
    const icon = el.querySelector('svg');
    if (!icon) throw new Error('no icon in the row');
    return Math.abs(middle(icon.getBoundingClientRect()) - middle(range.getBoundingClientRect()));
  });
}

for (const viewport of [
  { name: 'desktop', size: { width: 1280, height: 800 } },
  { name: 'mobile', size: { width: 375, height: 812 } },
]) {
  test.describe(`projects (${viewport.name})`, () => {
    test.use({ viewport: viewport.size });

    async function openSidebar(page: Page): Promise<void> {
      if (viewport.name === 'mobile') {
        await page.click('#menu-btn');
        await expect(page.locator('#sidebar')).toHaveClass(/open/);
      }
    }

    test('a chat started on a project page lives in the project', async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      await openSidebar(page);

      await page.click('#user-menu-btn');
      await page.click('#new-project-btn');
      await page.locator('#new-project-dialog input').fill('Bikes');
      await page.getByRole('button', { name: 'Create project' }).click();

      const projectPage = page.locator('.project-page');
      await expect(page.locator('#chat-header .chat-header-title')).toHaveText('Bikes');
      await expect(projectPage).toContainText('Start your first chat');
      await expect(page).toHaveURL(/#\/projects\//);

      // The page's own composer starts a chat in the project
      await expect(page.locator('#message-input')).toHaveAttribute('placeholder', 'Message');
      await page.fill('#message-input', 'Which tyres for gravel?');
      await page.click('#send-btn');
      await expect(page).toHaveURL(/#\/conversations\//);
      await serverReplySaved(page);
      // The way back to the project: a link in the bar, on phones an entry in More
      if (viewport.name === 'desktop') {
        await expect(page.locator('#chat-header .chat-header-project')).toHaveText('Bikes');
      } else {
        await page.click('.chat-header-more');
        await expect(page.getByRole('menuitem', { name: 'Open Bikes' })).toBeVisible();
        await page.locator('.action-sheet-cancel').click();
      }

      // Not in the main list; on the project page instead
      await openSidebar(page);
      await expect(page.locator('#conversations-list [data-conv-id]')).toHaveCount(0);
      const projectRow = page.locator('.project-item', { hasText: 'Bikes' });
      await expect(projectRow).toBeVisible();
      await projectRow.click();
      await expect(page.locator('.project-page .project-chat-list [data-conv-id]')).toHaveCount(1);
    });

    test("the project's New Chat returns to its unsaved chat and draft", async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await page.goto(`/#/projects/${id}`);
      await appReady(page);

      const projectPage = page.locator('.project-page');
      await openSidebar(page);
      await page.click('#new-chat-btn');
      await page.fill('#message-input', 'Half-typed tyre question');
      await page.waitForTimeout(500); // a draft typed earlier: past the 300 ms save debounce (in memory, nothing to poll)

      // Back on the project page: the unsaved chat has no row; New Chat brings it back
      await page.goto(`/#/projects/${id}`);
      await expect(projectPage).toContainText('Start your first chat');
      await openSidebar(page);
      await page.click('#new-chat-btn');
      await expect(page.locator('#message-input')).toHaveValue('Half-typed tyre question');
    });

    test('text typed on the project page comes back after a reload and sends into the project', async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await page.goto(`/#/projects/${id}`);
      await appReady(page);

      await page.fill('#message-input', 'Which chain for single-speed?');
      await page.waitForTimeout(500); // past the 300 ms draft save debounce (in memory, nothing to poll)
      await page.reload();
      await appReady(page);
      await expect(page.locator('.project-page')).toBeVisible();
      await expect(page.locator('#message-input')).toHaveValue('Which chain for single-speed?');

      await page.click('#send-btn');
      await expect(page).toHaveURL(/#\/conversations\//);
      await serverReplySaved(page);
      const projectLink = '#chat-header .chat-header-project';
      await expect(page.locator(projectLink)).toHaveText('Bikes');
    });

    test('a file attached on the project page is sent with the first message, in the project', async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await page.goto(`/#/projects/${id}`);
      await appReady(page);

      await page.locator('#file-input').setInputFiles({
        name: 'fit.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64'
        ),
      });
      await page.waitForSelector('.file-preview');
      await page.fill('#message-input', 'My fit photo');
      await page.click('#send-btn');
      await expect(page).toHaveURL(/#\/conversations\//);
      await serverReplySaved(page);

      await expect(page.locator('.message.user')).toHaveCount(1);
      await expect(page.locator('.message.user img')).toHaveCount(1);
      const projectLink = '#chat-header .chat-header-project';
      await expect(page.locator(projectLink)).toHaveText('Bikes');
      const listed = await page.request.get(`/api/projects/${id}/conversations`);
      expect(((await listed.json()) as { conversations: unknown[] }).conversations).toHaveLength(1);
    });

    test('the name renames in place, and New Chat on the page starts a chat in it', async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await page.goto(`/#/projects/${id}`);
      await appReady(page);

      const name = page.locator('#chat-header .chat-header-title');
      await name.click();
      await name.locator('input').fill('Kola');
      await name.locator('input').press('Enter');
      await expect(name).toHaveText('Kola');
      await expect
        .poll(async () => ((await (await page.request.get(`/api/projects/${id}`)).json()) as { project: { name: string } }).project.name)
        .toBe('Kola');

      await openSidebar(page);
      await page.click('#new-chat-btn');
      await page.fill('#message-input', 'Which chain lube?');
      await page.click('#send-btn');
      await expect(page).toHaveURL(/#\/conversations\//);
      await serverReplySaved(page);
      const projectLink = '#chat-header .chat-header-project';
      await expect(page.locator(projectLink)).toHaveText('Kola');
    });

    test('an existing chat moves into a project from its menu', async ({ page }) => {
      await seedChats(page, ['Wallbox hookup', 'Dinner ideas']);
      await page.request.post('/api/projects', { data: { name: 'Home' } });
      await page.goto('/');
      await appReady(page);
      await openSidebar(page);

      const row = page.locator('[data-conv-id]', { hasText: 'Wallbox hookup' });
      await row.locator('.conversation-more').evaluate((el) => (el as HTMLElement).click());
      await page.locator('.action-sheet-item', { hasText: 'Move to project' }).click();
      await page.locator('.action-sheet-item', { hasText: 'Home' }).click();

      await expect(page.locator('#conversations-list [data-conv-id]', { hasText: 'Wallbox hookup' })).toHaveCount(0);
      await expect(page.locator('#conversations-list [data-conv-id]', { hasText: 'Dinner ideas' })).toHaveCount(1);
      await page.locator('.project-item', { hasText: 'Home' }).click();
      await expect(page.locator('.project-page .project-chat-list [data-conv-id]', { hasText: 'Wallbox hookup' })).toBeVisible();
    });

    test('Move to project takes a project chat back to the main list', async ({ page }) => {
      await seedChats(page, ['Wallbox hookup']);
      const created = await page.request.post('/api/projects', { data: { name: 'Home' } });
      const { id: projectId } = (await created.json()) as { id: string };
      const list = await page.request.get('/api/conversations');
      const [conv] = ((await list.json()) as { conversations: { id: string }[] }).conversations;
      await page.request.put(`/api/conversations/${conv?.id}/project`, { data: { project_id: projectId } });
      await page.goto(`/#/projects/${projectId}`);
      await appReady(page);

      const row = page.locator('.project-page .project-chat-list [data-conv-id]', { hasText: 'Wallbox hookup' });
      await expect(row).toBeVisible();
      await rowAction(row, 'Move to project…');
      await page.locator('.action-sheet-item', { hasText: 'Remove from project' }).click();

      await expect(row).toHaveCount(0);
      await openSidebar(page);
      await expect(page.locator('#conversations-list [data-conv-id]', { hasText: 'Wallbox hookup' })).toHaveCount(1);
    });

    test('selected chats move into a new project together', async ({ page }) => {
      await seedChats(page, ['Canyon setup', 'GT Grade stripdown', 'Dinner ideas']);
      await page.goto('/');
      await appReady(page);
      await openSidebar(page);

      await page.click('#user-menu-btn');
      await page.click('#select-chats-btn');
      for (const title of ['Canyon setup', 'GT Grade stripdown']) {
        await page.locator('#conversations-list [data-conv-id]', { hasText: title }).click();
      }
      await page.click('#selection-move');
      await page.locator('.action-sheet-item', { hasText: 'New project' }).click();
      await page.locator('#new-project-dialog input').fill('Bikes');
      await page.getByRole('button', { name: 'Create project' }).click();

      await expect(page.locator('#selection-bar')).toBeHidden();
      await expect(page.locator('#conversations-list [data-conv-id]')).toHaveCount(1);
      await page.locator('.project-item', { hasText: 'Bikes' }).click();
      await expect(page.locator('.project-page .project-chat-list [data-conv-id]')).toHaveCount(2);
    });

    test('the project instructions are added and saved with Save', async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Home' } });
      expect(created.ok()).toBeTruthy();
      const { id } = (await created.json()) as { id: string };

      await page.goto(`/#/projects/${id}`);
      await appReady(page);
      const knowledge = page.locator('.project-knowledge');
      // Phones show the chats first
      if (viewport.name === 'mobile') await page.getByRole('button', { name: 'Knowledge', exact: true }).click();
      await expect(knowledge.locator('.project-instructions')).toContainText('Set a budget, preferences');
      await knowledge.getByRole('button', { name: 'Add', exact: true }).click();
      await knowledge.locator('.project-instructions-input').fill('Metric units, prices in CZK');
      await knowledge.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(knowledge.locator('.project-instructions-text')).toHaveText('Metric units, prices in CZK');

      const detail = await page.request.get(`/api/projects/${id}`);
      expect(((await detail.json()) as { instructions: string }).instructions).toBe('Metric units, prices in CZK');
    });

    test('a deleted project takes its chats to the trash, and a restore brings them back', async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await seedChats(page, ['Winter tyres', 'Wallbox']);
      const list = await page.request.get('/api/conversations');
      const { conversations } = (await list.json()) as { conversations: { id: string; title: string }[] };
      const tyres = conversations.find((c) => c.title === 'Winter tyres');
      const filed = await page.request.put(`/api/conversations/${tyres?.id}/project`, { data: { project_id: id } });
      expect(filed.ok()).toBeTruthy();

      await page.goto(`/#/projects/${id}`);
      await appReady(page);
      const projectChats = page.locator('.project-page .project-chat-list [data-conv-id]');
      await expect(projectChats).toHaveCount(1);
      await page.click('.chat-header-more');
      await page.getByRole('menuitem', { name: 'Delete project' }).click();
      await expect(page.locator('.modal-container')).toContainText('your chats in it move to the trash');
      await page.getByRole('button', { name: 'Delete project' }).click();

      // Gone with the project, also after a reload; the other chat stays
      await expect(page.locator('.toast', { hasText: 'Its chats are in the trash' })).toBeVisible();
      const rows = page.locator('#conversations-list [data-conv-id]');
      await openSidebar(page);
      await expect(rows).toHaveText([/Wallbox/]);
      await page.reload();
      await appReady(page);
      await openSidebar(page);
      await expect(rows).toHaveText([/Wallbox/]);

      await page.goto('/#/storage');
      await page.getByText('Recently deleted projects').click();
      await page.getByRole('button', { name: 'Restore Bikes' }).click();
      await expect(page.locator('.toast', { hasText: 'Project restored' })).toBeVisible();
      await page.goto(`/#/projects/${id}`);
      await expect(projectChats).toHaveText([/Winter tyres/]);
    });

    test("the folder icon is centred on the project's name, in the list, the bar and the selection", async ({ page }) => {
      const created = await page.request.post('/api/projects', { data: { name: 'Bikes' } });
      const { id } = (await created.json()) as { id: string };
      await seedChats(page, ['Winter tyres', 'Wallbox']);
      const list = await page.request.get('/api/conversations');
      const { conversations } = (await list.json()) as { conversations: { id: string; title: string }[] };
      const tyres = conversations.find((c) => c.title === 'Winter tyres');
      const filed = await page.request.put(`/api/conversations/${tyres?.id}/project`, { data: { project_id: id } });
      expect(filed.ok()).toBeTruthy();
      expect((await page.request.post(`/api/conversations/${tyres?.id}/pin`)).ok()).toBeTruthy();

      await page.goto(`/#/projects/${id}`);
      await appReady(page);
      await openSidebar(page);
      expect.soft(await iconOffsetPx(page.locator('#conversations-list .conversation-project'))).toBeLessThan(1);

      await page.click('#user-menu-btn');
      await page.click('#select-chats-btn');
      expect.soft(await iconOffsetPx(page.locator('#selection-move'))).toBeLessThan(1);
      expect.soft(await iconOffsetPx(page.locator('#selection-trash'))).toBeLessThan(1);
      await page.click('#selection-cancel');

      // The bar names the project in a chat; on phones only while the chat is new
      if (viewport.name === 'desktop') await page.click(`#conversations-list [data-conv-id="${tyres?.id}"] .conversation-title`);
      else await page.click('#new-chat-btn');
      expect.soft(await iconOffsetPx(page.locator('#chat-header .chat-header-project'))).toBeLessThan(1);
    });
  });
}
