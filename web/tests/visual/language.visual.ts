/**
 * Visual regression tests for Language Learning: the sidebar entry and the quiz
 * blocks. (The programs page is shared with Sports: sports.visual.ts.)
 */
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { pageSettled } from '../e2e/waits';

test.describe('Visual: Language Sidebar Nav Row', () => {
  test('sidebar nav row includes language entry', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.sidebar-nav .sports-entry');
    await pageSettled(page);

    await expect(page.locator('.sidebar-nav')).toHaveScreenshot(
      'sidebar-nav-row-with-language.png',
    );
  });
});

const HOLA = {
  type: 'multiple-choice',
  question: "What does 'Hola' mean?",
  options: ['Goodbye', 'Hello', 'Thank you', 'Please'],
  correct: 1,
};

/** Open a chat whose answer holds the quiz. */
async function openQuiz(page: Page, quiz: object): Promise<Locator> {
  const content = `\`\`\`quiz\n${JSON.stringify(quiz)}\n\`\`\``;
  const response = await page.request.post('/test/seed', {
    data: { conversations: [{ title: 'Quiz', messages: [{ role: 'user', content: 'Quiz me' }, { role: 'assistant', content }] }] },
  });
  const { conversation_ids: ids } = (await response.json()) as { conversation_ids: string[] };
  await page.goto(`/#/conversations/${ids[0]}`);
  const block = page.locator('.quiz-block').first();
  await block.waitFor();
  await pageSettled(page);
  return block;
}

test.describe('Visual: Quiz Blocks', () => {
  test('multiple choice quiz', async ({ page }) => {
    await expect(await openQuiz(page, HOLA)).toHaveScreenshot('quiz-multiple-choice.png');
  });

  test('multiple choice quiz with selection', async ({ page }) => {
    const quiz = await openQuiz(page, HOLA);
    await quiz.locator('.quiz-option').nth(1).click();
    await page.mouse.move(0, 0);
    await pageSettled(page);
    await expect(quiz).toHaveScreenshot('quiz-mc-selected.png');
  });

  test('fill-blank quiz', async ({ page }) => {
    const quiz = { type: 'fill-blank', question: 'Complete: Je ___ français.', answer: 'parle', hint: "First person singular of 'parler'" };
    await expect(await openQuiz(page, quiz)).toHaveScreenshot('quiz-fill-blank.png');
  });

  test('translate quiz', async ({ page }) => {
    const quiz = { type: 'translate', question: "Translate to English: 'Wo ist der Bahnhof?'", answer: 'Where is the station?' };
    await expect(await openQuiz(page, quiz)).toHaveScreenshot('quiz-translate.png');
  });

  test('batch quiz', async ({ page }) => {
    const quiz = {
      type: 'batch',
      title: 'Vocabulary Review',
      questions: [
        { type: 'multiple-choice', question: "What does 'chat' mean in French?", options: ['dog', 'cat', 'bird', 'fish'], correct: 1 },
        { type: 'fill-blank', question: "Complete: Il ___ beau aujourd'hui.", answer: 'fait' },
      ],
    };
    const block = await openQuiz(page, quiz);
    await block.locator('.quiz-option').nth(1).click();
    await page.mouse.move(0, 0);
    await pageSettled(page);
    await expect(block).toHaveScreenshot('quiz-batch.png');
  });

  test('answered quiz shows what was right', async ({ page }) => {
    const quiz = await openQuiz(page, HOLA);
    await quiz.evaluate((el) => {
      el.classList.add('answered');
      el.querySelector('[data-index="0"]')?.classList.add('selected', 'incorrect');
      el.querySelector('[data-index="1"]')?.classList.add('correct');
    });
    await expect(quiz).toHaveScreenshot('quiz-answered.png');
  });
});
