/**
 * E2E tests for Settings: the dialog and its sections, the custom
 * instructions, and the theme.
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, pageSettled, serverReplySaved } from './waits';

async function openSettings(page: Page): Promise<Locator> {
  await page.locator('#user-menu-btn').click();
  await page.locator('#settings-btn').click();
  const popup = page.locator('#settings-popup');
  await expect(popup.locator('.settings-section').first()).toBeVisible();
  return popup;
}

async function openInstructions(page: Page): Promise<Locator> {
  const popup = await openSettings(page);
  await popup.locator('[data-settings-tab="instructions"]').click();
  return popup.locator('#custom-instructions');
}

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
  });

  test('opens at Appearance, at its top, and every section has its content', async ({ page }) => {
    const popup = await openSettings(page);
    await expect(popup.locator('h3')).toHaveText('Settings');
    await expect(popup.locator('#text-size')).toHaveValue('default');
    await expect(popup.locator('#preferred-language')).toHaveValue('');
    expect(await popup.locator('.info-popup-body').evaluate((el) => el.scrollTop)).toBe(0);

    await popup.locator('[data-settings-tab="integrations"]').click();
    await expect(popup.locator('.service-name:visible')).toHaveText(['Garmin', 'Google Calendar', 'Todoist', 'ROUVY']);
    await expect(popup.locator('#location-sharing-enabled')).not.toBeChecked();

    await popup.locator('[data-settings-tab="notifications"]').click();
    await expect(popup.locator('#briefing-enabled')).not.toBeChecked();
    await expect(popup.locator('#briefing-time')).toHaveValue('08:00');

    await popup.locator('[data-settings-tab="instructions"]').click();
    await expect(popup.locator('#custom-instructions')).toBeVisible();
    await expect(popup.locator('#briefing-time')).toBeHidden();
  });

  test('keeps its size from section to section', async ({ page }) => {
    const popup = await openSettings(page);
    const content = popup.locator('.info-popup-content');
    await pageSettled(page); // it grows as it opens
    const size = await content.boundingBox();
    for (const key of ['integrations', 'notifications', 'instructions']) {
      await popup.locator(`[data-settings-tab="${key}"]`).click();
      expect(await content.boundingBox()).toEqual(size);
    }
  });

  test('closes with its button, the dimmed page and Escape', async ({ page }) => {
    let popup = await openSettings(page);
    await popup.locator('.info-popup-close').click();
    await expect(popup).toHaveCount(0);

    popup = await openSettings(page);
    await popup.click({ position: { x: 10, y: 10 } });
    await expect(popup).toHaveCount(0);

    popup = await openSettings(page);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
  });

  test('saves the instructions with the button, and clears them', async ({ page }) => {
    let textarea = await openInstructions(page);
    const save = page.locator('.instructions-save');
    await expect(save).toBeDisabled();
    await textarea.fill('Respond in Czech.');
    await save.click();
    await expect(page.locator('.toast-success', { hasText: 'Instructions saved' })).toBeVisible();
    await expect(save).toBeDisabled();
    await page.locator('#settings-popup .info-popup-close').click();

    textarea = await openInstructions(page);
    await expect(textarea).toHaveValue('Respond in Czech.');
    await textarea.fill('');
    await save.click();
    // The button is off while it saves too, so ask until the save is in
    await expect
      .poll(async () => (await (await page.request.get('/api/users/me/settings')).json()).custom_instructions)
      .toBe('');
  });

  test('keeps typed instructions when Settings close', async ({ page }) => {
    const textarea = await openInstructions(page);
    await textarea.fill('Be concise.');
    const saved = page.waitForResponse((r) => r.url().includes('/users/me/settings') && r.request().method() !== 'GET');
    await page.keyboard.press('Escape');
    await saved;
    await expect(await openInstructions(page)).toHaveValue('Be concise.');
  });

  test('counts characters near the limit', async ({ page }) => {
    const textarea = await openInstructions(page);
    const count = page.locator('.instructions-count');
    await expect(count).toBeEmpty();
    await textarea.fill('x'.repeat(7400));
    await expect(count).toHaveText('7400 of 8000 characters');
  });
});

test.describe('Theme', () => {
  // Each test starts in a fresh browser context (empty localStorage), so the
  // first load is a plain goto. Every extra navigation - above all a reload
  // while the app is still starting up - is another chance for the upstream
  // Playwright-WebKit navigation stall (docs/testing/e2e-reliability.md).
  const sample = (page: Page, scheme: string): Locator => page.locator(`.theme-sample[data-color-scheme="${scheme}"]`);
  const background = (page: Page): Promise<string> =>
    page.locator('body').evaluate((el) => window.getComputedStyle(el).backgroundColor);

  test('System is picked at first; a theme applies at once and stays after a reload', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await openSettings(page);
    await expect(page.locator('.theme-sample')).toHaveText(['Light', 'Dark', 'System']);
    await expect(sample(page, 'system')).toHaveAttribute('aria-pressed', 'true');

    await sample(page, 'dark').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    const dark = await background(page);
    await sample(page, 'light').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(sample(page, 'light')).toHaveAttribute('aria-pressed', 'true');
    expect(await background(page)).not.toBe(dark);

    await page.reload();
    await appReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await openSettings(page);
    await expect(sample(page, 'light')).toHaveAttribute('aria-pressed', 'true');
  });

  test('goes back from light to dark', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('ai-chatbot-color-scheme', 'light'));
    await page.goto('/');
    await appReady(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await openSettings(page);
    await sample(page, 'dark').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  });
});

/**
 * Settings' instructions Review (instructions self-tuning): the user wrote in a
 * chat today, the (faked) Review suggests a no-bullets rule citing it, Accept
 * puts the rule in the textarea and on the server.
 */
async function reviewAndAccept(page: import('@playwright/test').Page, mobile: boolean): Promise<void> {
  await page.goto('/');
  await appReady(page);
  await page.fill('#message-input', 'stop using bullet points please');
  await page.click('#send-btn');
  await expect(page).toHaveURL(/\/conversations\//);
  await serverReplySaved(page);

  if (mobile) await page.click('#menu-btn');
  await page.locator('#user-menu-btn').click();
  await page.locator('#settings-btn').click();
  // Tabs on a wide screen, a picker on a phone
  if (mobile) await page.selectOption('.settings-picker', 'instructions');
  else await page.locator('[data-settings-tab="instructions"]').click();
  await page.locator('.instructions-suggest-btn').click();

  const item = page.locator('.qa-review-item');
  await expect(item.locator('.qa-review-summary')).toHaveText('No bullet points');
  await expect(item.locator('.qa-review-new')).toHaveText('Never use bullet points.');
  await item.locator('.qa-review-accept').click();
  await expect(item.locator('.qa-review-item-status')).toHaveText('Applied');
  await expect(page.locator('#custom-instructions')).toHaveValue('Never use bullet points.');

  const saved = await (await page.request.get('/api/users/me/settings')).json();
  expect(saved.custom_instructions).toBe('Never use bullet points.');
  await page.locator('.qa-review-back').click();
  await expect(page.locator('.instructions-suggest-btn')).toBeVisible();
}

test.describe('Instructions Review', () => {
  test('Review suggests a rule; Accept puts it in the instructions', async ({ page }) => {
    await reviewAndAccept(page, false);
  });
});

test.describe('Instructions Review - mobile', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('Review and Accept on mobile', async ({ page }) => {
    await reviewAndAccept(page, true);
  });
});

test.describe('Hidden chat titles', () => {
  test('no title on screen, in the menu or in the window; back when shown again', async ({ page }) => {
    const seed = await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Doctor results', messages: [{ role: 'user', content: 'Cholesterol?' }, { role: 'assistant', content: 'Fine.' }] }] },
    });
    const { conversation_ids: [id] } = (await seed.json()) as { conversation_ids: string[] };
    await page.goto(`/#/conversations/${id}`);
    await appReady(page);
    await expect(page).toHaveTitle(/Doctor results/);

    const popup = await openSettings(page);
    await popup.locator('label[for="chat-titles-hidden"]').click();
    await expect(popup.locator('#sidebar-previews-enabled')).toBeDisabled();
    await page.keyboard.press('Escape');

    await expect(page.locator('#current-chat-title')).toHaveText('Chat');
    await expect(page.locator('.conversation-title')).toHaveText(['Chat']);
    await expect(page.locator('.conversation-preview')).toHaveCount(0);
    await expect(page).not.toHaveTitle(/Doctor/);
    await page.reload();
    await appReady(page);
    await expect(page.locator('#current-chat-title')).toHaveText('Chat');
    await expect(page.locator('body')).not.toContainText('Doctor results');

    const again = await openSettings(page);
    await again.locator('label[for="chat-titles-hidden"]').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#current-chat-title')).toHaveText('Doctor results');
    await expect(page).toHaveTitle(/Doctor results/);
  });
});
