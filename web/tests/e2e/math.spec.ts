import { test, expect } from '../global-setup';
import { appReady } from './waits';

const WIDE_EQUATION =
  'Start at 3:\n\n$$\\pi = 3 + \\frac{4}{2 \\cdot 3 \\cdot 4} - \\frac{4}{4 \\cdot 5 \\cdot 6} + \\frac{4}{6 \\cdot 7 \\cdot 8} - \\frac{4}{8 \\cdot 9 \\cdot 10} + \\frac{4}{10 \\cdot 11 \\cdot 12} - \\dots$$\n\nDone.';

test.describe('Math', () => {
  test('wide display math scrolls sideways on mobile instead of being cut off', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await request.post('/test/set-mock-response', { data: { response: WIDE_EQUATION } });
    await page.goto('/');
    await appReady(page);
    if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Leibniz-like series for pi');
    await page.click('#send-btn');

    const display = page.locator('.message.assistant:not(.streaming) .katex-display');
    await expect(display).toBeVisible({ timeout: 15000 });

    const box = (await display.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    const scrolled = await display.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      return { overflows: el.scrollWidth > el.clientWidth, scrollLeft: el.scrollLeft };
    });
    expect(scrolled.overflows).toBe(true);
    expect(scrolled.scrollLeft).toBeGreaterThan(0);
  });

  test('equations on consecutive lines have one gap between them', async ({ page, request }) => {
    const response = 'So:\n\n$$5x = 7200$$\n$$x = 1440$$\n\n$$y = 1$$';
    await request.post('/test/set-mock-response', { data: { response } });
    await page.goto('/');
    await appReady(page);
    await page.fill('#message-input', 'Solve it');
    await page.click('#send-btn');
    const equations = page.locator('.message.assistant:not(.streaming) .katex-display');
    await expect(equations).toHaveCount(3, { timeout: 15000 });
    const gap = await equations.evaluateAll(([a, b]) => b!.getBoundingClientRect().top - a!.getBoundingClientRect().bottom);
    expect(gap).toBeLessThan(24); // one 1em margin; an empty line added about 27px
  });

  for (const viewport of [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ]) {
    test(`KaTeX loads on the first formula, styled (${viewport.name})`, async ({ page, request }) => {
      // Not in the startup bundle since Nov 30 2026: the first formula loads
      // the KaTeX chunk and its CSS (linked by Vite's preload helper)
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await request.post('/test/set-mock-response', { data: { response: 'Area is $x^2$ here.' } });
      await page.goto('/');
      await appReady(page);
      const katexAtStart = await page.evaluate(() =>
        performance.getEntriesByType('resource').some((r) => r.name.includes('vendor-katex'))
      );
      expect(katexAtStart).toBe(false);
      if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
      await page.click('#new-chat-btn');
      await page.fill('#message-input', 'Area?');
      await page.click('#send-btn');

      const formula = page.locator('.message.assistant:not(.streaming) .katex');
      await expect(formula).toBeVisible({ timeout: 15000 });
      await expect(page.locator('.message.assistant .math-pending')).toHaveCount(0);
      // KaTeX's stylesheet is applied: its fonts, and the MathML-free html output
      const fontFamily = await formula.evaluate((el) => getComputedStyle(el).fontFamily);
      expect(fontFamily).toContain('KaTeX');
    });
  }
});
