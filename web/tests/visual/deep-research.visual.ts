/**
 * Visual regression tests for deep research: the offer editor, the progress
 * panel mid-run and the report's chip.
 */
import { test, expect } from '../global-setup';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { appReady, pageSettled, scrollSettled } from '../e2e/waits';

const OFFER = {
  question: 'Transfer a car registration',
  context: 'family of four, Prague',
  sub_questions: ['What do agencies charge?', 'How long does it take?', 'Which documents are needed?'],
};

/**
 * Screenshot a pill clipped to whole pixels. Body lines are 25.6 px tall, so
 * elements below them sit at fractional offsets and an element screenshot
 * rounds to 26 or 27 px depending on the renderer.
 */
async function snapPill(page: Page, locator: Locator, name: string): Promise<void> {
  const box = (await locator.boundingBox())!;
  await expect(page).toHaveScreenshot(name, {
    clip: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) },
  });
}

/** Send a message whose reply carries the canned offer. */
async function sendOffer(page: Page, request: APIRequestContext, stepMs = 50, offer = OFFER): Promise<void> {
  // After the page fixture's reset, which clears the test's mock config
  await request.post('/test/set-deep-research', { data: { offer, step_ms: stepMs } });
  await page.goto('/');
  await appReady(page);
  await page.evaluate(() => {
    const banner = document.querySelector('.version-banner');
    if (banner) (banner as HTMLElement).style.display = 'none';
  });
  // On mobile, New chat lives in the sidebar
  if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
  await page.click('#new-chat-btn');
  await page.fill('#message-input', 'Help me transfer a car registration');
  await page.click('#send-btn');
  await expect(page.locator('.research-offer__start')).toBeVisible({ timeout: 15000 });
  // The composer slides down from mid-screen as the first message replaces
  // the greeting (240ms). The canned reply can beat it under load: a press on
  // Start then released on the passing composer, no click (Dec 18 2026)
  await pageSettled(page);
}

test.describe('Visual: Deep research', () => {
  test('offer card', async ({ page, request }) => {
    await sendOffer(page, request);
    await expect(page.locator('.research-offer')).toHaveScreenshot('deep-research-offer.png');
  });

  test('offer counting down after an explicit request', async ({ page, request }) => {
    await request.post('/test/set-deep-research', { data: { offer: { ...OFFER, run_now: true }, step_ms: 50 } });
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Research the car registration transfer in depth');
    await page.click('#send-btn');
    const offer = page.locator('.research-offer');
    await expect(offer.locator('.research-offer__countdown')).toBeVisible({ timeout: 15000 });
    await expect(offer.locator('.research-offer__actions')).toHaveScreenshot('deep-research-offer-countdown.png', {
      mask: [offer.locator('.research-offer__countdown')],
    });
  });

  test('offer card on mobile', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await sendOffer(page, request);
    await expect(page.locator('.research-offer')).toHaveScreenshot('deep-research-offer-mobile.png');
  });

  test('long context keeps its edit button inline on mobile', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const context =
      'Rides an endurance road bike April to October (about 5-32 °C, changeable spring and autumn weather); wants durable kit with no needless overlap.';
    await sendOffer(page, request, 50, { ...OFFER, context });
    await expect(page.locator('.research-offer__context')).toHaveScreenshot('deep-research-offer-long-context-mobile.png');
  });

  test('progress panel mid-run', async ({ page, request }) => {
    // Slow steps: the first item stays running while the screenshots are taken
    await sendOffer(page, request, 10_000);
    await page.locator('.research-offer__start').click();
    const panel = page.locator('.research-progress');
    await expect(panel.locator('.research-progress__item--started')).toHaveCount(1, { timeout: 15000 });
    // Capture with the first finding in: it renders BELOW the items and the
    // bottom-pinned list shifts the whole panel up ~54px, so captures taken on
    // either side of its arrival differed in sub-pixel offset (~40% WebKit
    // failures). WebKit can hold the "started" chunk until the finding arrives
    // anyway, so this is the one state both engines reach. The item finishes
    // a step later, leaving a full step for the screenshots.
    await expect(panel.locator('.research-progress__finding')).toHaveCount(1, { timeout: 20000 });
    // Items, head and footer only: the findings feed below is not part of it
    // The spinner's antialiasing varies frame to frame in WebKit
    await expect(panel.locator('.research-progress__items')).toHaveScreenshot('deep-research-progress-items.png', {
      mask: [panel.locator('.research-progress__spinner')],
    });
    await expect(panel.locator('.research-progress__head')).toHaveScreenshot('deep-research-progress-head.png', {
      mask: [panel.locator('.research-progress__elapsed')],
    });
    await expect(panel.locator('.research-progress__footer')).toHaveScreenshot('deep-research-progress-footer.png');
  });

  test('action row of a started run', async ({ page, request }) => {
    await sendOffer(page, request);
    await page.locator('.research-offer__start').click();
    const row = page.locator('.message--action');
    await expect(row.locator('.action-row__source')).toBeVisible({ timeout: 15000 });
    // A page-level clip: wait until the run is done and nothing scrolls
    await expect(page.locator('.research-chip')).toBeVisible({ timeout: 30000 });
    await row.scrollIntoViewIfNeeded();
    await scrollSettled(page); // the finished report glides into place
    await snapPill(page, row.locator('.action-row'), 'deep-research-action-row.png');
  });

  test('action row on mobile', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await sendOffer(page, request);
    await page.locator('.research-offer__start').click();
    const row = page.locator('.message--action');
    await expect(row.locator('.action-row__source')).toBeVisible({ timeout: 15000 });
    // A page-level clip: wait until the run is done and nothing scrolls
    await expect(page.locator('.research-chip')).toBeVisible({ timeout: 30000 });
    await row.scrollIntoViewIfNeeded();
    await scrollSettled(page); // the finished report glides into place
    await snapPill(page, row, 'deep-research-action-row-mobile.png');
  });

  test('report chip, expanded', async ({ page, request }) => {
    await sendOffer(page, request);
    await page.locator('.research-offer__start').click();
    const chip = page.locator('.research-chip');
    await expect(chip).toBeVisible({ timeout: 15000 });
    await chip.locator('summary').click();
    // The duration varies run to run
    await chip.locator('.research-chip__text').evaluate((el) => {
      el.textContent = (el.textContent ?? '').replace(/\d+ min/, '1 min');
    });
    await expect(chip).toHaveScreenshot('deep-research-chip.png');
  });
});
