/**
 * Visual regression tests for mobile layouts
 */
import { test, expect } from '../global-setup';
import { appReady, pageSettled } from '../e2e/waits';

test.describe('Visual: Mobile iPhone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  // Helper to create a new conversation on mobile (must open sidebar first)
  async function createNewConversation(page: import('@playwright/test').Page) {
    await appReady(page);
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await page.click('#new-chat-btn');
    await page.waitForSelector('.welcome-message');
  }

  test('mobile layout', async ({ page }) => {
    await page.goto('/');
    await createNewConversation(page);
    await pageSettled(page);

    await expect(page).toHaveScreenshot('mobile-layout.png', {
      fullPage: true,
    });
  });

  test('mobile sidebar open', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Open sidebar
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');

    await pageSettled(page);

    await expect(page).toHaveScreenshot('mobile-sidebar-open.png', {
      fullPage: true,
    });
  });

  test('mobile sidebar in selection mode', async ({ page, request }) => {
    await request.post('/test/seed', {
      data: {
        conversations: ['Trip ideas', 'Grocery list', 'Homework help'].map((title) => ({
          title,
          messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello!' }],
        })),
      },
    });
    await page.goto('/');
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await expect(page.locator('#conversations-list .conversation-item')).toHaveCount(3);
    await page.click('#user-menu-btn');
    await page.click('#select-chats-btn');
    await page.locator('#conversations-list .conversation-item').first().click();
    await pageSettled(page);

    await expect(page).toHaveScreenshot('mobile-sidebar-selection.png', { fullPage: true });
  });

  test('mobile with conversation', async ({ page }) => {
    await page.goto('/');
    await createNewConversation(page);

    // Send a message (disable streaming for consistent screenshots)
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    await page.fill('#message-input', 'Mobile test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('mobile-conversation.png', {
      fullPage: true,
    });
  });

  test('mobile input area', async ({ page }) => {
    await page.goto('/');
    await createNewConversation(page);

    await page.focus('#message-input');
    await page.fill('#message-input', 'Typing on mobile...');

    await expect(page.locator('.input-container')).toHaveScreenshot('mobile-input.png');
  });

  // Note: Mobile header test removed - the header is captured as part of mobile-layout and mobile-sidebar-open tests
});

test.describe('Visual: Mobile iPad', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('ipad layout', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.waitForSelector('.welcome-message');
    await pageSettled(page);

    await expect(page).toHaveScreenshot('ipad-layout.png', {
      fullPage: true,
    });
  });

  test('ipad with messages', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.fill('#message-input', 'iPad test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('ipad-conversation.png', {
      fullPage: true,
    });
  });

  test('ipad sidebar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Create some conversations
    for (let i = 0; i < 2; i++) {
      // An upright tablet has the sidebar as a drawer: New chat is in the bar
      if (i > 0) await page.click('#header-new-chat-btn');
      await page.fill('#message-input', `Message ${i + 1}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toBeInViewport({ ratio: 1 });
    await pageSettled(page);

    await expect(page.locator('#sidebar')).toHaveScreenshot('ipad-sidebar.png');
  });
});

// Helper to create a new conversation on mobile (must open sidebar first)
async function createNewConversationMobile(page: import('@playwright/test').Page): Promise<void> {
  await appReady(page);
  await page.click('#menu-btn');
  await page.waitForSelector('.sidebar-overlay.visible');
  await page.click('#new-chat-btn');
  await page.waitForSelector('.welcome-message');
}

test.describe('Visual: Mobile Interactions', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  // Note: Conversation list with active item test removed - the sidebar with conversations
  // is covered by mobile-sidebar-open test, and testing active state is difficult on mobile
  // because the header title overlaps the menu button area after a conversation is created.

  test('empty conversations state', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Open sidebar (should show empty state)
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await pageSettled(page);

    // Screenshot the sidebar content area to show empty state message
    await expect(page.locator('.sidebar')).toHaveScreenshot(
      'mobile-conversations-empty.png'
    );
  });

  test('short user message does not wrap weirdly', async ({ page }) => {
    await page.goto('/');
    await createNewConversationMobile(page);

    // Disable streaming for consistent screenshots
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Send a very short message that could wrap character-by-character
    await page.fill('#message-input', 'hi');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await pageSettled(page);

    // Screenshot the user message to verify it doesn't wrap weirdly
    await expect(page.locator('.message.user').first()).toHaveScreenshot(
      'mobile-short-message.png'
    );
  });

  test('wide table has horizontal scroll on mobile', async ({ page }) => {
    await page.goto('/');
    await createNewConversationMobile(page);

    // Disable streaming for consistent screenshots
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Set mock response to return a wide markdown table
    const wideTableMarkdown = `Here's a table with many columns:

| Column 1 | Column 2 | Column 3 | Column 4 | Column 5 | Column 6 |
|----------|----------|----------|----------|----------|----------|
| Data A1  | Data A2  | Data A3  | Data A4  | Data A5  | Data A6  |
| Data B1  | Data B2  | Data B3  | Data B4  | Data B5  | Data B6  |
| Data C1  | Data C2  | Data C3  | Data C4  | Data C5  | Data C6  |`;

    const setResponse = await page.request.post('/test/set-mock-response', {
      data: { response: wideTableMarkdown },
    });
    // Verify the mock was set
    if (!setResponse.ok()) {
      throw new Error(`Failed to set mock response: ${setResponse.status()}`);
    }

    // Send a message to get the table response
    await page.fill('#message-input', 'Show me a table');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant table', { timeout: 10000 });


    // Clear mock response for other tests
    await page.request.post('/test/clear-mock-response');

    // The short reply settles above the composer: bottom-aligned by a
    // fractional margin (subpixel offsets differ run to run) under the
    // composer's fade gradient. The table is the subject here - top-align the
    // list and hide the composer for a pixel-stable capture. Whole-pixel line
    // and row heights: fractional ones moved the last row's text between runs.
    await page.addStyleTag({
      content:
        '.input-area { visibility: hidden !important; } .messages > .message:first-child { margin-top: 0 !important; }' +
        ' .message.assistant p { line-height: 26px !important; } .message.assistant tr { height: 40px; }',
    });
    await pageSettled(page);

    // Screenshot the assistant message with the table
    // The table should be contained within the message bubble with horizontal scroll
    await expect(page.locator('.message.assistant').first()).toHaveScreenshot(
      'mobile-wide-table.png'
    );
  });

  test('a table of steps with instructions reads as a list on mobile', async ({ page }) => {
    await page.goto('/');
    await createNewConversationMobile(page);
    const streamBtn = page.locator('#stream-btn');
    if ((await streamBtn.getAttribute('aria-pressed')) === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Squeezed into a phone, the instructions were a one-word strip (Dec 2026)
    const plan = `| Blok | Cvik | Náčiní | Objem | Pauza | Pokyny |
|---|---|---|---|---|---|
| A | **Shyby** | Kruhy \`01\` | 4, 4, 3 op. | 45 s | Lopatky dolů před každým opakováním, pomalý spoušť dolů |
| B | **Kettlebell swing** | KB 20 kg | 5× 10 op. | 60 s | Hinge, ne dřep; výdech nahoře, dráha volná |`;
    const setResponse = await page.request.post('/test/set-mock-response', { data: { response: plan } });
    if (!setResponse.ok()) {
      throw new Error(`Failed to set mock response: ${setResponse.status()}`);
    }
    await page.fill('#message-input', 'Show me the session');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant .table-steps', { timeout: 10000 });
    await page.request.post('/test/clear-mock-response');

    // The list stands in for the table, and nothing scrolls sideways
    await expect(page.locator('.message.assistant table')).toBeHidden();
    await expect(page.locator('.message.assistant .table-column-btn')).toBeHidden();
    const sideways = await page
      .locator('.message.assistant .message-content-scroll-wrapper')
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(sideways).toBe(false);

    await page.addStyleTag({
      content:
        '.input-area { visibility: hidden !important; } .messages > .message:first-child { margin-top: 0 !important; }',
    });
    await pageSettled(page);
    await expect(page.locator('.message.assistant').first()).toHaveScreenshot('mobile-table-steps.png');
  });

  test('streaming message on mobile', async ({ page }) => {
    // Test streaming response on mobile viewport
    await page.goto('/');
    await createNewConversationMobile(page);

    // Ensure streaming is enabled
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed !== 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Send a message containing "think" to trigger thinking events
    await page.fill('#message-input', 'Please think about this');
    await page.click('#send-btn');

    // Wait for streaming to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });

    await expect(assistantMessage).not.toHaveClass(/streaming/);
    await pageSettled(page);

    // Screenshot the streaming message on mobile
    await expect(assistantMessage).toHaveScreenshot('mobile-streaming-message.png');
  });

});

test.describe('Visual: Mobile swipe actions (touch device)', () => {
  // Swipe actions only render under (hover: none): emulate a real phone
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });

  test('swipe actions revealed on conversation', async ({ page }) => {
    await page.goto('/');
    await createNewConversationMobile(page);

    // Disable streaming for consistent behavior
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Create a conversation with a message
    await page.fill('#message-input', 'Test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Open sidebar
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await pageSettled(page);

    // Reveal the actions the way core/gestures.ts does after a swipe; the
    // real (hover: none) styles apply because this block runs on a touch
    // device (hasTouch + isMobile) - no inlined copies of them
    await page.evaluate(() => {
      document.querySelector('.conversation-item-wrapper')?.classList.add('swiped');
    });
    await pageSettled(page);

    // Screenshot the conversation item with revealed swipe actions
    const convItem = page.locator('.conversation-item-wrapper').first();
    await expect(convItem).toHaveScreenshot('mobile-swipe-actions.png');
  });

  test('swipe actions with unread badge', async ({ page }) => {
    await page.goto('/');
    await createNewConversationMobile(page);

    // Disable streaming for consistent behavior
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Create first conversation
    await page.fill('#message-input', 'First message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation (so we have one to add unread badge to)
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await page.click('#new-chat-btn');
    await page.waitForSelector('.welcome-message');
    await page.fill('#message-input', 'Second message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Open sidebar again
    await page.click('#menu-btn');
    await page.waitForSelector('.sidebar-overlay.visible');
    await pageSettled(page);

    // Unread badge on the other conversation, then reveal its swipe actions
    // the way core/gestures.ts does (real touch-device styles, see above)
    await page.evaluate(() => {
      const wrapper = document.querySelector('.conversation-item-wrapper:not(.active)');
      const item = wrapper?.querySelector('.conversation-item');
      if (!wrapper || !item) return;
      const badge = document.createElement('span');
      badge.className = 'unread-badge';
      badge.textContent = '5';
      item.insertBefore(badge, item.querySelector('.conversation-time')); // same slot Sidebar.ts renders it in
      wrapper.classList.add('swiped');
    });
    await pageSettled(page);

    // Screenshot the conversation item with swipe actions and unread badge
    const convItem = page.locator('.conversation-item-wrapper:not(.active)').first();
    await expect(convItem).toHaveScreenshot('mobile-swipe-actions-unread.png');
  });
});
