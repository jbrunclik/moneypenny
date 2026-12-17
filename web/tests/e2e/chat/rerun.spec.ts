/**
 * E2E tests for regenerate / continue / edit-and-resend (the
 * truncate-and-rerun family).
 */
import { messageAction, openMessageMenu } from '../message-menu';
import { test, expect, disableStreaming, enableStreaming, setMockResponse, clearMockResponse } from './fixtures';
import { appReady } from '../waits';

test.describe('Chat - Regenerate / Continue / Edit', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await disableStreaming(page);

    await setMockResponse(page, 'First answer');
    await page.fill('#message-input', 'Original question');
    await page.click('#send-btn');
    await expect(page.locator('.message.assistant')).toContainText('First answer', {
      timeout: 20000,
    });
  });

  test.afterEach(async ({ page }) => {
    await clearMockResponse(page);
  });

  test('regenerate replaces the last assistant response', async ({ page }) => {
    await setMockResponse(page, 'Second answer');
    await messageAction(page.locator('.message.assistant'), 'Regenerate');

    await expect(page.locator('.message.assistant')).toContainText('Second answer', {
      timeout: 20000,
    });
    // Replaced, not appended - and no duplicate user message
    await expect(page.locator('.message.assistant')).toHaveCount(1);
    await expect(page.locator('.message.user')).toHaveCount(1);
    await expect(page.locator('#messages')).not.toContainText('First answer');
  });

  test('a regenerate lost on the way keeps the old reply and offers Retry', async ({ page }) => {
    // The re-run never reaches the server (a network drop before the first
    // event): the old reply must survive - on screen and after a reload
    await page.route('**/chat/batch', (route) => route.abort('internetdisconnected'));
    await setMockResponse(page, 'Second answer');
    await messageAction(page.locator('.message.assistant'), 'Regenerate');

    const toast = page.locator('.toast').filter({ hasText: /fail|lost|network/i });
    await expect(toast).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.message.assistant')).toContainText('First answer');

    await page.reload();
    await appReady(page);
    await expect(page.locator('.message.assistant')).toContainText('First answer', { timeout: 20000 });
    await disableStreaming(page);

    // The network is back: regenerate again replaces it
    await page.unroute('**/chat/batch');
    await messageAction(page.locator('.message.assistant'), 'Regenerate');
    await expect(page.locator('.message.assistant')).toContainText('Second answer', { timeout: 20000 });
    await expect(page.locator('.message.assistant')).toHaveCount(1);
  });

  test('the Retry of a lost regenerate replaces the old reply', async ({ page }) => {
    await page.route('**/chat/batch', (route) => route.abort('internetdisconnected'));
    await setMockResponse(page, 'Second answer');
    await messageAction(page.locator('.message.assistant'), 'Regenerate');
    const retry = page.locator('.toast button', { hasText: 'Retry' });
    await expect(retry).toBeVisible({ timeout: 20000 });

    await page.unroute('**/chat/batch');
    await retry.click();
    await expect(page.locator('.message.assistant')).toContainText('Second answer', { timeout: 20000 });
    await expect(page.locator('.message.assistant')).toHaveCount(1);
    await expect(page.locator('.message.user')).toHaveCount(1);
  });

  test('a streamed regenerate lost on the way keeps the old reply too', async ({ page }) => {
    await enableStreaming(page);
    await page.route('**/chat/stream', (route) => route.abort('internetdisconnected'));
    await setMockResponse(page, 'Second answer');
    await messageAction(page.locator('.message.assistant'), 'Regenerate');

    await expect(page.locator('.toast button', { hasText: 'Retry' })).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.message.assistant')).toContainText('First answer');
    await expect(page.locator('.message.assistant')).toHaveCount(1);
  });

  test('continue appends a follow-on assistant response', async ({ page }) => {
    await setMockResponse(page, 'and the rest of it');
    await messageAction(page.locator('.message.assistant'), 'Continue');

    await expect(page.locator('.message.assistant')).toHaveCount(2, { timeout: 20000 });
    await expect(page.locator('.message.assistant').last()).toContainText('and the rest of it');
    // The original response stays; a row says the app asked for the rest
    await expect(page.locator('#messages')).toContainText('First answer');
    const row = page.locator('.message--action');
    await expect(row).toContainText('Continued');
    await expect(row).toContainText('from the answer above');
    await expect(row).not.toContainText('Do not repeat');
    // The same after a reload
    await page.reload();
    await expect(page.locator('.message--action')).toContainText('Continued');
    await expect(page.locator('.message.assistant')).toHaveCount(2);
  });

  test('a continued response can be regenerated', async ({ page }) => {
    await setMockResponse(page, 'and the rest of it');
    await messageAction(page.locator('.message.assistant'), 'Continue');
    await expect(page.locator('.message.assistant')).toHaveCount(2, { timeout: 20000 });
    await expect(page.locator('.message.assistant').last()).toContainText('and the rest of it');

    await setMockResponse(page, 'a different rest');
    await messageAction(page.locator('.message.assistant').last(), 'Regenerate');
    await expect(page.locator('.message.assistant').last()).toContainText('a different rest', { timeout: 20000 });
    await expect(page.locator('.message.assistant')).toHaveCount(2);
    await expect(page.locator('#messages')).toContainText('First answer');
  });

  test('edit-and-resend replaces the tail with the edited turn', async ({ page }) => {
    await setMockResponse(page, 'Answer to the edit');
    await messageAction(page.locator('.message.user'), 'Edit and resend');

    const textarea = page.locator('.message-edit-textarea');
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue('Original question');
    await textarea.fill('Edited question');
    await page.click('.message-edit-save');

    await expect(page.locator('.message.user')).toContainText('Edited question', {
      timeout: 20000,
    });
    await expect(page.locator('.message.assistant')).toContainText('Answer to the edit', {
      timeout: 20000,
    });
    await expect(page.locator('.message.user')).toHaveCount(1);
    await expect(page.locator('.message.assistant')).toHaveCount(1);
    await expect(page.locator('#messages')).not.toContainText('Original question');

    // Survives a reload - the truncation happened server-side
    await page.reload();
    await expect(page.locator('.message.user')).toContainText('Edited question', {
      timeout: 20000,
    });
    await expect(page.locator('#messages')).not.toContainText('Original question');
  });

  test('edits a message with an attachment in place, keeping the file', async ({ page }) => {
    // Nov 17 2026: such messages could not be edited (resending sent only the
    // text, and the truncation deleted the file)
    await page.click('#new-chat-btn');
    await setMockResponse(page, 'A one-pixel image.');
    await page.locator('#file-input').setInputFiles({
      name: 'pixel.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      ),
    });
    await page.waitForSelector('.file-preview', { timeout: 5000 });
    await page.fill('#message-input', 'What is this?');
    await page.click('#send-btn');
    await expect(page.locator('.message.assistant')).toContainText('A one-pixel image.', { timeout: 20000 });

    await setMockResponse(page, 'Its colour is black.');
    await messageAction(page.locator('.message.user'), 'Edit and resend');
    await page.locator('.message-edit-textarea').fill('What colour is it?');
    await page.click('.message-edit-save');

    await expect(page.locator('.message.assistant')).toContainText('Its colour is black.', { timeout: 20000 });
    await expect(page.locator('.message.user')).toHaveCount(1);
    await expect(page.locator('.message.user')).toContainText('What colour is it?');
    await expect(page.locator('.message.user .message-files')).toHaveCount(1);

    // Server-side: the edited text and the file survive a reload
    await page.reload();
    await expect(page.locator('.message.user')).toContainText('What colour is it?', { timeout: 20000 });
    await expect(page.locator('.message.user .message-files')).toHaveCount(1);
    await expect(page.locator('#messages')).not.toContainText('A one-pixel image.');
  });

  test('Regenerate is offered only on the last assistant message', async ({ page }) => {
    // Add a second turn
    await setMockResponse(page, 'Second turn answer');
    await page.fill('#message-input', 'Second question');
    await page.click('#send-btn');
    await expect(page.locator('.message.assistant')).toHaveCount(2, { timeout: 20000 });

    const first = page.locator('.message.assistant').first();
    const last = page.locator('.message.assistant').last();
    const regenerate = page.getByRole('menuitem', { name: 'Regenerate' });
    await openMessageMenu(first);
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    await expect(regenerate).toHaveCount(0);
    await page.keyboard.press('Escape');
    await openMessageMenu(last);
    await expect(regenerate).toBeVisible();
  });
});
