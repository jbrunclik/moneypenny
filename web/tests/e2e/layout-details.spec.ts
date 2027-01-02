/**
 * Small layout rules that only a browser can check: the app's font on every
 * control, text that is never cut, and edges and icons that line up.
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, pageSettled } from './waits';

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 812 };

async function box(target: Locator): Promise<{ left: number; right: number; middle: number }> {
  const b = await target.boundingBox();
  if (!b) throw new Error('not on the page');
  return { left: b.x, right: b.x + b.width, middle: b.y + b.height / 2 };
}

/** Where the element's own text starts and ends, and the middle of its first line. */
async function textBox(target: Locator): Promise<{ left: number; right: number; middle: number }> {
  return target.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const all = range.getBoundingClientRect();
    const first = range.getClientRects()[0] ?? all;
    return { left: all.left, right: all.right, middle: first.top + first.height / 2 };
  });
}

const isCut = (target: Locator): Promise<boolean> => target.evaluate((el) => el.scrollWidth > el.clientWidth);

async function openAdmin(page: Page): Promise<void> {
  await page.goto('/');
  await appReady(page);
  if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
  await page.click('#user-menu-btn');
  await page.click('#admin-btn');
  await expect(page.locator('#admin-people tbody tr')).not.toHaveCount(0);
  await pageSettled(page);
}

/** How far the target's middle is from the middle of the text's first line. */
const offLine = async (target: Locator, text: Locator): Promise<number> =>
  Math.abs((await box(target)).middle - (await textBox(text)).middle);

async function openPlannerWithMisfit(page: Page): Promise<void> {
  const event = (id: string, summary: string, start: string, end: string, extra = {}) => ({
    id, summary, start: `2024-12-25T${start}:00`, end: `2024-12-25T${end}:00`, is_all_day: false, calendar_id: 'primary', ...extra,
  });
  await page.clock.setFixedTime(new Date('2024-12-25T16:00:00'));
  await page.request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: true } });
  await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              weather: { temperature_high: 8, temperature_low: 2, precipitation: 0, symbol_code: 'clearsky_day', summary: '2-8°C' },
              events: [event('r1', 'Finish the newsletter', '17:30', '18:30', { task_id: 't1', needs_change: 'Overlaps Client meeting with the whole family, 17:00-18:00' })],
              tasks: [{ id: 't1', content: 'Finish the newsletter', priority: 4, project_name: 'Website', due_date: '2024-12-25T22:00:00' }],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          weather_connected: true,
          server_time: '2024-12-25T16:00:00',
        },
      },
  });
  await page.goto('/#/planner');
  await expect(page.locator('.planner-item-reserved')).toBeVisible();
  await pageSettled(page);
}

async function openLibrary(page: Page): Promise<void> {
  await page.request.post('/test/set-memories-data', {
    data: {
      memories: [
        {
          id: 'm1', content: 'Has a golden retriever', category: 'fact',
          created_at: '2026-01-01T00:00:00', updated_at: '2026-02-01T00:00:00', previous_content: 'Has a dog',
        },
      ],
    },
  });
  await page.request.post('/test/set-kv-store-data', {
    data: { namespaces: [{ namespace: 'news', key_count: 1 }], keys: { news: [{ key: 'topics', value: 'science' }] } },
  });
  await page.goto('/#/storage');
  await expect(page.locator('.library-page .app-data-group')).toBeVisible();
  await pageSettled(page);
}

for (const [name, size] of [['desktop', DESKTOP], ['phone', PHONE]] as const) {
  test.describe(`layout details (${name})`, () => {
    test.beforeEach(({ page }) => page.setViewportSize(size));

    test("every control uses the app's font", async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      const others = await page.evaluate(() =>
        [...document.querySelectorAll('button, input, textarea, select')]
          .filter((el) => !getComputedStyle(el).fontFamily.includes('Inter'))
          .map((el) => el.id || el.className)
      );
      expect(others).toEqual([]);
    });

    test('the greeting starts where the message box does', async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      const greeting = await box(page.locator('.welcome-head'));
      const composer = await box(page.locator('.input-container'));
      expect(Math.abs(greeting.left - composer.left)).toBeLessThan(1);
    });

    test('Library marks the section on screen, or the one just picked', async ({ page }) => {
      await openLibrary(page);
      const current = page.locator('.chat-header-tab[aria-current]');
      await expect(current).toHaveText('Memories');
      for (const label of ['App data', 'Documents', 'Memories']) {
        await page.locator('.chat-header-tab', { hasText: label }).click();
        await expect(current).toHaveText(label);
      }
    });

    test("an open App data group's menu is level with its name", async ({ page }) => {
      await openLibrary(page);
      await page.locator('.app-data-group summary').click();
      const more = await box(page.locator('.app-data-group > .btn-icon'));
      const summary = await box(page.locator('.app-data-group summary'));
      expect(Math.abs(more.middle - summary.middle)).toBeLessThan(1);
    });

    test("a chat row's clock, count and time are level with its title", async ({ page, request }) => {
      const messages = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }];
      const reminder = { kind: 'reminder', text: 'Water the tomatoes' };
      const seeded = await request.post('/test/seed', {
        data: {
          conversations: [
            { title: 'One job', messages, unread: true, scheduled_items: [reminder] },
            { title: 'Two jobs', messages, scheduled_items: [reminder, reminder] },
            { title: 'Archived in a project', messages },
          ],
        },
      });
      const archived = (await seeded.json()).conversation_ids[2];
      const project = await (await request.post('/api/projects', { data: { name: 'Bikes' } })).json();
      await request.put(`/api/conversations/${archived}/project`, { data: { project_id: project.id } });
      expect((await request.post(`/api/conversations/${archived}/archive`)).ok()).toBe(true);

      await page.goto('/');
      await appReady(page);
      if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
      for (const title of ['One job', 'Two jobs']) {
        const row = page.locator('.conversation-item', { hasText: title });
        await expect(row.locator('.conversation-preview')).toBeVisible();
        await pageSettled(page);
        for (const part of ['.conversation-jobs svg', '.conversation-time']) {
          expect(await offLine(row.locator(part), row.locator('.conversation-title')), `${title} ${part}`).toBeLessThan(1);
        }
      }
      const one = page.locator('.conversation-item', { hasText: 'One job' });
      expect(await offLine(one.locator('.unread-badge'), one.locator('.conversation-title'))).toBeLessThan(1);

      // A project's name makes the second line too
      await page.goto('/#/archive');
      const row = page.locator('.conversation-item', { hasText: 'Archived in a project' });
      await expect(row.locator('.conversation-project')).toBeAttached();
      if (!(await page.locator('#sidebar').evaluate((el) => el.getBoundingClientRect().right > 0))) await page.click('#menu-btn');
      await pageSettled(page);
      expect(await offLine(row.locator('.conversation-time'), row.locator('.conversation-title'))).toBeLessThan(1);
    });

    test("the planner's weather and warnings are level with their lines", async ({ page }) => {
      await openPlannerWithMisfit(page);
      const date = await textBox(page.locator('.dashboard-day-meta').first());
      const weather = await textBox(page.locator('.weather-badge-temp').first());
      expect(Math.abs(weather.middle - date.middle)).toBeLessThan(1);
      // On a phone the warning wraps: the icon stays by its first line
      const note = page.locator('.planner-item-misfit').first();
      const firstLine = await note.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.lastChild as Text);
        const line = range.getClientRects()[0] as DOMRect;
        return line.top + line.height / 2;
      });
      expect(Math.abs((await box(note.locator('svg'))).middle - firstLine)).toBeLessThan(1.5);
    });

    test("text actions end on the content's edge", async ({ page }) => {
      await openAdmin(page);
      const refresh = await textBox(page.locator('.admin-refresh'));
      const row = await box(page.locator('.admin-updated'));
      expect(Math.abs(refresh.right - row.right)).toBeLessThan(1.5);
    });

    test('the research offer: its buttons are level with their lines', async ({ page, request }) => {
      await request.post('/test/set-deep-research', {
        data: {
          offer: { question: 'Transfer a car', context: 'family of four, Prague', sub_questions: ['What do agencies charge?'], run_now: false },
          step_ms: 150,
        },
      });
      await page.goto('/');
      await appReady(page);
      await page.fill('#message-input', 'Help me transfer a car registration');
      await page.click('#send-btn');
      const offer = page.locator('.research-offer');
      await expect(offer.locator('.research-offer__start')).toBeVisible({ timeout: 15000 });
      await pageSettled(page);
      const remove = offer.locator('.research-offer__remove');
      const question = await offer.locator('.research-offer__item textarea').evaluate((el) => {
        const style = getComputedStyle(el);
        return el.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
      });
      expect(Math.abs((await box(remove.locator('svg'))).middle - question)).toBeLessThan(1.5);
      const edit = await box(offer.locator('.research-offer__context-edit svg'));
      const context = await textBox(offer.locator('.research-offer__context-text'));
      expect(Math.abs(edit.middle - context.middle)).toBeLessThan(3);
      // The button is 44px for a finger, its line stays a line
      const line = await offer.locator('.research-offer__context').evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      expect(line).toBeLessThan(1.3);
    });
  });
}

test.describe('nothing is cut on a phone', () => {
  test.beforeEach(({ page }) => page.setViewportSize(PHONE));

  test("the planner's title and a reserved time", async ({ page }) => {
    await openPlannerWithMisfit(page);
    expect(await isCut(page.locator('#current-chat-title'))).toBe(false);
    const source = page.locator('.planner-item-task .planner-item-source');
    expect((await box(page.locator('.planner-item-reserved'))).right).toBeLessThanOrEqual((await box(source)).right + 0.5);
  });

  test("the admin tools' table", async ({ page }) => {
    await page.route('**/api/admin/overview*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const money = (formatted: string) => ({ usd: 1, amount: 1, formatted });
      body.spend.users = [{
        name: 'Jana', today: money('278.30 Kč'), month: money('1,639.90 Kč'), month_chats: 42, month_turns: 518, over_threshold: true,
      }];
      await route.fulfill({ response, json: body });
    });
    await openAdmin(page);
    expect(await isCut(page.locator('.ledger-frame:has(#admin-people)'))).toBe(false);
  });
});
