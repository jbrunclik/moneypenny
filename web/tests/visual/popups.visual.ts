/**
 * Visual regression tests for the dialogs opened from a chat and the user
 * menu, and the lightbox. Every dialog is the app's own, filled from fixed
 * answers.
 */
import { messageAction } from '../e2e/message-menu';
import { test, expect } from '../global-setup';
import type { Locator, Page } from '@playwright/test';
import { appReady, pageSettled } from '../e2e/waits';

const PHONE = { width: 375, height: 812 };

async function dismissOverlays(page: Page): Promise<void> {
  await page.evaluate(() => document.querySelector('.version-banner')?.remove());
}

async function answer(page: Page, url: string, json: unknown): Promise<void> {
  await page.route(url, (route) => (route.request().method() === 'GET' ? route.fulfill({ json }) : route.continue()));
}

/** The dialog's panel, once nothing moves. */
async function panel(page: Page, id: string): Promise<Locator> {
  const content = page.locator(`#${id} .info-popup-content`);
  await expect(content).toBeVisible();
  await expect(content.locator('.loading-line')).toHaveCount(0);
  await pageSettled(page);
  return content;
}

async function openUserMenu(page: Page): Promise<void> {
  await page.goto('/');
  await appReady(page);
  await dismissOverlays(page);
  const menu = page.locator('#menu-btn');
  if (await menu.isVisible()) await menu.click();
  await page.click('#user-menu-btn');
}

const SOURCES = [
  { title: 'Understanding TypeScript Generics', url: 'https://example.com/article1' },
  { title: 'TypeScript Handbook - Official Documentation', url: 'https://docs.typescript.org/handbook' },
  { title: '10 TypeScript Tips for Better Code Quality', url: 'https://blog.devtools.io/ts-tips' },
];

/** A chat whose reply carries sources and generated images. */
async function openReply(page: Page, images: string[]): Promise<void> {
  const response = await page.request.post('/test/seed', {
    data: {
      conversations: [
        {
          title: 'TypeScript tips',
          messages: [
            { role: 'user', content: 'What should I read?' },
            { role: 'assistant', content: 'Start with the handbook.' },
          ],
        },
      ],
    },
  });
  const { conversation_ids } = (await response.json()) as { conversation_ids: string[] };
  const id = conversation_ids[0] ?? '';
  await page.route(new RegExp(`/api/conversations/${id}(\\?|$)`), async (route) => {
    const reply = await route.fetch();
    const json = (await reply.json()) as { messages: Record<string, unknown>[] };
    for (const message of json.messages) {
      if (message.role !== 'assistant') continue;
      message.sources = SOURCES;
      message.generated_images = images.map((prompt) => ({ prompt }));
    }
    await route.fulfill({ json });
  });
  await answer(page, '**/api/messages/*/cost', {
    message_id: 'm',
    cost_usd: 0.001234,
    cost: 0.42,
    currency: 'CZK',
    formatted: '0.42 Kč',
    input_tokens: 1234,
    output_tokens: 567,
    model: 'gemini-3-flash-preview',
    image_generation_cost_usd: 0.1,
    image_generation_cost: 2.5,
    image_generation_cost_formatted: '2.50 Kč',
  });
  await page.goto(`/#/conversations/${id}`);
  await appReady(page);
  await dismissOverlays(page);
  await expect(page.locator('.message.assistant')).toBeVisible();
}

/** The button sits under the reply, shown on hover: pressed wherever it is. */
const press = (page: Page, selector: string): Promise<void> =>
  page.locator(`.message.assistant ${selector}`).evaluate((button) => (button as HTMLElement).click());

const MOUNTAIN = 'A serene mountain landscape at sunset with vibrant orange and purple clouds';

test.describe('Visual: Dialogs of a reply', () => {
  test('message cost popup', async ({ page }) => {
    await openReply(page, []);
    await messageAction(page.locator('.message.assistant'), 'Message cost');
    await expect(await panel(page, 'message-cost-popup')).toHaveScreenshot('popup-message-cost.png');
  });

  test('sources popup with multiple sources', async ({ page }) => {
    await openReply(page, []);
    await press(page, '.message-sources-btn');
    await expect(await panel(page, 'sources-popup')).toHaveScreenshot('popup-sources.png');
  });

  test('image generation popup', async ({ page }) => {
    await openReply(page, [MOUNTAIN]);
    await messageAction(page.locator('.message.assistant'), 'Image details');
    await expect(page.locator('#imagegen-popup .detail-rows')).toBeVisible();
    await expect(await panel(page, 'imagegen-popup')).toHaveScreenshot('popup-imagegen.png');
  });

  test('image generation popup with multiple images', async ({ page }) => {
    // Both wrap: with one line the second row sat on exactly half a pixel, drawn up or down by machine
    const valley = 'The same mountains from the valley, with a small wooden church and a stream in the mist';
    await openReply(page, [MOUNTAIN, valley]);
    await messageAction(page.locator('.message.assistant'), 'Image details');
    await expect(page.locator('#imagegen-popup .detail-rows')).toBeVisible();
    await expect(await panel(page, 'imagegen-popup')).toHaveScreenshot('popup-imagegen-multiple.png');
  });
});

const month = (year: number, m: number, total: number, count: number) => ({
  year,
  month: m,
  total,
  total_usd: total / 23,
  currency: 'CZK',
  formatted: `${total.toFixed(2)} Kč`,
  message_count: count,
});

test.describe('Visual: Cost history', () => {
  async function openHistory(page: Page, history: unknown[], days: unknown[]): Promise<Locator> {
    await page.clock.setFixedTime(new Date('2026-12-16T10:00:00'));
    await answer(page, '**/costs/history*', { user_id: 'u', history, days });
    await openUserMenu(page);
    await page.click('#cost-history-btn');
    return panel(page, 'cost-history-popup');
  }

  const days = [42.1, 118.4, 9.8, 61].map((total, i) => ({
    date: `2026-12-${16 - i}`,
    total,
    formatted: `${total.toFixed(2)} Kč`,
  }));
  const history = [month(2026, 12, 231.3, 64), month(2026, 11, 1288.3, 402), month(2026, 10, 977.2, 318)];

  test('cost history popup', async ({ page }) => {
    await expect(await openHistory(page, history, days)).toHaveScreenshot('popup-cost-history.png');
  });

  test('cost history empty state', async ({ page }) => {
    await expect(await openHistory(page, [month(2026, 12, 0, 0)], [])).toHaveScreenshot('popup-cost-history-empty.png');
  });
});

test.describe('Visual: Lightbox', () => {
  test('lightbox with image', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await dismissOverlays(page);

    // Inject a visible lightbox with a test image
    await page.evaluate(() => {
      const lightbox = document.getElementById('lightbox');
      const img = document.getElementById('lightbox-img') as HTMLImageElement;

      if (lightbox && img) {
        // Use a simple colored rectangle as test image (data URL)
        img.src = 'data:image/svg+xml,' + encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
            <defs>
              <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style="stop-color:#667eea;stop-opacity:1" />
                <stop offset="100%" style="stop-color:#764ba2;stop-opacity:1" />
              </linearGradient>
            </defs>
            <rect width="800" height="600" fill="url(#grad)"/>
            <text x="400" y="300" font-family="Arial, sans-serif" font-size="48" fill="white" text-anchor="middle" dominant-baseline="middle">Test Image</text>
          </svg>
        `);
        lightbox.classList.remove('hidden');
        lightbox.classList.remove('loading');
      }
    });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('lightbox-with-image.png', {
      fullPage: true,
    });
  });

  test('lightbox loading state', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await dismissOverlays(page);

    // Show lightbox in loading state
    await page.evaluate(() => {
      const lightbox = document.getElementById('lightbox');
      const img = document.getElementById('lightbox-img') as HTMLImageElement;

      if (lightbox && img) {
        img.src = '';
        lightbox.classList.remove('hidden');
        lightbox.classList.add('loading');
      }
    });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('lightbox-loading.png', {
      fullPage: true,
    });
  });
});

const status = (connected: boolean, extra: Record<string, unknown> = {}) => ({
  connected,
  connected_at: connected ? '2026-11-01' : null,
  needs_reconnect: false,
  ...extra,
});

/** Settings with one service in each state, at a section. */
async function openSettings(page: Page, section: string): Promise<Locator> {
  await answer(page, '**/auth/garmin/status', status(true, { needs_reconnect: true }));
  await answer(page, '**/auth/rouvy/status', status(false));
  await answer(page, '**/auth/todoist/status', status(true, { todoist_email: 'eva@example.com' }));
  await answer(page, '**/auth/calendar/status', status(true, { calendar_email: 'eva@example.com' }));
  await answer(page, '**/auth/calendar/calendars', {
    calendars: [
      { id: 'primary', summary: 'Eva Novak', primary: true, background_color: '#5753e8', access_role: 'owner' },
      { id: 'family', summary: 'Family', primary: false, background_color: '#2fa36b', access_role: 'writer' },
      { id: 'school', summary: 'School', primary: false, background_color: '#d98b00', access_role: 'reader' },
    ],
  });
  await answer(page, '**/auth/calendar/selected-calendars', { calendar_ids: ['primary', 'family'] });
  await answer(page, '**/api/users/me/settings', {
    custom_instructions: 'Respond in Czech. Be concise and use bullet points.',
    whatsapp_available: true,
    whatsapp_phone: '+420123456789',
    preferred_language: '',
    daily_briefing: { enabled: true, time: '07:30', timezone: 'Europe/Prague' },
  });
  await openUserMenu(page);
  await page.click('#settings-btn');
  const content = await panel(page, 'settings-popup');
  const picker = content.locator('.settings-picker');
  if (await picker.isVisible()) await picker.selectOption(section);
  else await content.locator(`[data-settings-tab="${section}"]`).click();
  await pageSettled(page);
  return content;
}

test.describe('Visual: Settings', () => {
  for (const section of ['appearance', 'integrations', 'notifications', 'instructions']) {
    test(`settings, ${section}`, async ({ page }) => {
      await expect(await openSettings(page, section)).toHaveScreenshot(`popup-settings-${section}.png`);
    });
  }

  test('signing in to a service, and the calendars', async ({ page }) => {
    const content = await openSettings(page, 'integrations');
    await content.locator('.garmin-connect').click();
    await content.locator('.calendar-picker summary').click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pageSettled(page);
    await expect(content).toHaveScreenshot('popup-settings-sign-in.png');
  });
});

test.describe('Visual: Mobile dialogs', () => {
  test.use({ viewport: PHONE });

  test('mobile message cost popup', async ({ page }) => {
    await openReply(page, []);
    await messageAction(page.locator('.message.assistant'), 'Message cost');
    await panel(page, 'message-cost-popup');
    await expect(page).toHaveScreenshot('mobile-popup-message-cost.png');
  });

  test('mobile sources popup', async ({ page }) => {
    await openReply(page, []);
    await press(page, '.message-sources-btn');
    await panel(page, 'sources-popup');
    await expect(page).toHaveScreenshot('mobile-popup-sources.png');
  });

  test('mobile settings', async ({ page }) => {
    await openSettings(page, 'integrations');
    await expect(page).toHaveScreenshot('mobile-popup-settings.png');
  });

  test('mobile lightbox with image', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await dismissOverlays(page);

    // Inject a visible lightbox with a test image
    await page.evaluate(() => {
      const lightbox = document.getElementById('lightbox');
      const img = document.getElementById('lightbox-img') as HTMLImageElement;

      if (lightbox && img) {
        // Use a simple colored rectangle as test image (data URL)
        img.src = 'data:image/svg+xml,' + encodeURIComponent(`
          <svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
            <defs>
              <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style="stop-color:#f093fb;stop-opacity:1" />
                <stop offset="100%" style="stop-color:#f5576c;stop-opacity:1" />
              </linearGradient>
            </defs>
            <rect width="400" height="300" fill="url(#grad)"/>
            <text x="200" y="150" font-family="Arial, sans-serif" font-size="32" fill="white" text-anchor="middle" dominant-baseline="middle">Mobile Image</text>
          </svg>
        `);
        lightbox.classList.remove('hidden');
        lightbox.classList.remove('loading');
      }
    });

    await pageSettled(page);

    await expect(page).toHaveScreenshot('mobile-lightbox.png', {
      fullPage: true,
    });
  });
});

test.describe('Visual: Conversation Facts', () => {
  async function openSeeded(page: Page): Promise<void> {
    const response = await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Bedroom renovation',
            messages: [
              { role: 'user', content: 'All partitions are reinforced concrete' },
              { role: 'assistant', content: 'Noted - I will plan around the concrete walls.' },
            ],
            facts: [
              { key: 'walls', text: 'All partitions are reinforced concrete except one brick wall' },
              { key: 'blinds', text: 'Blackout blinds already installed' },
              { key: 'room', text: 'The bedroom is room 2141.5' },
            ],
          },
        ],
      },
    });
    const body = (await response.json()) as { conversation_ids: string[] };
    await page.goto(`/#/conversations/${body.conversation_ids[0]}`);
    await appReady(page);
    await dismissOverlays(page);
  }

  test('facts chip in the desktop header', async ({ page }) => {
    await openSeeded(page);
    await expect(page.locator('#conversation-facts')).toBeVisible();
    await pageSettled(page);
    await expect(page.locator('#chat-header')).toHaveScreenshot('header-conversation-facts.png');
  });

  test('facts popup', async ({ page }) => {
    await openSeeded(page);
    await page.locator('#conversation-facts').click();
    await expect(page.locator('#facts-popup')).toBeVisible();
    await pageSettled(page);
    await expect(page.locator('#facts-popup')).toHaveScreenshot('popup-conversation-facts.png');
  });

  test('the bar on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await openSeeded(page);
    await expect(page.locator('.chat-header-more')).toBeVisible();
    await pageSettled(page);
    await expect(page.locator('#chat-header')).toHaveScreenshot('header-phone.png');
  });
});
