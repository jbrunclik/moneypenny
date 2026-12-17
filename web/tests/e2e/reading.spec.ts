/**
 * Reading aids in a chat: long messages fold, wide tables and code can be
 * brought into sight, and a message has an address.
 */
import { test, expect } from '../global-setup';
import { appReady, pageSettled, scrollSettled } from './waits';

const PASTED = Array.from({ length: 20 }, (_, i) => `Pasted line ${i + 1}`).join('\n');
const REPLY = [
  '## Lisbon',
  '',
  '| Day | Morning walk | Afternoon museum | Evening dinner |',
  '|---|---|---|---|',
  '| Saturday | Alfama and the castle | Gulbenkian collection | Cervejaria Ramiro |',
  '| Sunday | Belém tower by tram | Tile museum | Time Out Market |',
  '',
  '```python',
  `total = ${Array.from({ length: 40 }, (_, i) => `value_${i}`).join(' + ')}`,
  '```',
].join('\n');

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 832 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`Reading (${name})`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      const filler = Array.from({ length: 10 }, (_, i) => [
        { role: 'user', content: `Question ${i}` },
        { role: 'assistant', content: `Answer ${i}\n\n${'More of the answer. '.repeat(20)}` },
      ]).flat();
      await page.request.post('/test/seed', {
        data: {
          conversations: [
            { title: 'Trip', messages: [{ role: 'user', content: PASTED }, { role: 'assistant', content: REPLY }, ...filler] },
          ],
        },
      });
      await page.goto('/');
      await appReady(page);
      if (name === 'phone') await page.click('#menu-btn');
      await pageSettled(page); // a tap while the sidebar slides in lands beside the row
      await page.locator('.conversation-item-wrapper', { hasText: 'Trip' }).click();
      await page.locator('.message.user', { hasText: 'Pasted line 1' }).scrollIntoViewIfNeeded();
      await scrollSettled(page);
    });

    test('a pasted text shows six lines and opens in place', async ({ page }) => {
      const message = page.locator('.message.user', { hasText: 'Pasted line 1' });
      const text = message.locator('.message-content p');
      await expect(text).toHaveJSProperty('clientHeight', 150); // six lines of 25px
      const top = (await message.boundingBox())!.y;
      await message.getByRole('button', { name: 'Show full text' }).click();
      await expect(text).toHaveJSProperty('clientHeight', 500);
      await scrollSettled(page);
      expect(Math.abs((await message.boundingBox())!.y - top)).toBeLessThan(2);
      await message.getByRole('button', { name: 'Show less' }).click();
      await expect(text).toHaveJSProperty('clientHeight', 150);
    });

    test('code lines wrap on demand and Copy keeps the source', async ({ page }) => {
      const block = page.locator('.code-block-wrapper');
      const wrap = block.getByRole('button', { name: 'Wrap lines' });
      await wrap.click();
      await expect(wrap).toHaveAttribute('aria-pressed', 'true');
      const pre = block.locator('pre');
      expect(await pre.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
      expect((await pre.locator('code').textContent())!.trim().split('\n')).toHaveLength(1);
    });

    test("a message's address opens the chat at it", async ({ page }) => {
      const id = await page.locator('.message.assistant', { hasText: 'Answer 3' }).getAttribute('data-message-id');
      const chat = new URL(page.url()).hash;
      await page.goto('about:blank');
      await page.goto(`/${chat}?message=${id}`);
      const target = page.locator(`.message[data-message-id="${id}"]`);
      await expect(target).toBeInViewport();
      await expect(target).toHaveClass(/search-highlight/);
      expect(new URL(page.url()).hash).toBe(chat);
    });

    test("a message's address wins over the opening's own scroll on a slow device", async ({ page }) => {
      const id = await page.locator('.message.assistant', { hasText: 'Answer 3' }).getAttribute('data-message-id');
      const chat = new URL(page.url()).hash;
      await page.goto('about:blank');
      // Dec 17 2026: frames slower than the fixed wait, so the opening's scroll
      // to the end came last (CI's WebKit, every time)
      await page.addInitScript(() => {
        const frame = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (callback) => frame(() => setTimeout(() => callback(performance.now()), 120)) as number;
      });
      await page.goto(`/${chat}?message=${id}`);
      const target = page.locator(`.message[data-message-id="${id}"]`);
      await expect(target).toBeInViewport();
      await expect(target).toHaveClass(/search-highlight/);
      expect(new URL(page.url()).hash).toBe(chat);
    });
  });
}

test.describe('A wide table on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('brings its hidden columns one by one, and back', async ({ page }) => {
    await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Trip', messages: [{ role: 'user', content: 'Plan' }, { role: 'assistant', content: REPLY }] }] },
    });
    await page.goto('/');
    await appReady(page);
    await page.click('#menu-btn');
    await pageSettled(page);
    await page.locator('.conversation-item-wrapper', { hasText: 'Trip' }).click();
    const button = page.locator('.table-column-btn');
    const evening = page.getByRole('columnheader', { name: 'Evening dinner' });
    await expect(evening).not.toBeInViewport({ ratio: 0.9 });
    for (let i = 0; i < 3 && (await button.getAttribute('aria-label')) !== 'Show Morning walk column'; i++) {
      const label = await button.getAttribute('aria-label');
      await button.click();
      await expect(button).not.toHaveAttribute('aria-label', label!);
    }
    await expect(evening).toBeInViewport({ ratio: 0.9 });
    await expect(button).toHaveAttribute('aria-label', 'Show Morning walk column');
  });
});
