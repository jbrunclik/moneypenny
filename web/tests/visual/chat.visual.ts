/**
 * Visual regression tests for chat interface
 */
import { test, expect } from '../global-setup';
import { openMessageMenu } from '../e2e/message-menu';
import { appReady, openSidebar, pageSettled } from '../e2e/waits';

test.describe('Visual: Chat Interface', () => {
  test('empty conversation state', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Wait for welcome message to appear
    await page.waitForSelector('.welcome-message');

    await pageSettled(page);

    await expect(page).toHaveScreenshot('empty-conversation.png', {
      fullPage: true,
    });
  });

  test('conversation with messages', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Send a message
    await page.fill('#message-input', 'Hello, this is a test message!');
    await page.click('#send-btn');

    // Wait for response
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('conversation-with-messages.png', {
      fullPage: true,
    });
  });

  test('sidebar with conversations', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Create multiple conversations
    for (let i = 0; i < 3; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Test message ${i + 1}`);
      await page.click('#send-btn');
      // Finished, not just started: the title arrives with the done event
      await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 10000 });
    }
    // Every generated title has landed
    await expect(page.locator('.conversation-item-wrapper', { hasText: 'New chat' })).toHaveCount(0);

    await pageSettled(page);

    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-conversations.png');
  });

  test('sidebar in selection mode', async ({ page, request }) => {
    await request.post('/test/seed', {
      data: {
        conversations: ['Trip ideas', 'Grocery list', 'Homework help'].map((title) => ({
          title,
          messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }],
        })),
      },
    });
    await page.goto('/');
    await expect(page.locator('#conversations-list .conversation-item')).toHaveCount(3);
    await page.click('#user-menu-btn');
    await page.click('#select-chats-btn');
    await page.locator('#conversations-list .conversation-item').first().click();
    await pageSettled(page);

    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-selection.png');
  });

  test('message input focused', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Focus on input
    await page.focus('#message-input');

    // Type some text
    await page.fill('#message-input', 'Typing a message...');

    // The send button enables once app loading settles (disabled = isLoading
    // || empty input) - wait for the steady state or the snapshot races
    await expect(page.locator('#send-btn')).toBeEnabled();

    await expect(page.locator('.input-container')).toHaveScreenshot('input-focused.png');
  });

  test('message input focused with attachment', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Attach a tiny image so the preview strip renders above the input
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    await page.locator('#file-input').setInputFiles({
      name: 'test.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await page.waitForSelector('.file-preview:not(.hidden)');

    await page.focus('#message-input');
    await page.fill('#message-input', 'Typing a message...');

    // Deterministic toolbar state: the model selector races 'Loading...' -> 'Fast'
    await expect(page.locator('#current-model-name')).toHaveText('Fast');

    // The focus frame must wrap the WHOLE card: preview strip + input
    // (regression: the preview kept its grey border while focused)
    await expect(page.locator('.input-wrapper')).toHaveScreenshot(
      'input-focused-with-attachment.png'
    );
  });

  test('model selector dropdown', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    // The three-model menu overlaps the greeting, which shows through the
    // glass: the shot starts from its final text (it gains the name once the
    // user loads) and a page at rest
    await expect(page.locator('.welcome-message h2')).toHaveText(/^Good (morning|afternoon|evening), Local\.$/);
    await pageSettled(page);

    // Open model selector dropdown
    const modelSelectorBtn = page.locator('#model-selector-btn');
    await modelSelectorBtn.click();

    // Wait for dropdown to be visible
    await expect(page.locator('#model-dropdown')).not.toHaveClass(/hidden/);
    await pageSettled(page);

    // The open menu itself (it floats above the toolbar, outside its box -
    // a toolbar-only screenshot never showed it)
    // maxDiffPixels: the menu hangs from the composer's top edge, and with three
    // rows its last row lands on a half pixel that rounds up or down with the
    // composer's exact height - CI's visual job and the baseline workflow
    // differed by exactly 1 px on that row (284 px of text, Nov 19 2026). A wrong
    // or missing row changes thousands.
    await expect(page.locator('#model-dropdown')).toHaveScreenshot('model-selector.png', {
      maxDiffPixels: 400,
    });
  });
});

test.describe('Visual: Long Content Wrapping', () => {
  test('long URL in user message wraps correctly', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Send a message with a very long URL
    const longUrl = 'https://www.example.com/very/long/path/that/should/wrap/properly/in/the/message/bubble/without/breaking/layout/file.pdf';
    await page.fill('#message-input', longUrl);
    await page.click('#send-btn');

    // Wait for response
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Wait for animations
    await pageSettled(page);

    // Screenshot the user message to verify URL wrapping
    const userMessage = page.locator('.message.user').first();
    await expect(userMessage).toHaveScreenshot('user-message-long-url.png');
  });

  test('wide table widens the message bubble on desktop', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // A table wide enough to exceed the 800px message column
    const wideTableMarkdown = `Here's a wide comparison table:

| Quarterly metric | January 2026 | February 2026 | March 2026 | April 2026 | May 2026 | June 2026 | July 2026 |
|------------------|--------------|---------------|------------|------------|----------|-----------|-----------|
| Total revenue    | 1,234,567 Kč | 2,345,678 Kč  | 987,654 Kč | 876,543 Kč | 1,111 Kč | 2,222 Kč  | 3,333 Kč  |
| Operating margin | 23.4 percent | 21.7 percent  | 19.2 pct   | 24.8 pct   | 22.1 pct | 20.5 pct  | 25.0 pct  |
| Active users     | 4,321        | 5,432         | 6,543      | 7,654      | 8,765    | 9,876     | 10,987    |`;

    const setResponse = await page.request.post('/test/set-mock-response', {
      data: { response: wideTableMarkdown },
    });
    if (!setResponse.ok()) {
      throw new Error(`Failed to set mock response: ${setResponse.status()}`);
    }

    await page.fill('#message-input', 'Show me a wide table');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant table', { timeout: 10000 });
    await pageSettled(page);
    await page.request.post('/test/clear-mock-response');

    // The bubble widens to contain the table, but the page itself must
    // never scroll horizontally
    const hasHorizontalScroll = await page.evaluate(() => {
      const messages = document.getElementById('messages')!;
      return messages.scrollWidth > messages.clientWidth + 1;
    });
    expect(hasHorizontalScroll).toBe(false);

    // Screenshot the full messages area so the breakout is visible
    await expect(page.locator('#messages')).toHaveScreenshot('desktop-wide-table.png');
  });

  test('a table of steps keeps its table where there is room, and is a list where not', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    const streamBtn = page.locator('#stream-btn');
    if ((await streamBtn.getAttribute('aria-pressed')) === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    const plan = `| Blok | Pořadí | Cvik | Náčiní | Objem | Pauza | Technika / Pokyny |
|---|---|---|---|---|---|---|
| A | 1A–3A | **Shyby – klastry** | Kruhy \`01\` | 4, 4, 3 op. | 45 s | První série 4 op., druhá 4, třetí 3; lopatky dolů před každým opakováním |
| A | 1B–3B | **Kliky na zemi** | Vlastní | 3× 16 op. | 60 s | Pevný střed, lokty 45°, celkem 48 op.; poslední série do RPE 8 |
| B | 1–5 | **Kettlebell swing** | KB 20 kg | 5× 10 op. | 60 s | Hinge, ne dřep; výdech nahoře, dráha 3,5 m volná |`;
    const setResponse = await page.request.post('/test/set-mock-response', { data: { response: plan } });
    if (!setResponse.ok()) {
      throw new Error(`Failed to set mock response: ${setResponse.status()}`);
    }
    await page.fill('#message-input', 'Show me the session');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant .table-steps', { state: 'attached', timeout: 10000 });
    await page.request.post('/test/clear-mock-response');
    const table = page.locator('.message.assistant table');
    const steps = page.locator('.message.assistant .table-steps');

    // A wide window widens the reply: the table, sentences on a line or two
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(table).toBeVisible();
    await expect(steps).toBeHidden();

    // A narrow reading column (a small window with the sidebar open): the list
    await page.setViewportSize({ width: 1050, height: 900 });
    await expect(steps).toBeVisible();
    await expect(table).toBeHidden();
    await pageSettled(page);
    await expect(page.locator('.message.assistant').first()).toHaveScreenshot('desktop-table-steps.png');
  });

  test('short message displays correctly', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Send a short message
    await page.fill('#message-input', 'ahoj');
    await page.click('#send-btn');

    // Wait for response
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Wait for animations
    await pageSettled(page);

    // Screenshot the user message to verify it doesn't collapse
    const userMessage = page.locator('.message.user').first();
    await expect(userMessage).toHaveScreenshot('user-message-short.png');
  });
});

test.describe('Visual: Chat States', () => {
  // Note: Loading state test removed as it's inherently flaky - the mock responds too quickly
  // to reliably capture the loading state. Would require artificially slowing down the mock.

  test('options menu, and what is on for the next message', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    await page.click('#toolbar-options-btn');
    await pageSettled(page);
    await expect(page.locator('.toolbar-toggles')).toHaveScreenshot('options-menu.png', { maxDiffPixels: 400 });

    await page.click('#search-btn');
    await page.click('#toolbar-options-btn');
    await page.click('#anonymous-btn');
    await expect(page.locator('.composer-mode')).toHaveCount(2);
    await pageSettled(page);
    await expect(page.locator('.input-container')).toHaveScreenshot('composer-modes.png');
  });
});

test.describe('Visual: Answer feedback', () => {
  for (const given of [false, true]) {
    test(`reply actions with feedback ${given ? 'given' : 'not given'}`, async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
      await page.click('#new-chat-btn');
      await page.fill('#message-input', 'When is ballet?');
      await page.click('#send-btn');
      const reply = page.locator('.message.assistant:not(.streaming)').last();
      await reply.waitFor({ timeout: 10000 });
      await reply.hover();
      const thumb = reply.locator('.message-feedback-btn');
      if (given) {
        await thumb.click();
        await page.locator('.action-sheet-item', { hasText: 'Too long' }).click();
        await expect(thumb).toHaveAttribute('aria-pressed', 'true');
        await page.locator('.toast').waitFor({ state: 'detached', timeout: 10000 });
      }
      await reply.hover();
      await pageSettled(page);
      await expect(reply.locator('.message-actions')).toHaveScreenshot(
        `reply-actions-feedback-${given ? 'given' : 'none'}.png`
      );
    });
  }
});

const LONG_READ = [
  '## Lisbon',
  '',
  '| Day | Morning walk | Afternoon museum | Evening dinner |',
  '|---|---|---|---|',
  '| Saturday | Alfama and the castle | Gulbenkian collection | Cervejaria Ramiro |',
  '| Sunday | Belém tower by tram | Tile museum | Time Out Market |',
  '',
  '```python',
  'total = flights + hotel + dinners + museums + trams + coffee + cakes + taxis + souvenirs + tips + insurance',
  '```',
].join('\n');

const DRAFT_REPLY = [
  'The opening time is at the end now.',
  '',
  '```draft',
  'V sobotu otevíráme v Karlíně. Stavte se na kávu a poznejte lidi, kteří za prodejnou stojí.',
  '',
  'Od devíti jsme tu pro vás.',
  '```',
].join('\n');

test.describe('Visual: A draft', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('stands apart from the words about it', async ({ page }) => {
    const ask = { role: 'user', content: 'Napiš příspěvek o nové prodejně' };
    const again = { role: 'user', content: 'Čas otevření dej na konec' };
    const reply = { role: 'assistant', content: DRAFT_REPLY };
    await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Post', messages: [ask, reply, again, reply] }] },
    });
    await page.goto('/');
    await appReady(page);
    await openSidebar(page);
    await page.locator('.conversation-item-wrapper', { hasText: 'Post' }).click();
    await page.waitForSelector('.draft');
    await pageSettled(page);
    await expect(page).toHaveScreenshot('draft-phone.png');
  });
});

test.describe('Visual: Wide content on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a folded message, a table with more columns, long code lines', async ({ page }) => {
    const pasted = Array.from({ length: 9 }, (_, i) => `Pasted line ${i + 1} of the notes`).join('\n');
    await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Trip', messages: [{ role: 'user', content: pasted }, { role: 'assistant', content: LONG_READ }] }] },
    });
    await page.goto('/');
    await appReady(page);
    await openSidebar(page);
    await page.locator('.conversation-item-wrapper', { hasText: 'Trip' }).click();
    await page.waitForSelector('.table-column-btn:not([hidden])');
    await page.mouse.move(0, 0); // left at the bubble's edge, it shows the hover buttons or not by chance
    await pageSettled(page);
    await expect(page).toHaveScreenshot('wide-content-phone.png');
  });
});

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 832 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`Visual: A reply's menu (${name})`, () => {
    test.use({ viewport });

    test('names what the row under the reply leaves out', async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      await page.fill('#message-input', 'When is ballet?');
      await page.click('#send-btn');
      const reply = page.locator('.message.assistant:not(.streaming)').last();
      await reply.waitFor({ timeout: 10000 });
      await pageSettled(page);
      await openMessageMenu(reply);
      // The time of day would change the baseline
      await page.locator('.action-sheet-caption').evaluate((el) => (el.textContent = '12:00 PM'));
      await pageSettled(page);
      await expect(page).toHaveScreenshot(`reply-menu-${name}.png`);
    });
  });
}

test.describe('Visual: Thinking Indicator', () => {
  for (const [name, width] of [['desktop', 1280], ['mobile', 390]] as const) {
    test(`thinking details, opened (${name})`, async ({ page, request }) => {
      const thoughts = Array.from(
        { length: 5 },
        (_, i) => `**Checking source ${i + 1}**\n\nThe shop page gives the price and the tank size, but says nothing about the noise at night.`
      ).join('\n\n');
      await request.post('/test/set-emit-thinking', { data: { emit: true, text: thoughts } });
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      await appReady(page);
      if (width > 768) await page.click('#new-chat-btn');
      const streamBtn = page.locator('#stream-btn');
      if ((await streamBtn.getAttribute('aria-pressed')) !== 'true') await streamBtn.dispatchEvent('click');
      await page.locator('#search-btn').dispatchEvent('click');
      await page.fill('#message-input', 'Please think about this question');
      await page.click('#send-btn');
      const reply = page.locator('.message.assistant:not(.streaming)');
      await expect(reply).toContainText('mock response', { timeout: 10000 });
      await reply.locator('.thinking-toggle').click();
      await page.mouse.move(0, 0);
      await pageSettled(page);
      await expect(reply).toHaveScreenshot(`thinking-details-${name}.png`);
    });
  }

  test('message with streaming response', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Ensure streaming is enabled
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed !== 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Send a message containing "think" to trigger thinking events
    await page.fill('#message-input', 'Please think about this question');
    await page.click('#send-btn');

    // Wait for streaming to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });

    // Wait for animations to complete
    await expect(assistantMessage).not.toHaveClass(/streaming/);
    await pageSettled(page);

    // Screenshot the message (may or may not have thinking indicator based on timing)
    await expect(assistantMessage).toHaveScreenshot('message-with-streaming-response.png');
  });

  test('message with tool usage', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Ensure streaming is enabled
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed !== 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Enable search to trigger web_search tool
    const searchBtn = page.locator('#search-btn');
    await searchBtn.dispatchEvent('click');

    // Send a message
    await page.fill('#message-input', 'Search for something');
    await page.click('#send-btn');

    // Wait for streaming to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });

    // Wait for animations
    await expect(assistantMessage).not.toHaveClass(/streaming/);
    await pageSettled(page);

    // Screenshot the message (may or may not have tool indicator based on timing)
    await expect(assistantMessage).toHaveScreenshot('message-with-tool-usage.png');
  });
});

test.describe('Visual: Sync UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }
  });

  test('unread badge on conversation', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation to switch to
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Inject unread badge via JS to simulate sync update
    // (since the mock server doesn't support multi-tab sync simulation)
    await page.evaluate(() => {
      const convItem = document.querySelector('.conversation-item-wrapper:not(.active) .conversation-item');
      if (convItem) {
        const badge = document.createElement('span');
        badge.className = 'unread-badge';
        badge.textContent = '3';
        convItem.insertBefore(badge, convItem.querySelector('.conversation-time')); // same slot Sidebar.ts renders it in
      }
    });

    // Wait for any animations
    await pageSettled(page);

    // Screenshot the sidebar showing unread badge
    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-unread-badge.png');
  });

  test('unread badge with high count (99+)', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation to switch to
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Inject unread badge with 99+ count
    await page.evaluate(() => {
      const convItem = document.querySelector('.conversation-item-wrapper:not(.active) .conversation-item');
      if (convItem) {
        const badge = document.createElement('span');
        badge.className = 'unread-badge';
        badge.textContent = '99+';
        convItem.insertBefore(badge, convItem.querySelector('.conversation-time')); // same slot Sidebar.ts renders it in
      }
    });

    // Wait for any animations
    await pageSettled(page);

    // Screenshot just the conversation item with badge
    const convItem = page.locator('.conversation-item-wrapper:not(.active)').first();
    await expect(convItem).toHaveScreenshot('conversation-unread-99plus.png');
  });
});
