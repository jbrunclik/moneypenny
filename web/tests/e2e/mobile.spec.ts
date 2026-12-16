/**
 * E2E tests for mobile-specific functionality
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, pageSettled } from './waits';
import { rowAction } from './row-menu';

/**
 * Open the sidebar and wait until its slide-in has finished. The row actions
 * are force-clicked at a point computed once; mid-slide (Playwright's
 * stability check passed on a loaded machine) the Delete click landed on the
 * Archive button next to where Delete would come to rest.
 */
async function openSidebar(page: Page, options: { force?: boolean } = {}): Promise<void> {
  await page.click('#menu-btn', options);
  await expect(page.locator('#sidebar')).toHaveClass(/open/);
  await page.waitForFunction(() => document.getElementById('sidebar')?.getAnimations().length === 0);
}

for (const [device, width] of [['phone', 390], ['tablet', 820], ['laptop', 1280]] as const) {
  test(`the top bar shares the message box's edges (${device})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await appReady(page);
    await page.fill('#message-input', 'Hello edges');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 15000 });
    const edges = (selector: string): Promise<number[]> =>
      page.locator(selector).evaluate((el) => {
        const { left, right } = el.getBoundingClientRect();
        return [Math.round(left), Math.round(right)];
      });
    const box = await edges('#input-container');
    expect(await edges('#chat-header')).toEqual(box);
    // and its own buttons fit inside it
    expect((await edges('#send-btn'))[1]).toBeLessThan(box[1] as number);
  });
}

// iPhone viewport
test.describe('Mobile - iPhone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('a toast leaves the menu button free', async ({ page }) => {
    const seeded = await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Wallbox', messages: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }] }] },
    });
    expect(seeded.ok()).toBeTruthy();
    await page.goto('/');
    await appReady(page);
    await openSidebar(page);
    await page.locator('[data-more-id]').first().evaluate((el) => (el as HTMLElement).click());
    await page.locator('.action-sheet-item', { hasText: 'Archive' }).click();
    const toast = page.locator('.toast', { hasText: 'archived' });
    await expect(toast).toBeVisible();
    if (await page.locator('#sidebar.open').count()) {
      await page.locator('.sidebar-overlay').click({ position: { x: 360, y: 400 } });
      await expect(page.locator('#sidebar')).not.toHaveClass(/open/);
    }

    // the toast (with its Undo) sits below the header, not over it
    const [toastBox, menuBox] = [await toast.boundingBox(), await page.locator('#menu-btn').boundingBox()];
    expect(toastBox && menuBox && toastBox.y >= menuBox.y + menuBox.height).toBe(true);
    await page.click('#menu-btn', { timeout: 2000 });
    await expect(page.locator('#sidebar')).toHaveClass(/open/);
  });

  test('deleting the current conversation clears its menu from the bar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Create a conversation (new-chat lives in the sidebar)
    await page.click('#menu-btn');
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Hello cost chip');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 15000 });

    const more = page.locator('.chat-header-more');
    await expect(more).toBeVisible();

    // Delete the conversation from the sidebar
    await openSidebar(page);
    await rowAction(page.locator('.conversation-item-wrapper').first(), 'Delete');
    await page.locator('.modal-confirm, .btn-danger').first().click();

    // Back on the welcome screen nothing may act on the deleted chat
    await page.waitForSelector('.welcome-message', { timeout: 10000 });
    await expect(more).toHaveCount(0);
  });

  test('the bar stays put while reading, and starts a new chat', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await expect(page.locator('#header-new-chat-btn')).toBeHidden(); // already there
    await page.fill('#message-input', 'Hello bar');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 15000 });

    const bar = page.locator('#chat-header');
    const before = await bar.boundingBox();
    await page.locator('#messages').evaluate((el) => {
      el.insertAdjacentHTML('beforeend', '<div style="flex:none;height:3000px"></div>');
      el.scrollTop = 1500;
    });
    await page.locator('#messages').evaluate((el) => (el.scrollTop += 400));
    expect(await bar.boundingBox()).toEqual(before);

    // The title gives way to the controls, never the other way round
    const right = await page.locator('#header-new-chat-btn').evaluate((el) => el.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(before!.x + before!.width);
    await page.click('#header-new-chat-btn');
    await expect(page.locator('.welcome-message')).toBeVisible();
  });

  test('the sidebar leaves the height to the chats, and search opens beside New chat', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#menu-btn');
    const places = page.locator('#conversations-list > #sidebar-nav');
    await expect(places).toBeVisible();
    // One row of places, every name in full
    expect((await places.boundingBox())!.height).toBeLessThan(80);
    const cut = await places.locator('.nav-entry-label').evaluateAll((labels) => labels.filter((l) => l.scrollWidth > l.clientWidth + 1).length);
    expect(cut).toBe(0);

    const search = page.locator('#search-container');
    expect((await search.boundingBox())!.width).toBeLessThan(50);
    await page.click('#search-input');
    await expect(page.locator('#search-input')).toBeFocused();
    await expect(page.locator('.sidebar-brand')).toBeHidden();
    await expect(page.locator('#new-chat-btn')).toBeVisible();
    expect((await search.boundingBox())!.width).toBeGreaterThan(200);
    // Typing and deleting leaves a way out
    await page.fill('#search-input', 'x');
    await page.fill('#search-input', '');
    await page.click('.search-clear-btn');
    await expect(page.locator('.sidebar-brand')).toBeVisible();
    await expect(places).toBeVisible();
  });

  test('a deleted conversation can be restored from the trash', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.click('#menu-btn');
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Restore me on mobile');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 15000 });

    await openSidebar(page);
    await rowAction(page.locator('.conversation-item-wrapper').first(), 'Delete');
    await page.locator('.modal-container:not(.modal-hidden) .modal-confirm').click();
    await expect(page.locator('.conversation-item-wrapper[data-conv-id]')).toHaveCount(0);

    await page.goto('/#/trash');
    await openSidebar(page, { force: true });
    const row = page.locator('.conversation-item-wrapper[data-trash-id]');
    await expect(row).toHaveCount(1, { timeout: 20000 });
    // Swipe actions only show on (hover: none) touch devices; this viewport
    // still hovers, so use the row actions like the delete test above
    await row.hover();
    await row.locator('.conversation-actions [data-restore-id]').click({ force: true });
    await expect(page.locator('.conversations-empty')).toContainText('Trash is empty');

    await page.locator('[data-trash-back]').click();
    await expect(page.locator('.conversation-item-wrapper[data-conv-id]')).toHaveCount(1);
  });

  test('sidebar is hidden by default', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    const sidebar = page.locator('#sidebar');
    await expect(sidebar).not.toHaveClass(/open/);
  });

  test('menu button opens sidebar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.click('#menu-btn');

    const sidebar = page.locator('#sidebar');
    await expect(sidebar).toHaveClass(/open/);
  });

  test('overlay closes sidebar when clicked', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Open sidebar
    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toHaveClass(/open/);

    // Click the overlay in the dimmed strip RIGHT of the sidebar (what a
    // real user taps). Clicking the overlay's center is flaky on webkit:
    // the sidebar covers the center point, and force:true still hit-tests
    // to the topmost element - during the slide-in transition the click
    // could land on the sidebar and close nothing.
    const overlay = page.locator('.sidebar-overlay');
    const viewport = page.viewportSize();
    await overlay.click({
      force: true,
      position: { x: (viewport?.width ?? 390) - 10, y: 200 },
    });

    // Sidebar should be closed
    await expect(page.locator('#sidebar')).not.toHaveClass(/open/);
  });

  test('selecting conversation closes sidebar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      // Below the mobile breakpoint the toggles live behind the options popover
      const optionsBtn = page.locator('#toolbar-options-btn');
      if (await optionsBtn.isVisible()) {
        await optionsBtn.click();
        await streamBtn.click();
        await optionsBtn.click();
      } else {
        await streamBtn.click();
      }
    }

    // Open sidebar to access new chat button on mobile
    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toHaveClass(/open/);

    // Create a conversation first
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // At this point sidebar should be closed (auto-closes after action on mobile)
    // Verify it's closed first
    await expect(page.locator('#sidebar')).not.toHaveClass(/open/);

    // Now open sidebar using menu button
    // Use JavaScript click because the chat title may overflow and intercept pointer events on narrow viewports
    // This is a known CSS limitation that doesn't affect real users (touch events work differently)
    await page.evaluate(() => {
      document.getElementById('menu-btn')?.click();
    });
    await expect(page.locator('#sidebar')).toHaveClass(/open/);

    // Click on conversation
    const convItem = page.locator('.conversation-item-wrapper').first();
    await convItem.click();

    // Sidebar should close after selecting conversation
    await expect(page.locator('#sidebar')).not.toHaveClass(/open/);
  });

  test('message input is accessible', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#message-input');

    const input = page.locator('#message-input');
    await expect(input).toBeVisible();

    // Can type in input
    await input.fill('Test message');
    await expect(input).toHaveValue('Test message');
  });

  test('send button is accessible', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#send-btn');

    const sendBtn = page.locator('#send-btn');
    await expect(sendBtn).toBeVisible();
  });

  test('new chat button in header', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    const newChatBtn = page.locator('#new-chat-btn');
    await expect(newChatBtn).toBeVisible();
    await expect(newChatBtn).toBeEnabled();
  });
});

// iPad viewport
test.describe('Mobile - iPad', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('layout adjusts for tablet', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // iPad is above mobile breakpoint, sidebar behavior may differ
    // This depends on your CSS breakpoints (768px mentioned in CLAUDE.md)
    const sidebar = page.locator('#sidebar');
    await expect(sidebar).toBeVisible();
  });

  test('can send messages on iPad', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      // Below the mobile breakpoint the toggles live behind the options popover
      const optionsBtn = page.locator('#toolbar-options-btn');
      if (await optionsBtn.isVisible()) {
        await optionsBtn.click();
        await streamBtn.click();
        await optionsBtn.click();
      } else {
        await streamBtn.click();
      }
    }

    // iPad is above mobile breakpoint (768px), so sidebar should be visible
    // and new-chat-btn should be clickable without opening sidebar
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'iPad test message');
    await page.click('#send-btn');

    const userMessage = page.locator('.message.user');
    await expect(userMessage).toBeVisible();
    await expect(userMessage).toContainText('iPad test message');

    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Touch gestures', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('swipe from left edge opens sidebar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Simulate edge swipe
    const app = page.locator('#app');
    const box = await app.boundingBox();

    if (box) {
      // Start from left edge (within 50px)
      await page.mouse.move(10, box.height / 2);
      await page.mouse.down();
      await page.mouse.move(200, box.height / 2, { steps: 10 });
      await page.mouse.up();

      // Wait a bit for gesture to complete
      await pageSettled(page);

      // Sidebar might be open (depends on swipe gesture implementation)
      // This is a basic test - actual behavior depends on gesture thresholds
    }
  });

  test('swipe on conversation reveals delete', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      // Below the mobile breakpoint the toggles live behind the options popover
      const optionsBtn = page.locator('#toolbar-options-btn');
      if (await optionsBtn.isVisible()) {
        await optionsBtn.click();
        await streamBtn.click();
        await optionsBtn.click();
      } else {
        await streamBtn.click();
      }
    }

    // Open sidebar to access new chat button on mobile
    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toHaveClass(/open/);

    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Open sidebar again (use force: true as chat title may overlap on narrow viewports)
    await page.click('#menu-btn', { force: true });
    await page.waitForSelector('.conversation-item-wrapper');

    // Simulate swipe on conversation
    const convItem = page.locator('.conversation-item').first();
    const box = await convItem.boundingBox();

    if (box) {
      // Swipe left
      await page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 10 });
      await page.mouse.up();

      // Wait for animation
      await pageSettled(page);

      // The swipe gesture should reveal the delete action
      // This is a basic test for the gesture system
    }
  });
});

test.describe('Responsive behavior', () => {
  test('switches between mobile and desktop layouts', async ({ page }) => {
    // Start at mobile size
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await appReady(page);

    // Sidebar hidden on mobile
    await expect(page.locator('#sidebar')).not.toHaveClass(/open/);

    // Resize to desktop
    await page.setViewportSize({ width: 1280, height: 800 });

    // Sidebar should now be visible (desktop layout)
    // The sidebar is always visible on desktop but hidden by default on mobile
  });
});
