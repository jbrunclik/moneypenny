/**
 * Condition waits for E2E specs, in place of fixed `waitForTimeout` sleeps
 * (T4): a fixed sleep is too short on a loaded runner and wasted time on an
 * idle one. Keep a fixed wait only where elapsed time is the subject - "nothing
 * moves for N ms", a debounce that must lapse - and say so in a comment.
 */
import type { Page } from '@playwright/test';

/** Wait `count` animation frames: scroll, resize and rAF-deferred handlers have run. */
export async function nextFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const step = (left: number): void => {
          if (left <= 0) resolve();
          else requestAnimationFrame(() => step(left - 1));
        };
        step(n);
      }),
    count
  );
}

/**
 * Wait until an element's scroll position stops moving: a smooth scroll (the
 * send glide, a re-pin) has landed. "Stopped" is the same scrollTop for
 * `stableFrames` frames in a row.
 */
export async function scrollSettled(
  page: Page,
  selector = '#messages',
  { stableFrames = 8, timeoutMs = 5000 }: { stableFrames?: number; timeoutMs?: number } = {}
): Promise<void> {
  const settled = await page.evaluate(
    ({ sel, frames, timeout }) =>
      new Promise<boolean>((resolve) => {
        const el = document.querySelector(sel);
        if (!el) {
          resolve(false);
          return;
        }
        const deadline = performance.now() + timeout;
        let last = el.scrollTop;
        let still = 0;
        const tick = (): void => {
          const now = el.scrollTop;
          still = Math.abs(now - last) < 0.5 ? still + 1 : 0;
          last = now;
          if (still >= frames) resolve(true);
          else if (performance.now() > deadline) resolve(false);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { sel: selector, frames: stableFrames, timeout: timeoutMs }
  );
  if (!settled) throw new Error(`${selector} kept scrolling for ${timeoutMs}ms`);
}

/**
 * The page has settled: every finite CSS animation and transition has
 * finished (an entrance or a gesture has fully landed - and for a screenshot,
 * text painted mid-animation antialiases differently from the settled
 * baseline), the web fonts are loaded, and two frames have painted. Infinite animations (loading
 * dots, a pulse) are left running: they would never finish.
 */
export async function pageSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      // Endless ones, and those a scroll position drives, never finish
      .filter((a) => a.timeline === document.timeline && a.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
    await document.fonts.ready;
    // The new-chat page names the day and the time of day: one wording, or a
    // baseline would only match in the hours it was taken
    const day = document.querySelector('.welcome-date span span, p.welcome-date');
    if (day) day.textContent = 'Wednesday, 16 December';
    const greeting = document.querySelector('.welcome-message h2');
    if (greeting) greeting.textContent = greeting.textContent.replace(/morning|evening/, 'afternoon');
  });
  await nextFrames(page);
}

/**
 * Wait until the server has saved the open conversation's reply: its newest
 * message is a non-empty assistant message. For tests that hide the page
 * mid-stream and need the turn finished server-side before showing it again.
 */
export async function serverReplySaved(page: Page, timeoutMs = 20000): Promise<void> {
  const convId = page.url().split('/conversations/')[1]?.split(/[?#/]/)[0];
  if (!convId) throw new Error(`no conversation in ${page.url()}`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await page.request.get(`/api/conversations/${convId}/messages?limit=1`);
    if (response.ok()) {
      const { messages } = (await response.json()) as { messages: Array<{ role: string; content: string }> };
      const last = messages[messages.length - 1];
      if (last?.role === 'assistant' && last.content.trim()) return;
    }
    if (Date.now() > deadline) throw new Error(`no saved reply in ${convId} after ${timeoutMs}ms`);
    await page.waitForTimeout(100); // poll interval
  }
}

/**
 * Wait until startup has settled (`<html data-app-ready>`, set in
 * src/core/startup/app-ready.ts): signed in with the data loaded and the
 * first sync done, or signed out with the sign-in button shown. Call it after
 * `page.goto` - shell elements like `#new-chat-btn` exist from the first
 * paint, so waiting for one lets a test act while the auth check or the first
 * sync is still in flight.
 */
export async function appReady(page: Page, timeoutMs = 15000): Promise<void> {
  await page.locator('html[data-app-ready]').waitFor({ state: 'attached', timeout: timeoutMs });
}

/** Opens the phone's sidebar and waits until it stands still: a tap while it slides in lands beside the row. */
export async function openSidebar(page: Page): Promise<void> {
  await page.click('#menu-btn');
  await pageSettled(page);
}
