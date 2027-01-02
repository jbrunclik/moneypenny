import { test, expect } from '../global-setup';
import { appReady, nextFrames, scrollSettled } from './waits';

const ANNOTATIONS = {
  summary: { checked: true, source_count: 1 },
  annotations: [
    { type: 'claim', verdict: 'not_found', quote: 'mock response', prefix: 'This is a ', reason: 'Not in the pages I read.' },
    { type: 'claim', verdict: 'supported', quote: 'This is a', source: 1, source_quote: 'This is' },
  ],
};

for (const [streaming, width, height] of [
  [true, 1280, 800],
  [false, 390, 844],
] as const) {
  test(`a check that failed says so, also after a reload (${streaming ? 'stream, desktop' : 'batch, phone'})`, async ({ page, request }) => {
    await page.setViewportSize({ width, height });
    await request.post('/test/set-grounding-result', { data: { summary: { checked: false }, annotations: [] } });
    await page.goto('/');
    await appReady(page);
    const streamBtn = page.locator('#stream-btn');
    if ((await streamBtn.getAttribute('aria-pressed')) !== String(streaming)) await streamBtn.dispatchEvent('click');
    await page.fill('#message-input', 'Check my claims please');
    await page.click('#send-btn');
    const footer = page.locator('.message.assistant .grounding-footer');
    await expect(footer).toHaveText("Couldn't check this against the sources", { timeout: 15000 });
    await page.reload();
    await expect(footer).toHaveText("Couldn't check this against the sources", { timeout: 15000 });
  });
}

for (const streaming of [true, false]) {
  test.describe(`Grounding annotations (${streaming ? 'stream' : 'batch'})`, () => {
    test.beforeEach(async ({ page, request }) => {
      await request.post('/test/set-grounding-result', { data: ANNOTATIONS });
      await page.goto('/');
      await appReady(page);
      const streamBtn = page.locator('#stream-btn');
      if ((await streamBtn.getAttribute('aria-pressed')) !== String(streaming)) await streamBtn.dispatchEvent('click');
      await page.click('#new-chat-btn');
      await page.fill('#message-input', 'Check my claims please');
      await page.click('#send-btn');
      await expect(page.locator('.grounding-footer')).toHaveText(/1 unverified · 1 supported/, { timeout: 15000 });
      // The send glide can still be moving the reply: a click whose press and
      // release land on different spots fires on the list, not the footer
      // (CI trace Nov 30 2026: footer focused, no sheet)
      await scrollSettled(page);
    });

    test('underline opens a card; Look it up sends a follow-up', async ({ page }) => {
      const claim = page.locator('.message.assistant .claim').first();
      await expect(claim).toHaveText('mock response');
      await claim.click();
      await expect(page.locator('#claim-card .claim-card__reason')).toHaveText('Not in the pages I read.');
      await page.locator('#claim-card .claim-card__lookup').click();
      await expect(page.locator('.message--action .action-row__text').last()).toHaveText('Looking up “mock response”');
      // Once answered, the claim links to the look-up's reply
      // The reply is finalized (a streaming bubble counts as .message.assistant too)
      await expect(page.locator('.message.assistant .grounding-footer')).toHaveCount(2, { timeout: 15000 });
      // Send-to-top scrolled the look-up's turn to the top, so the first
      // reply's claim is above the screen. Bring it into view first: the card
      // closes on list scroll, and the scroll a click triggers lands after it
      // opens.
      // (Its glide can outlast a short answer, and would close the card.)
      await scrollSettled(page);
      const firstClaim = page.locator('.message.assistant .claim').first();
      await firstClaim.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await nextFrames(page);
      await firstClaim.click();
      await page.locator('#claim-card .claim-card__reply').click();
      await expect(page.locator('.message.assistant').last()).toHaveClass(/message--flash/);
    });

    test('footer opens the claims list; a row jumps to the claim', async ({ page }) => {
      // The footer first renders as an inert "checking" line; it becomes a
      // button only once the annotations arrive
      await page.locator('.grounding-footer[role="button"]').click();
      await expect(page.locator('.claims-sheet__row')).toHaveCount(2);
      await page.locator('.claims-sheet__row').first().click();
      await expect(page.locator('#claims-sheet')).toHaveCount(0);
      await expect(page.locator('.claim.claim--flash')).toHaveCount(1);
    });

    test('annotations survive a reload', async ({ page }) => {
      await page.reload();
      await expect(page.locator('.message.assistant .claim')).toHaveText('mock response', { timeout: 15000 });
      await expect(page.locator('sup.claim-cite')).toHaveText('1');
    });
  });
}

test('claims list is a bottom sheet on mobile', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await request.post('/test/set-grounding-result', { data: ANNOTATIONS });
  await page.goto('/');
  await appReady(page);
  // On mobile, New chat lives in the sidebar
  await page.click('#menu-btn');
  await page.click('#new-chat-btn');
  await page.fill('#message-input', 'Mobile claims please');
  await page.click('#send-btn');
  // Not the inert "checking" footer: clicking that opened nothing (~3% flake)
  await page.locator('.grounding-footer[role="button"]').click({ timeout: 15000 });
  await expect(page.locator('.claims-sheet--sheet .claims-sheet__panel')).toBeVisible();
  const box = await page.locator('.claims-sheet__panel').boundingBox();
  expect(box && box.y + box.height).toBeGreaterThan(800);
});
