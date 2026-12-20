/**
 * The guided device check runner end to end (admin page -> Run device checks).
 * Playwright has no software keyboard, so the keyboard steps report
 * "skipped - no software keyboard" without asking for a tap; the rest runs
 * for real on the fixture conversation and lands in the admin history.
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';

async function seedConversation(page: Page): Promise<string> {
  const response = await page.request.post('/test/seed', {
    data: {
      conversations: [
        { title: 'Kept chat', messages: [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi there' }] },
      ],
    },
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { conversation_ids: string[] };
  const id = body.conversation_ids[0];
  if (!id) throw new Error('seed returned no conversation');
  return id;
}

async function openAdmin(page: Page): Promise<void> {
  const menuButton = page.locator('#menu-btn');
  // Phones keep the user menu in the sidebar
  if (await menuButton.isVisible()) await menuButton.click();
  await page.click('#user-menu-btn');
  await page.click('#admin-btn');
  await expect(page.locator('#admin-tools .device-check-fold')).toBeVisible();
  await page.click('.device-check-fold > summary');
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 1024 }],
  ['phone', { width: 375, height: 812 }],
] as const) {
  test.describe(`Device checks (${name})`, () => {
    test.use({ viewport });

    test('runs the suite on a fixture, stores the run and puts everything back', async ({ page }) => {
      const keptId = await seedConversation(page);
      await page.goto(`/#/conversations/${keptId}`);
      await expect(page.locator('.message.assistant')).toContainText('Hi there');

      await openAdmin(page);
      await expect(page.locator('.device-check-history')).toContainText('No runs yet');
      await page.click('.device-check-run-btn');
      await expect(page.locator('#admin-tools')).toHaveCount(0);

      const card = page.locator('.device-check-card');
      await expect(card.locator('.device-check-close')).toBeVisible({ timeout: 25000 });
      await expect(card.locator('.device-check-live')).toHaveText('3/3 passed, 5 skipped');
      for (const id of ['environment', 'long-conversation', 'send-to-top']) {
        await expect(card.locator(`[data-check-id="${id}"]`)).toHaveAttribute('data-status', 'passed');
      }
      for (const id of ['keyboard-open', 'scroll-button-keyboard', 'keyboard-close']) {
        const row = card.locator(`[data-check-id="${id}"]`);
        await expect(row).toHaveAttribute('data-status', 'skipped');
        await expect(row).toContainText('no software keyboard');
      }
      for (const id of ['older-messages-flick', 'artifact-resize-scroll']) {
        const row = card.locator(`[data-check-id="${id}"]`);
        await expect(row).toHaveAttribute('data-status', 'skipped');
        await expect(row).toContainText('no touch screen');
      }
      // Back on the chat that was open, the fixture gone for good
      await expect(page).toHaveURL(new RegExp(`#/conversations/${keptId}$`));
      await expect(page.locator('.message.assistant').last()).toContainText('Hi there');
      const archived = await page.request.get('/api/conversations/archived');
      expect(((await archived.json()) as { conversations: unknown[] }).conversations).toEqual([]);

      // Close returns to the admin tools, which lists the run
      await card.locator('.device-check-close').click();
      await page.click('.device-check-fold > summary');
      const run = page.locator('#admin-tools .device-check-run');
      await expect(run).toHaveCount(1);
      await expect(run.locator('summary')).toContainText(/\[kb\d+(-session)?\]/);
      await expect(run.locator('summary')).toContainText('3/3 passed, 5 skipped');
      await expect(run.locator('summary')).toContainText('browser tab');
      await run.locator('summary').click();
      await expect(run.locator('.device-check-scenario').first()).toContainText('inner_height');
      await expect(run.locator('.device-check-scenario[data-status="passed"]')).toHaveCount(3);
    });

    test('the new scroll engine is switched off and on again for this device', async ({ page }) => {
      test.skip(process.env.SCROLL_ENGINE === 'old', 'this run forces the old engine at every load');
      await page.goto('/');
      for (const [engine, isOn] of [
        ['old', false],
        [null, true],
      ] as const) {
        await openAdmin(page);
        // The switch restarts the app, which then runs the chosen engine
        await Promise.all([page.waitForEvent('load'), page.locator('#scroll-engine').click()]);
        expect(await page.evaluate(() => localStorage.getItem('scrollEngine'))).toBe(engine);
        await page.goto('/');
        await openAdmin(page);
        await expect(page.locator('#scroll-engine')).toBeChecked({ checked: isOn });
        await page.goto('/');
      }
    });

    test('Stop ends the run without storing it and still removes the fixture', async ({ page }) => {
      await page.goto('/');
      await openAdmin(page);
      await page.click('.device-check-run-btn');
      const card = page.locator('.device-check-card');
      await card.locator('.device-check-stop').click();
      // The open conversation alone settles for longer than this click takes
      await expect(card.locator('.device-check-live')).toHaveText('Stopped - nothing was saved.', { timeout: 25000 });
      const runs = await page.request.get('/api/admin/device-check-runs');
      expect(((await runs.json()) as { runs: unknown[] }).runs).toEqual([]);
      await expect
        .poll(async () => ((await (await page.request.get('/api/conversations/archived')).json()) as { conversations: unknown[] }).conversations)
        .toEqual([]);
    });
  });
}

// The gesture steps, for real: a phone by its user agent, the finger a wheel
for (const engine of ['old', 'session'] as const) {
  test.describe(`Device check gestures (${engine} engine)`, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    });

    test('both measure the corrections made while the list moves', async ({ page }) => {
      test.skip(engine === 'session' && process.env.SCROLL_ENGINE === 'old', 'this run forces the old engine');
      test.slow(); // the whole suite of checks, two gestures included
      if (engine === 'old') await page.addInitScript(() => localStorage.setItem('scrollEngine', 'old'));
      await page.goto('/');
      await openAdmin(page);
      await page.click('.device-check-run-btn');
      const card = page.locator('.device-check-card');
      const row = (id: string): Locator => card.locator(`[data-check-id="${id}"]`);
      await card.locator('.device-check-tap').click({ timeout: 30000 });

      await expect(card).toHaveClass(/is-gesture/, { timeout: 30000 });
      // The older page answers a second late, as over a slow link, and the list
      // coasts on meanwhile - a frame-by-frame scroll in the page, so the timing
      // does not hang on the test's round trips - so its correction lands while
      // it moves (one made at rest reads "not tested")
      let olderRequested = false;
      await page.route(/\/api\/conversations\/[^/]+\/messages\?.*direction=older/, async (route) => {
        olderRequested = true;
        await page.evaluate(() => {
          const list = document.getElementById('messages')!;
          const w = window as unknown as { coasting: boolean };
          w.coasting = true;
          const tick = (): void => {
            if (!w.coasting) return;
            list.scrollTop += 2;
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.continue();
      });
      await page.mouse.move(195, 400);
      const flick = row('older-messages-flick');
      // Up until the load starts; at the top the finger lets go (pushing on
      // would undo the loader's own correction)
      await expect(async () => {
        const atTop = (await page.locator('#messages').evaluate((el) => el.scrollTop)) <= 0;
        if (!olderRequested && !atTop) await page.mouse.wheel(0, -120);
        expect(olderRequested).toBe(true);
      }).toPass({ timeout: 30000 });
      await expect(flick).not.toHaveAttribute('data-status', 'running', { timeout: 20000 });
      await page.evaluate(() => ((window as unknown as { coasting: boolean }).coasting = false));
      await expect(flick, (await flick.textContent()) ?? '').toHaveAttribute('data-status', 'passed');

      await expect(card).toHaveClass(/is-gesture/, { timeout: 30000 });
      // Scroll up and down until it asks to hold still, then let the list rest
      const artifact = row('artifact-resize-scroll');
      let direction = 1;
      await expect(async () => {
        if (!((await card.textContent()) ?? '').includes('Hold still')) {
          await page.mouse.wheel(0, 150 * direction);
          direction = -direction;
        }
        await expect(artifact).not.toHaveAttribute('data-status', 'running', { timeout: 500 });
      }).toPass({ timeout: 40000 });
      await expect(artifact, (await artifact.textContent()) ?? '').toHaveAttribute('data-status', 'passed');
    });
  });
}
