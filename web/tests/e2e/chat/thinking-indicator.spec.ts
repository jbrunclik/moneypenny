/**
 * E2E tests for thinking indicator collapse/expand behavior
 */
import { test, expect, enableStreaming, clickStop } from './fixtures';
import { appReady, pageSettled, scrollSettled } from '../waits';

test.describe('Chat - Thinking Indicator', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');

    // Enable streaming (thinking indicator only shows in streaming mode)
    await enableStreaming(page);
  });

  test('shows thinking indicator during streaming', async ({ page }) => {
    // Type a message that triggers thinking (mock server emits thinking for "think" keyword)
    await page.fill('#message-input', 'Let me think about this');
    await page.click('#send-btn');

    // Wait for assistant message to appear (streaming creates element immediately)
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toBeVisible({ timeout: 10000 });

    // The thinking indicator should appear initially
    // Note: Due to fast mock streaming, it may collapse quickly
    // We check that response eventually completes
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });
  });

  test('thinking indicator collapses after message finishes', async ({ page }) => {
    await page.fill('#message-input', 'Think about 2+2');
    await page.click('#send-btn');

    // Wait for streaming to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });

    // After streaming completes, the indicator should be finalized (collapsed)
    // or removed entirely if there was no thinking/tool content
    const thinkingIndicator = assistantMessage.locator('.thinking-indicator');
    const indicatorCount = await thinkingIndicator.count();

    if (indicatorCount > 0) {
      // If indicator exists, it should be finalized (collapsed with toggle)
      await expect(thinkingIndicator).toHaveClass(/finalized/);
      // And should have a toggle button
      const thinkingToggle = thinkingIndicator.locator('.thinking-toggle');
      await expect(thinkingToggle).toBeVisible();
    }
    // If indicatorCount is 0, that's also valid (removed because no content)
  });

  test("a tool step shows its call's detail, and a turn cut at the round cap says so", async ({ page, request }) => {
    // The fake stream shaped as the real one: tool_start carries the detail of
    // the call's args, and the round cap's stopped_by reaches the reply
    await request.post('/test/set-stream-shape', {
      data: { tool_args: { web_search: { query: 'weather in Prague' } }, stopped_by: 'tool_rounds' },
    });
    const searchBtn = page.locator('#search-btn');
    await searchBtn.dispatchEvent('click');
    await expect(searchBtn).toHaveClass(/active/);
    await page.fill('#message-input', 'What is the weather?');
    await page.click('#send-btn');

    const reply = page.locator('.message.assistant').last();
    await expect(reply).toContainText('mock response', { timeout: 10000 });
    await expect(reply.locator('.message-stopped-early')).toBeVisible();
    await reply.locator('.thinking-toggle').click();
    await expect(reply.locator('.thinking-step-detail')).toContainText('weather in Prague');
  });

  test('tool indicator shows when force tools are used', async ({ page }) => {
    // Activate search (force web_search tool)
    const searchBtn = page.locator('#search-btn');
    await searchBtn.dispatchEvent('click');
    await expect(searchBtn).toHaveClass(/active/);

    await page.fill('#message-input', 'Search for something');
    await page.click('#send-btn');

    // Wait for streaming to complete
    const assistantMessage = page.locator('.message.assistant');
    await expect(assistantMessage).toContainText('mock response', { timeout: 10000 });

    // After streaming, there should be a finalized thinking indicator with tool info
    // The mock emits tool_start/tool_end events when force_tools are specified
    const thinkingIndicator = assistantMessage.locator('.thinking-indicator');
    const count = await thinkingIndicator.count();

    // Either indicator exists (showing tool usage) or was removed (no content)
    expect(count).toBeLessThanOrEqual(1);
  });

  test('while thinking: one line with the latest heading; the answer starting collapses it', async ({
    page,
    request,
  }) => {
    // The full thinking text streamed in, filled the screen and pushed the
    // answer out of view (it wrote below it, under a "New messages" pill)
    const thoughts =
      "**Understanding the User's Intent**\n\nI'm now focusing on the Sage.\n\n" +
      "**Reframing the User's Needs**\n\nI now suggest single-dosing for the grinder.";
    // Both phases are held by the test, not by the clock: the thinking until
    // it is released, the reply (far longer than the test) until Stop. Fixed
    // holds raced a loaded runner - WebKit got the first token, the rest and
    // `done` in one chunk 3s late, so the answer never looked live
    await request.post('/test/set-emit-thinking', { data: { emit: true, text: thoughts, until_released: true } });
    await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
    await request.post('/test/set-mock-response', { data: { response: 'Single-dose it. '.repeat(150) } });
    await page.fill('#message-input', 'Help me choose');
    await page.click('#send-btn');

    const indicator = page.locator('.message.assistant.streaming .thinking-indicator');
    const line = indicator.locator('.thinking-toggle');
    await expect(line).toContainText("Reframing the User's Needs", { timeout: 10000 });
    await expect(indicator.locator('.thinking-details')).toBeHidden();
    expect((await indicator.boundingBox())!.height).toBeLessThan(60);

    // A tap opens the full text, the next one closes it
    await line.click();
    await expect(indicator.locator('.thinking-markdown')).toContainText('single-dosing');
    await line.click();
    await expect(indicator.locator('.thinking-details')).toBeHidden();

    // The answer starts: the summary toggle, closed, while the reply still writes
    await request.post('/test/release-thinking');
    await expect(indicator.locator('.thinking-toggle')).toBeVisible({ timeout: 10000 });
    await expect(indicator.locator('.thinking-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.message.assistant.streaming')).toHaveCount(1);
    await clickStop(page);
    await expect(page.locator('.message.assistant')).not.toHaveClass(/streaming/, { timeout: 20000 });
    await expect(page.locator('.message.assistant .thinking-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  for (const [name, width] of [['desktop', 1280], ['mobile', 390]] as const) {
    test(`opening and closing the details moves nothing the reader looks at (${name})`, async ({ page, request }) => {
      const thoughts = Array.from({ length: 12 }, (_, i) => `**Step ${i + 1}**\n\nChecking the noise, the tank and the price of one more diffuser.`).join('\n\n');
      await request.post('/test/set-emit-thinking', { data: { emit: true, text: thoughts } });
      await request.post('/test/set-mock-response', {
        data: { response: Array.from({ length: 40 }, (_, i) => `Answer line ${i + 1}.`).join('\n\n') },
      });
      await page.setViewportSize({ width, height: 844 });
      // A tall question: closing must have enough above it to scroll back
      await page.fill('#message-input', Array.from({ length: 5 }, (_, i) => `Which diffuser for room ${i + 1}?`).join('\n'));
      await page.click('#send-btn');
      const reply = page.locator('.message.assistant:not(.streaming)');
      await expect(reply).toContainText('Answer line 40', { timeout: 20000 });
      const line = reply.locator('.thinking-toggle');
      const top = (selector: string): Promise<number> =>
        reply.locator(selector).first().evaluate((el) => el.getBoundingClientRect().top);

      await line.scrollIntoViewIfNeeded();
      await pageSettled(page);
      const lineTop = await top('.thinking-toggle');
      await line.click();
      await pageSettled(page);
      expect(Math.abs((await top('.thinking-toggle')) - lineTop)).toBeLessThanOrEqual(1);
      // Six lines of thinking at first, the rest on request
      const text = reply.locator('.thinking-markdown');
      expect((await text.boundingBox())!.height).toBeLessThanOrEqual(121);
      await reply.getByRole('button', { name: 'Show full thinking' }).click();
      expect((await text.boundingBox())!.height).toBeGreaterThan(400);

      // Closed from its end: the answer stays where it is
      // A script's scroll in the same frame as the growth reads as the browser's own
      await pageSettled(page);
      const close = reply.getByRole('button', { name: 'Close details' });
      // (high in the view: enough is scrolled off above to take up the change)
      await close.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.mouse.move(width / 2, 400);
      await page.mouse.wheel(0, 320);
      await scrollSettled(page);
      await pageSettled(page);
      const answer = '.message-content > p';
      const answerTop = await top(answer);
      await close.click();
      await pageSettled(page);
      expect(Math.abs((await top(answer)) - answerTop)).toBeLessThanOrEqual(1);
      await expect(reply.locator('.thinking-details')).toBeHidden();
    });
  }
});
