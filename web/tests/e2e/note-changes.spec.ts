/**
 * E2E: the line under a reply that changed a topic note, opening the note over
 * the chat and bringing back its previous text. Desktop and mobile.
 */
import { test, expect } from '../global-setup';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 375, height: 812 }],
] as const) {
  test(`a changed note opens from its reply and can be undone (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const saved = await page.request.post('/test/seed-note', { data: { title: 'Bike cranks', body: 'Try 165 mm.' } });
    const { id } = (await saved.json()) as { id: string };
    const change = { title: 'Bike cranks', body: 'Keeping 165 mm.', expected_body: 'Try 165 mm.' };
    expect((await page.request.patch(`/api/notes/${id}`, { data: change })).ok()).toBeTruthy();
    const seeded = await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Cranks',
            messages: [
              { role: 'user', content: 'The knee is fine, I am keeping 165.' },
              { role: 'assistant', content: 'Raise the saddle a little.', topic_notes: [{ id, title: 'Bike cranks', action: 'updated' }] },
            ],
          },
        ],
      },
    });
    const { conversation_ids } = (await seeded.json()) as { conversation_ids: string[] };
    await page.goto(`/#/conversations/${conversation_ids[0]}`);

    const line = page.locator('.message.assistant .message-note-change');
    await expect(line).toHaveText('Note updated: Bike cranks');
    await line.click();
    const dialog = page.locator('#note-details');
    await expect(dialog).toContainText('Keeping 165 mm.');
    await dialog.getByRole('button', { name: 'Previous version' }).click();
    await expect(dialog).toContainText('Try 165 mm.');
    await dialog.getByRole('button', { name: 'Restore this version' }).click();
    await expect(dialog.locator('.dialog-title')).toHaveText('Bike cranks');
    await expect(dialog).toContainText('Try 165 mm.');
    await dialog.locator('.dialog-close').click();
    // Still in the chat
    await expect(line).toBeVisible();
  });
}
