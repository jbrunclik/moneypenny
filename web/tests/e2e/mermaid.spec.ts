import { test, expect } from '../global-setup';
import { appReady } from './waits';

const DIAGRAM = 'Here is the flow:\n\n```mermaid\nflowchart LR\n  A[Offer] --> B{Start?}\n  B -->|yes| C[Research]\n  B -->|no| D[Done]\n```\n';

async function reply(page: import('@playwright/test').Page, request: import('@playwright/test').APIRequestContext, response: string): Promise<void> {
  await request.post('/test/set-mock-response', { data: { response } });
  await page.goto('/');
  await appReady(page);
  if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
  await page.click('#new-chat-btn');
  await page.fill('#message-input', 'Draw it');
  await page.click('#send-btn');
}

test.describe('Mermaid diagrams', () => {
  test('a mermaid block renders as a diagram, and survives a reload', async ({ page, request }) => {
    await reply(page, request, DIAGRAM);
    const diagram = page.locator('.message.assistant .mermaid-diagram svg');
    await expect(diagram).toBeVisible({ timeout: 15000 });
    await expect(diagram).toContainText('Research');
    await expect(page.locator('.message.assistant pre')).toBeHidden();

    await page.reload();
    await expect(page.locator('.message.assistant .mermaid-diagram svg')).toBeVisible({ timeout: 15000 });
  });

  test("drawing a diagram never shows mermaid's draft on screen", async ({ page, request }) => {
    // Mermaid lays a diagram out in a draft element of its own (id "d" + the
    // render id): appended to <body>, it flashed at the window's top-left
    // corner, behind the sidebar, whenever a chat with a diagram opened
    await page.addInitScript(() => {
      const drafts: boolean[] = [];
      (window as unknown as { mermaidDrafts: boolean[] }).mermaidDrafts = drafts;
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof HTMLElement) || !node.id.startsWith('dmermaid-')) continue;
            const r = node.getBoundingClientRect();
            const onScreen = r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
            drafts.push(onScreen && getComputedStyle(node).visibility !== 'hidden');
          }
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await reply(page, request, DIAGRAM);
    await expect(page.locator('.message.assistant .mermaid-diagram svg')).toBeVisible({ timeout: 15000 });
    const drafts = await page.evaluate(() => (window as unknown as { mermaidDrafts: boolean[] }).mermaidDrafts);
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.filter(Boolean)).toHaveLength(0);
  });

  test('an invalid diagram stays a code block', async ({ page, request }) => {
    await reply(page, request, '```mermaid\nthis is not a diagram ->->\n```');
    await expect(page.locator('.message.assistant .code-block-wrapper[data-mermaid="failed"]')).toHaveCount(1, { timeout: 15000 });
    await expect(page.locator('.message.assistant pre')).toBeVisible();
    await expect(page.locator('.message.assistant .mermaid-diagram')).toHaveCount(0);
  });

  test('on a phone a wide diagram keeps readable labels and scrolls in its own frame', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await reply(page, request, '```mermaid\nflowchart LR\n  A[Nightly job] --> B{Folder writable?}\n  B --> C[Copy files] --> D[Send a report]\n```');
    const frame = page.locator('.message.assistant .mermaid-diagram');
    await expect(frame.locator('svg')).toBeVisible({ timeout: 15000 });
    const { label, frameRight, scrolls, pageScrolls } = await frame.evaluate((el) => ({
      label: el.querySelector('.nodeLabel, .node text')!.getBoundingClientRect().height,
      frameRight: el.getBoundingClientRect().right,
      scrolls: el.scrollWidth > el.clientWidth,
      pageScrolls: document.documentElement.scrollWidth > window.innerWidth,
    }));
    expect(label).toBeGreaterThanOrEqual(10);
    expect(frameRight).toBeLessThanOrEqual(390);
    expect(scrolls).toBe(true);
    expect(pageScrolls).toBe(false);
  });
});
