/**
 * Changes made on ANOTHER device reach this one on the regular poll tick.
 *
 * The other device is the API (same user). Every test uses the incremental
 * sync only: the old timestamp sync noticed archive/trash/delete solely on a
 * full sync, which a tab that stays visible never runs - so chats deleted on
 * the phone lingered on the desktop. (The older sync.spec.ts tests forced
 * full syncs and masked that.)
 */
import { test, expect } from '../global-setup';

declare global {
  interface Window {
    __testIncrementalSync: () => Promise<void>;
  }
}

let ids: { alpha: string; beta: string };

test.beforeEach(async ({ page, request }) => {
  const seeded = await request.post('/test/seed', {
    data: {
      conversations: [
        { title: 'Alpha', messages: [{ role: 'user', content: 'a?' }, { role: 'assistant', content: 'a!' }] },
        { title: 'Beta', messages: [{ role: 'user', content: 'b?' }, { role: 'assistant', content: 'b!' }] },
      ],
    },
  });
  const [alpha, beta] = (await seeded.json()).conversation_ids as string[];
  if (alpha === undefined || beta === undefined) throw new Error('seed returned fewer than two conversations');
  ids = { alpha, beta };
  await page.goto('/');
  await expect(page.locator('.conversation-item-wrapper', { hasText: 'Alpha' })).toBeVisible();
});

const item = (page: import('@playwright/test').Page, title: string) =>
  page.locator('.conversation-item-wrapper', { hasText: title });

/** The held reply's thinking heading: the server's event, so the turn is live
 * there (the indicator itself shows on the client at the send). */
const HELD_HEADING = 'Holding the reply';

/** Hold the next reply open (thinking, until released): a steering send then
 * lands inside it on any runner, not after a fast reply already finished. */
async function holdNextReply(request: import('@playwright/test').APIRequestContext): Promise<void> {
  await request.post('/test/set-emit-thinking', {
    data: { emit: true, text: `**${HELD_HEADING}**\n\nA moment.`, until_released: true },
  });
}

/** Send from `p` into the held reply and wait until the server answered it
 * (the steering is saved before the answer), then let the reply finish. */
async function steerHeldReply(
  p: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  text: string
): Promise<void> {
  const answered = p.waitForResponse((r) => r.url().includes('/chat/stream') && r.request().method() === 'POST');
  await p.fill('#message-input', text);
  await p.click('#send-btn');
  await answered;
  await request.post('/test/release-thinking');
}

async function poll(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => window.__testIncrementalSync());
}

test('a chat archived on another device leaves the sidebar', async ({ page, request }) => {
  await request.post(`/api/conversations/${ids.alpha}/archive`);
  await poll(page);
  await expect(item(page, 'Alpha')).toHaveCount(0);
  await expect(item(page, 'Beta')).toBeVisible();
});

test('a chat moved to the trash on another device leaves the sidebar', async ({ page, request }) => {
  await request.delete(`/api/conversations/${ids.alpha}`);
  await poll(page);
  await expect(item(page, 'Alpha')).toHaveCount(0);
});

test('a chat deleted for good on another device leaves the sidebar', async ({ page, request }) => {
  await request.delete(`/api/conversations/${ids.alpha}`);
  await request.delete(`/api/conversations/${ids.alpha}/permanent`);
  await poll(page);
  await expect(item(page, 'Alpha')).toHaveCount(0);
});

test('the open chat trashed on another device closes with a notice', async ({ page, request }) => {
  await item(page, 'Alpha').click();
  await expect(page.locator('.message.assistant')).toContainText('a!');

  await request.delete(`/api/conversations/${ids.alpha}`);
  await poll(page);

  await expect(page.locator('.toast')).toContainText('moved to the trash on another device');
  await expect(page.locator('.message.assistant')).toHaveCount(0);
});

test('a chat restored on another device comes back without an unread badge', async ({ page, request }) => {
  await request.delete(`/api/conversations/${ids.alpha}`);
  await poll(page);
  await expect(item(page, 'Alpha')).toHaveCount(0);

  await request.post(`/api/conversations/${ids.alpha}/restore`);
  await poll(page);

  await expect(item(page, 'Alpha')).toBeVisible();
  await expect(item(page, 'Alpha').locator('.unread-badge')).toHaveCount(0);
});

test('a pin on another device moves the chat to Pinned', async ({ page, request }) => {
  await request.post(`/api/conversations/${ids.beta}/pin`);
  await poll(page);
  await expect(page.locator('.conversation-group-label').first()).toHaveText('Pinned');
  await expect(page.locator('.conversation-item-wrapper').first()).toContainText('Beta');
});

test('a rename on another device shows up', async ({ page, request }) => {
  await request.patch(`/api/conversations/${ids.beta}`, { data: { title: 'Beta renamed' } });
  await poll(page);
  await expect(item(page, 'Beta renamed')).toBeVisible();
});

test.describe('the open chat', () => {
  test.beforeEach(async ({ page }) => {
    // Batch mode on the API side; the open page only reads
    await item(page, 'Alpha').click();
    await expect(page.locator('.message.assistant')).toContainText('a!');
    // Marks the rendered DOM: a full re-render would drop it
    await page.evaluate(() => document.querySelector('.message.user')!.setAttribute('data-kept', '1'));
  });

  test('messages sent on another device appear in place, without a reload', async ({ page, request }) => {
    await request.post(`/api/conversations/${ids.alpha}/chat/batch`, { data: { message: 'From the phone' } });
    await poll(page);

    await expect(page.locator('.message.user').last()).toContainText('From the phone');
    await expect(page.locator('.message.assistant').last()).toContainText('mock response');
    await expect(page.locator('.message.user[data-kept="1"]')).toHaveCount(1);
  });

  test('a message deleted on another device disappears', async ({ page, request }) => {
    const reply = await page.locator('.message.assistant').last().getAttribute('data-message-id');
    await request.delete(`/api/messages/${reply}`);
    await poll(page);

    await expect(page.locator(`.message[data-message-id="${reply}"]`)).toHaveCount(0);
  });

  test('a reply streaming on another device streams in here too', async ({ page, context, request }) => {
    await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
    const phone = await context.newPage();
    await phone.goto(`/#/conversations/${ids.alpha}`);
    await expect(phone.locator('.message.assistant')).toContainText('a!');
    await phone.fill('#message-input', 'Stream from the phone');
    await phone.click('#send-btn');
    await expect(phone.locator('.message.assistant.streaming')).toBeVisible();

    // Successive poll ticks: the reply's placeholder is saved a moment
    // after the user message
    const streaming = page.locator('.message.assistant.streaming');
    await expect
      .poll(async () => {
        await poll(page);
        return streaming.count();
      }, { timeout: 10000 })
      .toBe(1);

    const live = page.locator('.message.assistant').last();
    await expect(page.locator('.message.user').last()).toContainText('Stream from the phone');
    await expect(live).toContainText('mock response', { timeout: 20000 });
    await expect(live).not.toHaveClass(/streaming/, { timeout: 20000 });
    await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });
    await phone.close();
  });
});

test('a rename on another device updates the open chat\'s header too', async ({ page, request }) => {
  await item(page, 'Alpha').click();
  await expect(page.locator('.message.assistant')).toContainText('a!');

  await request.patch(`/api/conversations/${ids.alpha}`, { data: { title: 'Alpha renamed' } });
  await poll(page);

  await expect(page.locator('#current-chat-title').first()).toHaveText('Alpha renamed');
});

test('the planner merges messages from another device in place', async ({ page, request }) => {
  await request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: false } });
  await page.goto('/#/planner');
  // Wait for the LOADED dashboard (the loading placeholder shares its id):
  // the page's own GET creates the planner on first visit, and a concurrent
  // GET from here could create a second one (no uniqueness, see TODO.md) -
  // the phone's message then went to a planner this page wasn't showing
  await expect(page.locator('#planner-dashboard:not(:has(.loading-line))')).toBeVisible({ timeout: 10000 });
  const planner = await (await request.get('/api/planner/conversation')).json();
  const plannerId = (planner.id ?? planner.conversation?.id) as string;
  await page.evaluate(() => document.getElementById('planner-dashboard')!.setAttribute('data-kept', '1'));

  await request.post(`/api/conversations/${plannerId}/chat/batch`, { data: { message: 'Plan from the phone' } });
  // The planner has its own count-based poll inside the same tick
  await poll(page);

  await expect(page.locator('.message.user').last()).toContainText('Plan from the phone');
  await expect(page.locator('#planner-dashboard[data-kept="1"]')).toHaveCount(1);
});

test('an open agent chat merges messages from another device in place', async ({ page, request }) => {
  const seed = await request.post('/test/seed-agent-with-approval', { data: { name: 'Synced Agent' } });
  const { conversation_id: convId } = (await seed.json()) as { conversation_id: string };
  await page.goto(`/#/conversations/${convId}`);
  await expect(page.locator('.message').first()).toBeVisible({ timeout: 10000 });

  await request.post(`/api/conversations/${convId}/chat/batch`, { data: { message: 'Asked from the phone' } });
  // The change log reports the agent chat like the planner's and a program's
  await poll(page);

  await expect(page.locator('.message.user').last()).toContainText('Asked from the phone');
});

test.describe('unread state shared across devices', () => {
  test('a chat read on another device loses its badge here', async ({ page, request }) => {
    // The other device adds a turn: unread here
    await request.post(`/api/conversations/${ids.beta}/chat/batch`, { data: { message: 'From the phone' } });
    await poll(page);
    await expect(item(page, 'Beta').locator('.unread-badge')).toHaveText('2');

    // ...and reads it there
    await request.post(`/api/conversations/${ids.beta}/read`, { data: { message_count: 4 } });
    await poll(page);
    await expect(item(page, 'Beta').locator('.unread-badge')).toHaveCount(0);
  });

  test('reading a chat here clears it for the other devices', async ({ page, request }) => {
    await request.post(`/api/conversations/${ids.beta}/chat/batch`, { data: { message: 'From the phone' } });
    await item(page, 'Beta').click();
    await expect(page.locator('.message.user').last()).toContainText('From the phone');

    await expect
      .poll(async () => {
        const list = await (await request.get('/api/conversations')).json();
        const beta = list.conversations.find((c: { id: string }) => c.id === ids.beta);
        return beta.message_count - beta.read_count;
      })
      .toBe(0);
  });

  test('badges show on first load, from the server', async ({ page, request }) => {
    await request.post(`/api/conversations/${ids.beta}/chat/batch`, { data: { message: 'From the phone' } });
    await page.reload();
    await expect(item(page, 'Beta').locator('.unread-badge')).toHaveText('2');
  });
});

test("a poll during this device's own first turn doesn't revert the new title", async ({ page, request }) => {
  await page.click('#new-chat-btn');
  await request.post('/test/set-stream-delay', { data: { delay_ms: 120 } });
  await page.fill('#message-input', 'Plan a cinema trip');
  await page.click('#send-btn');
  await expect(page.locator('.message.assistant.streaming')).toBeVisible();
  // The regular poll tick lands mid-turn and sees the untitled conversation
  await page.waitForTimeout(800); // 800ms into the turn: the poll lands mid-turn, before the title
  await poll(page);

  await expect(page.locator('.message.assistant')).not.toHaveClass(/streaming/, { timeout: 20000 });
  await expect(page.locator('.conversation-item-wrapper.active')).not.toContainText('New chat');
  await expect(page.locator('#current-chat-title').first()).not.toHaveText('New chat');
  await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });
});

test.describe("this device's own changes echoing back", () => {
  test.beforeEach(async ({ page }) => {
    await item(page, 'Alpha').click();
    await expect(page.locator('.message.assistant')).toContainText('a!');
    // Marks the rendered DOM: a full re-render would drop it
    await page.evaluate(() => document.querySelector('.message.user')!.setAttribute('data-kept', '1'));
  });

  test('a steered turn does not trigger a full re-render on the next poll', async ({ page, request }) => {
    await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
    await request.post('/test/set-consume-steering', { data: { consume: true } });
    await page.fill('#message-input', 'Long answer please');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant.streaming');
    await page.fill('#message-input', 'Actually keep it short');
    await page.click('#send-btn');
    await expect(page.locator('.message.user', { hasText: 'Actually keep it short' })).toBeVisible();
    await expect(page.locator('.message.assistant.streaming')).toHaveCount(0, { timeout: 30000 });
    await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });

    await poll(page);
    await page.waitForTimeout(800); // a span for a wrong removal by the sync to show (the kept message must stay)
    await expect(page.locator('.message.user[data-kept="1"]')).toHaveCount(1);
  });

  test('deleting a message does not trigger a full re-render on the next poll', async ({ page }) => {
    const reply = page.locator('.message.assistant').last();
    const id = (await reply.getAttribute('data-message-id'))!;
    // The app's own delete (the action-row button -> confirm dialog)
    await page.evaluate((mid) => {
      window.dispatchEvent(new CustomEvent('message:delete', { detail: { messageId: mid } }));
    }, id);
    await page.locator('.modal-confirm').click();
    await expect(page.locator(`.message[data-message-id="${id}"]`)).toHaveCount(0);

    await poll(page);
    await page.waitForTimeout(800); // a span for a wrong removal by the sync to show (the kept message must stay)
    await expect(page.locator('.message.user[data-kept="1"]')).toHaveCount(1);
  });

});

test.describe('two tabs of one browser (one shared outbox)', () => {
  test("opening the chat in another tab doesn't fail this tab's send in flight", async ({ page, context }) => {
    const tab = await context.newPage();
    await tab.goto(`/#/conversations/${ids.alpha}`);
    await expect(tab.locator('.message.assistant')).toContainText('a!');
    // Hold the send on the wire: its outbox entry stays unconfirmed
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await tab.route('**/chat/stream', async (route) => {
      await held;
      await route.continue();
    });
    await tab.fill('#message-input', 'Sent from the other tab');
    await tab.click('#send-btn');
    await expect(tab.locator('.message.user', { hasText: 'Sent from the other tab' })).toBeVisible();

    await item(page, 'Alpha').click();
    await expect(page.locator('.message.assistant')).toContainText('a!');
    await expect(page.locator('.message--send-failed')).toHaveCount(0);

    release();
    await expect(tab.locator('.message.assistant').last()).toContainText('mock response', { timeout: 20000 });
    await expect(tab.locator('.message--send-failed, .message--send-pending')).toHaveCount(0);
    await expect
      .poll(async () => {
        await poll(page);
        return page.locator('.message.user', { hasText: 'Sent from the other tab' }).count();
      }, { timeout: 10000 })
      .toBe(1);
    await expect(page.locator('.message--send-failed')).toHaveCount(0);
    await tab.close();
  });

  test("a closed tab's failed send clears once the server has it", async ({ page, request }) => {
    const id = '0b6a3c2e-6f0d-4c43-9a1e-5d2f7f1b9c11';
    await page.evaluate(
      ({ convId, msgId }) => {
        const entry = {
          id: msgId, conversationId: convId, content: 'Lost in a closed tab', files: [], filesDropped: false,
          forceTools: [], anonymousMode: false, createdAt: new Date().toISOString(), status: 'pending',
          ownerTab: 'closed-tab',
        };
        localStorage.setItem('ai-chatbot-send-outbox-v1', JSON.stringify({ [convId]: [entry] }));
      },
      { convId: ids.alpha, msgId: id }
    );
    await item(page, 'Alpha').click();
    await expect(page.locator(`.message[data-message-id="${id}"].message--send-failed`)).toBeVisible();

    // It did land after all (the closed tab's request reached the server)
    await request.post(`/api/conversations/${ids.alpha}/chat/batch`, {
      data: { message: 'Lost in a closed tab', client_message_id: id },
    });
    await poll(page);

    await expect(page.locator(`.message[data-message-id="${id}"]`)).not.toHaveClass(/message--send-failed/);
    await expect(page.locator('.message.user', { hasText: 'Lost in a closed tab' })).toHaveCount(1);
    await expect(page.locator('.message.assistant').last()).toContainText('mock response');
    expect(await page.evaluate(() => localStorage.getItem('ai-chatbot-send-outbox-v1'))).toBeNull();
  });
});

test.describe('archive and trash views follow another device', () => {
  test('the archive view shows a chat archived elsewhere and drops one unarchived', async ({ page, request }) => {
    await page.goto('/#/archive');
    await expect(page.locator('.archive-view-header')).toBeVisible();
    const archived = (title: string) => page.locator('.conversation-item-wrapper', { hasText: title });

    await request.post(`/api/conversations/${ids.alpha}/archive`);
    await poll(page);
    await expect(archived('Alpha')).toBeVisible();

    await request.post(`/api/conversations/${ids.alpha}/unarchive`);
    await poll(page);
    await expect(archived('Alpha')).toHaveCount(0);
  });

  test('the trash view and its badge follow trash, restore and delete-forever elsewhere', async ({ page, request }) => {
    const trashRows = page.locator('.conversation-item-wrapper[data-trash-id]');
    await request.delete(`/api/conversations/${ids.alpha}`);
    await poll(page);
    await expect(page.locator('.user-menu-trash .trash-count')).toHaveText('1', { useInnerText: false });

    await page.goto('/#/trash');
    await expect(page.locator('.archive-view-header')).toBeVisible();
    await expect(trashRows).toHaveCount(1);

    await request.delete(`/api/conversations/${ids.beta}`);
    await poll(page);
    await expect(trashRows).toHaveCount(2);

    await request.post(`/api/conversations/${ids.alpha}/restore`);
    await poll(page);
    await expect(trashRows).toHaveCount(1);

    await request.delete(`/api/conversations/${ids.beta}/permanent`);
    await poll(page);
    await expect(trashRows).toHaveCount(0);
  });
});

test("a send while another device's reply is running steers that reply (one turn)", async ({ page, context, request }) => {
  await item(page, 'Alpha').click();
  await expect(page.locator('.message.assistant')).toContainText('a!');

  await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
  // The running reply reads the steering (unread, a follow-up answers it)
  await request.post('/test/set-consume-steering', { data: { consume: true } });
  const phone = await context.newPage();
  await phone.goto(`/#/conversations/${ids.alpha}`);
  await expect(phone.locator('.message.assistant')).toContainText('a!');
  await holdNextReply(request);
  await phone.fill('#message-input', 'Long answer please');
  await phone.click('#send-btn');
  // Its turn runs on the server once it streams (the bubble alone shows at
  // the send: under load this device's send could still start a turn first)
  await expect(phone.locator('.message.assistant.streaming .thinking-heading')).toHaveText(HELD_HEADING, { timeout: 15000 });

  // This device hasn't polled yet: it sends a regular message into the held reply
  await steerHeldReply(page, request, 'Keep it short');

  const texts = (p: import('@playwright/test').Page) =>
    p.locator('.message.user, .message.assistant').evaluateAll((els) =>
      els.map((el) => (el.classList.contains('user') ? `U:${(el.textContent ?? '').trim().slice(0, 4)}` : 'A'))
    );
  // The other device's question lands before this device's steering, and
  // the one reply streams in after both
  const live = page.locator('.message.assistant').last();
  await expect(live).toContainText('mock response', { timeout: 20000 });
  await expect(live).not.toHaveClass(/streaming/, { timeout: 20000 });
  await expect(page.locator('.message.assistant')).toHaveCount(2);
  // The other device's question arrives through sync, which can trail the
  // reply's last chunk under load: wait for the order, don't sample it once
  await expect.poll(async () => (await texts(page)).slice(2), { timeout: 10000 }).toEqual([
    'U:Long',
    'U:Keep',
    'A',
  ]);
  await expect(page.locator('.message--send-failed, .message--send-pending')).toHaveCount(0);

  // The phone shows the same single turn
  await expect(phone.locator('.message.assistant').last()).not.toHaveClass(/streaming/, { timeout: 20000 });
  await poll(phone);
  await expect(phone.locator('.message.user', { hasText: 'Keep it short' })).toHaveCount(1);
  expect((await texts(phone)).slice(2)).toEqual(['U:Long', 'U:Keep', 'A']);
  await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });
  await phone.close();
});

test("another device's question that steered this device's reply shows up here", async ({ page, context, request }) => {
  await item(page, 'Alpha').click();
  await expect(page.locator('.message.assistant')).toContainText('a!');
  await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
  await request.post('/test/set-consume-steering', { data: { consume: true } });
  const phone = await context.newPage();
  await phone.goto(`/#/conversations/${ids.alpha}`);
  await expect(phone.locator('.message.assistant')).toContainText('a!');

  // This device's turn runs on the server, held open (a fast runner finished
  // it before the phone's send: CI, Nov 26 2026)...
  await holdNextReply(request);
  await page.fill('#message-input', 'Keep it short');
  await page.click('#send-btn');
  await expect(page.locator('.message.assistant.streaming .thinking-heading')).toHaveText(HELD_HEADING, { timeout: 15000 });
  // ...and the phone, not having polled, sends into it: the server folds it in as steering
  await steerHeldReply(phone, request, 'Long answer please');
  await expect(phone.locator('.message.user', { hasText: 'Long answer please' })).toBeVisible();

  const live = page.locator('.message.assistant').last();
  await expect(live).not.toHaveClass(/streaming/, { timeout: 20000 });
  // The reply's server count includes the phone's question: this device fetches it
  await expect(page.locator('.message.user', { hasText: 'Long answer please' })).toHaveCount(1, { timeout: 10000 });
  await expect(page.locator('.message.assistant')).toHaveCount(2);
  await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });
  await phone.close();
});
