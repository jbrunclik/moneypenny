/**
 * E2E: every chat screen opens the same way. Program chats (Sports,
 * Language) and the planner have pages of their own around the chat, but
 * opening one must do what opening any chat does (openChatScreen): follow a
 * reply still being written, bring back unconfirmed sends, restore the draft.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady } from './waits';
import { messageAction } from './message-menu';

const PROGRAMS = [{ id: 'pushups', name: 'Push-ups', emoji: '💪', created_at: '2026-01-01T00:00:00', quick_actions: [] }];

const SCREENS = [
  { name: 'a program chat', hash: '/#/sports/pushups', api: '/api/sports/pushups/conversation' },
  { name: 'the planner', hash: '/#/planner', api: '/api/planner/conversation' },
];

const CHAT_ENDPOINTS = '**/chat/{stream,batch}';
const OTHER_REPLY = 'The other chat answers';

/** Open the screen and wait for its own opening reply (session start, proactive analysis). */
async function openScreen(page: Page, request: APIRequestContext, hash: string): Promise<void> {
  await request.post('/test/set-sports-programs', { data: { programs: PROGRAMS } });
  await request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: false } });
  await page.goto(hash);
  // Not the chat shown before (the draft test's other chat has one reply too)
  await expect(page.locator('.message.assistant', { hasText: OTHER_REPLY })).toHaveCount(0);
  await expect(page.locator('.message.assistant:not(.streaming)')).toHaveCount(1, { timeout: 15000 });
  await expect(page.locator('#send-btn')).toHaveClass(/btn-send/, { timeout: 20000 });
}

for (const screen of SCREENS) {
  test.describe(screen.name, () => {
    test('opened while its reply is running elsewhere, streams it in', async ({ page, context, request }) => {
      const phone = await context.newPage();
      await openScreen(phone, request, screen.hash);

      // Held until this page shows it: a reply with only a slow stream was over
      // before a loaded WebKit had opened the page (CI, Dec 21 2026)
      await request.post('/test/set-emit-thinking', { data: { emit: true, until_released: true } });
      await phone.fill('#message-input', 'Sent from the phone');
      await phone.click('#send-btn');
      await expect(phone.locator('.message.assistant.streaming')).toBeVisible();
      // The reply's placeholder is saved a moment after the question
      await expect
        .poll(async () => ((await (await request.get(screen.api)).json()) as { streaming_message_id: string | null }).streaming_message_id)
        .toBeTruthy();

      await page.goto(screen.hash);
      await expect(page.locator('.message.user').last()).toContainText('Sent from the phone');
      await expect(page.locator('.message.assistant.streaming')).toBeVisible({ timeout: 10000 });
      await request.post('/test/release-thinking');
      const live = page.locator('.message.assistant').last();
      await expect(live).toContainText('mock response', { timeout: 20000 });
      await expect(live).not.toHaveClass(/streaming/, { timeout: 20000 });
      await phone.close();
    });

    test('opening it reports the chat read, as any chat (the app-icon badge counts unread chats)', async ({ page, request }) => {
      await openScreen(page, request, screen.hash);
      if (screen.hash.includes('planner')) {
        await expect(page.locator('#planner-dashboard:not(:has(.loading-line))')).toBeVisible({ timeout: 10000 });
      }
      const { id } = (await (await request.get(screen.api)).json()) as { id: string };
      // Written on another device while this one was elsewhere
      await page.goto('/#/');
      await request.post(`/api/conversations/${id}/chat/batch`, { data: { message: 'From the phone' } });

      const read = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/api/conversations/${id}/read`));
      await page.goto(screen.hash);
      await expect(page.locator('.message.user', { hasText: 'From the phone' })).toBeVisible({ timeout: 15000 });
      const { message_count } = (await read).postDataJSON() as { message_count: number };
      const { message_pagination } = (await (await request.get(`/api/conversations/${id}`)).json()) as {
        message_pagination: { total_count: number };
      };
      expect(message_count).toBe(message_pagination.total_count);
    });

    test('Incognito turned on here is still on after a reload, as in any chat', async ({ page, request }) => {
      await openScreen(page, request, screen.hash);
      const incognito = page.locator('#anonymous-btn');
      const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/anonymous-mode'));
      await incognito.dispatchEvent('click');
      await expect(incognito).toHaveClass(/active/);
      await saved;

      await page.reload();
      await expect(page.locator('.message.assistant:not(.streaming)')).toHaveCount(1, { timeout: 15000 });
      await expect(incognito).toHaveClass(/active/);
    });

    test('a message sent from another device shows up on the next sync', async ({ page, request }) => {
      await openScreen(page, request, screen.hash);
      // The page's own first GET creates the planner; one from here racing it
      // could create a second (see the planner test in sync-other-device.spec.ts)
      if (screen.hash.includes('planner')) {
        await expect(page.locator('#planner-dashboard:not(:has(.loading-line))')).toBeVisible({ timeout: 10000 });
      }
      const { id } = (await (await request.get(screen.api)).json()) as { id: string };
      await request.post(`/api/conversations/${id}/chat/batch`, { data: { message: 'From the phone' } });
      await expect
        .poll(
          async () => {
            await page.evaluate(() => (window as unknown as { __testIncrementalSync: () => Promise<void> }).__testIncrementalSync());
            return page.locator('.message.user', { hasText: 'From the phone' }).count();
          },
          { timeout: 10000 }
        )
        .toBe(1);
    });

    test('a failed send is resent on its own after a reload', async ({ page, request }) => {
      await openScreen(page, request, screen.hash);
      await page.route(CHAT_ENDPOINTS, (route) => route.abort('failed'));
      await page.fill('#message-input', 'Survive the reload');
      await page.click('#send-btn');
      await expect(page.locator('.message--send-failed')).toBeVisible({ timeout: 20000 });

      await page.unroute(CHAT_ENDPOINTS);
      await page.reload();
      await expect(page.locator('.message.user', { hasText: 'Survive the reload' })).toHaveCount(1, { timeout: 20000 });
      await expect(page.locator('.message.assistant').last()).toContainText('mock response', { timeout: 20000 });
      await expect(page.locator('.message--send-failed')).toHaveCount(0);
      await expect(page.locator('.toast-info')).toContainText('Resent 1 message.');
    });

    test('reopened, its latest reply keeps its actions in view', async ({ page, request }) => {
      await openScreen(page, request, screen.hash);
      await page.reload();
      await expect(page.locator('.message.assistant')).toHaveCount(1, { timeout: 15000 });
      await expect(page.locator('.message.assistant').last()).toHaveClass(/message--latest-assistant/);
    });

    test('keeps its own draft, and no other chat\'s', async ({ page, request }) => {
      const seeded = await request.post('/test/seed', {
        data: { conversations: [{ title: 'Other', messages: [{ role: 'user', content: 'a?' }, { role: 'assistant', content: OTHER_REPLY }] }] },
      });
      const [other] = (await seeded.json()).conversation_ids as string[];
      await page.goto(`/#/conversations/${other}`);
      await appReady(page);
      await page.fill('#message-input', 'Draft for the other chat');

      await openScreen(page, request, screen.hash);
      await expect(page.locator('#message-input')).toHaveValue('');
      await page.fill('#message-input', 'Draft for this screen');

      await page.goto(`/#/conversations/${other}`);
      await expect(page.locator('.message.assistant')).toContainText(OTHER_REPLY);
      await expect(page.locator('#message-input')).toHaveValue('Draft for the other chat');
      await page.goto(screen.hash);
      await expect(page.locator('.message.assistant', { hasText: OTHER_REPLY })).toHaveCount(0);
      await expect(page.locator('.message.assistant')).toHaveCount(1, { timeout: 15000 });
      await expect(page.locator('#message-input')).toHaveValue('Draft for this screen');
    });
  });
}

test('a compacted program chat shows where its summary ends, as any chat does', async ({ page, request }) => {
  await request.post('/test/set-sports-programs', { data: { programs: PROGRAMS } });
  // Above CONVERSATION_COMPACTION_THRESHOLD (30)
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: `Message number ${i + 1}` }));
  await request.post('/test/seed', {
    data: { conversations: [{ program: 'sports:pushups', messages, compaction: { summary: 'Training so far.', covered_count: 20, generation: 1 } }] },
  });
  await page.goto('/#/sports/pushups');
  await expect(page.locator('.message')).toHaveCount(40, { timeout: 15000 });
  const divider = page.locator('#messages .compaction-divider');
  await expect(divider).toBeVisible();
  await expect(divider.locator('xpath=preceding-sibling::div[contains(@class,"message")][1]')).toContainText('Message number 20');
  await expect(page.locator('.message.message--compacted')).toHaveCount(20);
});

for (const [route, leave] of [
  ['the planner', (page: Page) => page.evaluate(() => { window.location.hash = '#/planner'; })],
  ['New Chat', (page: Page) => page.locator('#new-chat-btn').click()],
] as const) {
  test(`leaving a Language program for ${route} takes its quick-actions bar along`, async ({ page, request }) => {
    await request.post('/test/set-language-programs', {
      data: { programs: [{ id: 'de', name: 'German', emoji: '🇩🇪', created_at: '2026-01-01T00:00:00', quick_actions: [{ id: 'qa1', label: 'Drill', prompt: 'Drill me' }] }] },
    });
    await request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: false } });
    await page.goto('/#/language/de');
    await expect(page.locator('body.has-quick-actions')).toHaveCount(1, { timeout: 15000 });

    await leave(page);

    await expect(page.locator('body.has-quick-actions')).toHaveCount(0);
  });
}

test('a planner message from an earlier visit can be edited, as in any chat', async ({ page, request }) => {
  await request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: false } });
  await page.goto('/#/planner');
  await expect(page.locator('#planner-dashboard:not(:has(.loading-line))')).toBeVisible({ timeout: 10000 });
  const { id } = (await (await request.get('/api/planner/conversation')).json()) as { id: string };
  await request.post(`/api/conversations/${id}/chat/batch`, { data: { message: 'Move my run to Friday' } });

  // Opened again: the message comes with the page, not from this visit's turn
  await page.reload();
  const sent = page.locator('.message.user', { hasText: 'Move my run to Friday' });
  await expect(sent).toBeVisible({ timeout: 15000 });
  await messageAction(sent, 'Edit and resend');

  await expect(page.locator('.message-edit-textarea')).toHaveValue('Move my run to Friday');
});

test('a message typed while a program chat opens goes nowhere, not to the chat shown before', async ({ page, request }) => {
  const seeded = await request.post('/test/seed', {
    data: { conversations: [{ title: 'Before', messages: [{ role: 'user', content: 'q?' }, { role: 'assistant', content: 'a!' }] }] },
  });
  const [beforeId] = (await seeded.json()).conversation_ids as string[];
  await request.post('/test/set-sports-programs', { data: { programs: PROGRAMS } });
  await page.goto(`/#/conversations/${beforeId}`);
  await expect(page.locator('.message.assistant', { hasText: 'a!' })).toBeVisible();

  // The program's chat is slow to arrive
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/sports/pushups/conversation', async (route) => {
    await held;
    await route.continue();
  });
  const sends: string[] = [];
  page.on('request', (r) => {
    if (/\/chat\/(stream|batch)/.test(r.url())) sends.push(r.url());
  });
  await page.evaluate(() => { window.location.hash = '#/sports/pushups'; });
  await expect(page.locator('.programs-page')).toBeVisible();
  await page.fill('#message-input', 'Typed too early');
  await page.keyboard.press('Enter');
  // Refused, and said so
  await expect(page.getByText('The chat is still loading. Try again in a moment.')).toBeVisible();
  release();

  expect(sends).toEqual([]);
  const before = (await (await request.get(`/api/conversations/${beforeId}`)).json()) as { messages: { content: string }[] };
  expect(before.messages.map((m) => m.content)).toEqual(['q?', 'a!']);
});

test('a message deleted on another device leaves the program chat on its own page', async ({ page, request }) => {
  await openScreen(page, request, '/#/sports/pushups');
  const { id } = (await (await request.get('/api/sports/pushups/conversation')).json()) as { id: string };
  await request.post(`/api/conversations/${id}/chat/batch`, { data: { message: 'From the phone' } });
  const sync = () => page.evaluate(() => (window as unknown as { __testIncrementalSync: () => Promise<void> }).__testIncrementalSync());
  await expect.poll(async () => { await sync(); return page.locator('.message.user').count(); }, { timeout: 10000 }).toBe(1);

  // The phone deletes the message (history rewritten: the merge re-renders)
  const conv = (await (await request.get('/api/sports/pushups/conversation')).json()) as { messages: { id: string; content: string }[] };
  const fromPhone = conv.messages.find((m) => m.content === 'From the phone');
  expect((await request.delete(`/api/messages/${fromPhone!.id}`)).ok()).toBe(true);
  await expect.poll(async () => { await sync(); return page.locator('.message.user').count(); }, { timeout: 10000 }).toBe(0);

  // Still the program's page, not the plain chat view
  expect(page.url()).toContain('#/sports/pushups');
  await expect(page.getByRole('button', { name: 'More program actions' })).toBeVisible();
});

test('a long program chat opens on its newest page and loads older ones on scroll, as any chat does', async ({ page, request }) => {
  await request.post('/test/set-sports-programs', { data: { programs: PROGRAMS } });
  const messages = Array.from({ length: 120 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: `Message number ${i + 1}` }));
  await request.post('/test/seed', { data: { conversations: [{ program: 'sports:pushups', messages }] } });
  await page.goto('/#/sports/pushups');
  await expect(page.locator('.message').last()).toContainText('Message number 120', { timeout: 15000 });
  await expect(page.locator('.message')).toHaveCount(50);

  await expect
    .poll(
      async () => {
        await page.evaluate(() => (document.getElementById('messages')!.scrollTop = 0));
        return page.locator('.message').count();
      },
      { timeout: 20000 }
    )
    .toBe(120);
  await expect(page.locator('.message').first()).toContainText('Message number 1');
});
