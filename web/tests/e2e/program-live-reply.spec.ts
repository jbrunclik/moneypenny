/**
 * E2E: a program or planner chat opened while its reply is still being
 * written shows that reply streaming in. These pages have open paths of
 * their own, which skipped the live-turn follow ordinary chats get
 * (showTurnInFlight).
 */
import { test, expect } from '../global-setup';

const PROGRAMS = [{ id: 'pushups', name: 'Push-ups', emoji: '💪', created_at: '2026-01-01T00:00:00', quick_actions: [] }];

const SCREENS = [
  { name: 'a program chat', hash: '/#/sports/pushups', api: '/api/sports/pushups/conversation' },
  { name: 'the planner', hash: '/#/planner', api: '/api/planner/conversation' },
];

for (const screen of SCREENS) {
  test(`opening ${screen.name} whose reply is running elsewhere streams it in`, async ({ page, context, request }) => {
    await request.post('/test/set-sports-programs', { data: { programs: PROGRAMS } });
    await request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: false } });
    const phone = await context.newPage();
    await phone.goto(screen.hash);
    // The screen's own opening reply (session start, proactive analysis) first
    await expect(phone.locator('.message.assistant:not(.streaming)')).toHaveCount(1, { timeout: 15000 });

    await request.post('/test/set-stream-delay', { data: { delay_ms: 150 } });
    await phone.fill('#message-input', 'Sent from the phone');
    await phone.click('#send-btn');
    await expect(phone.locator('.message.assistant.streaming')).toBeVisible();
    // The reply's placeholder is saved a moment after the question
    await expect
      .poll(async () => ((await (await request.get(screen.api)).json()) as { streaming_message_id: string | null }).streaming_message_id)
      .toBeTruthy();

    await page.goto(screen.hash);
    await expect(page.locator('.message.user').last()).toContainText('Sent from the phone');
    await expect(page.locator('.message.assistant.streaming')).toBeVisible({ timeout: 10000 });
    const live = page.locator('.message.assistant').last();
    await expect(live).toContainText('mock response', { timeout: 20000 });
    await expect(live).not.toHaveClass(/streaming/, { timeout: 20000 });
    await request.post('/test/set-stream-delay', { data: { delay_ms: 10 } });
    await phone.close();
  });
}
