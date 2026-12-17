/**
 * Quiz Block component for language learning.
 *
 * Renders interactive quiz blocks from ```quiz fenced code blocks in markdown.
 * Supports multiple-choice, fill-blank, translate, and batch quiz types.
 *
 * All evaluation is done by the LLM — the client only collects answers and
 * sends them back as a chat message via the "Send answer(s)" button.
 *
 * Every quiz type (MC, fill-blank, translate, batch) renders a .quiz-continue
 * button. MC options can be changed until the button is clicked. Text inputs
 * are free-form. The button validates all questions have answers, then sends.
 *
 * Click handlers are delegated from the #messages container in events.ts.
 */

import { escapeHtml, prefersReducedMotion } from '../utils/dom';
import { createLogger } from '../utils/logger';
import type { SendExtras } from '../types/api';

// Sends the answers (core/messaging, set at startup: messaging reaches the
// message components, which render quizzes)
let sendQuiz: ((text: string, extras: SendExtras) => Promise<boolean>) | null = null;

export function setQuizSender(send: (text: string, extras: SendExtras) => Promise<boolean>): void {
  sendQuiz = send;
}

const log = createLogger('QuizBlock');

// ============================================================================
// Types
// ============================================================================

interface MultipleChoiceQuiz {
  type: 'multiple-choice';
  question: string;
  options: string[];
  correct: number;
  explanation?: string;
}

interface FillBlankQuiz {
  type: 'fill-blank';
  question: string;
  answer: string;
  hint?: string;
  explanation?: string;
}

interface TranslateQuiz {
  type: 'translate';
  question: string;
  answer: string;
  accept?: string[];
  explanation?: string;
}

interface BatchQuiz {
  type: 'batch';
  title?: string;
  questions: (MultipleChoiceQuiz | FillBlankQuiz | TranslateQuiz)[];
}

type Quiz = MultipleChoiceQuiz | FillBlankQuiz | TranslateQuiz | BatchQuiz;

// ============================================================================
// Rendering
// ============================================================================

/**
 * Render a quiz block from JSON.
 * Returns HTML string or null if parsing fails.
 */
export function renderQuizBlock(jsonStr: string): string | null {
  try {
    const quiz = JSON.parse(jsonStr) as Quiz;
    if (!quiz || !quiz.type) {
      log.warn('Quiz block missing type', { jsonStr: jsonStr.slice(0, 100) });
      return null;
    }
    return renderQuiz(quiz);
  } catch (error) {
    log.warn('Failed to parse quiz JSON', { error, jsonStr: jsonStr.slice(0, 100) });
    return null;
  }
}

function renderQuiz(quiz: Quiz, insideBatch = false): string {
  switch (quiz.type) {
    case 'multiple-choice':
      return renderMultipleChoice(quiz, insideBatch);
    case 'fill-blank':
      return renderFillBlank(quiz, insideBatch);
    case 'translate':
      return renderTranslate(quiz, insideBatch);
    case 'batch':
      return renderBatch(quiz);
    default:
      log.warn('Unknown quiz type', { type: (quiz as Quiz).type });
      return `<div class="quiz-block quiz-error">Unsupported quiz type.</div>`;
  }
}

// Continue buttons start disabled and are enabled once every question in
// the block has an answer (see updateQuizContinueState)
const CONTINUE_BUTTON_HTML = '<button class="btn btn-primary quiz-continue" disabled>Send answer</button>';

/** Longer answers than this stand one under another instead of side by side */
const SHORT_OPTION_MAX_CHARS = 28;

function renderMultipleChoice(quiz: MultipleChoiceQuiz, insideBatch = false): string {
  const optionsHtml = quiz.options
    .map((opt, i) => {
      return `<button class="quiz-option" role="radio" aria-checked="false" data-index="${i}">${escapeHtml(opt)}</button>`;
    })
    .join('');
  const buttonHtml = insideBatch ? '' : CONTINUE_BUTTON_HTML;
  const stacked = quiz.options.some((opt) => opt.length > SHORT_OPTION_MAX_CHARS) ? ' quiz-options--stacked' : '';

  return `
    <div class="quiz-block quiz-multiple-choice" data-correct="${Number(quiz.correct)}">
      <div class="quiz-question">${escapeHtml(quiz.question)}</div>
      <div class="quiz-options${stacked}" role="radiogroup" aria-label="${escapeHtml(quiz.question)}">${optionsHtml}</div>
      ${buttonHtml}
    </div>
  `;
}

function renderFillBlank(quiz: FillBlankQuiz, insideBatch = false): string {
  const hintHtml = quiz.hint ? `<div class="quiz-hint">${escapeHtml(quiz.hint)}</div>` : '';
  const buttonHtml = insideBatch ? '' : CONTINUE_BUTTON_HTML;

  return `
    <div class="quiz-block quiz-fill-blank">
      <div class="quiz-question">${escapeHtml(quiz.question)}</div>
      ${hintHtml}
      <input type="text" class="field-input quiz-text-input" aria-label="Your answer" autocomplete="off" autocapitalize="off" />
      ${buttonHtml}
    </div>
  `;
}

function renderTranslate(quiz: TranslateQuiz, insideBatch = false): string {
  const buttonHtml = insideBatch ? '' : CONTINUE_BUTTON_HTML;

  return `
    <div class="quiz-block quiz-translate">
      <div class="quiz-question">${escapeHtml(quiz.question)}</div>
      <input type="text" class="field-input quiz-text-input" aria-label="Your translation" placeholder="Your translation" autocomplete="off" autocapitalize="off" />
      ${buttonHtml}
    </div>
  `;
}

function progressText(answered: number, total: number): string {
  return `${answered} of ${total} answered`;
}

function renderBatch(quiz: BatchQuiz): string {
  const titleHtml = quiz.title ? `<div class="quiz-batch-title">${escapeHtml(quiz.title)}</div>` : '';
  // Kept current by updateQuizContinueState as answers come in
  const progressHtml = `<div class="quiz-batch-progress" aria-live="polite">${progressText(0, quiz.questions.length)}</div><div class="quiz-batch-meter" aria-hidden="true"></div>`;
  const questionsHtml = quiz.questions.map((q, i) => {
    return `<div class="quiz-batch-item" data-batch-index="${i}">${renderQuiz(q, true)}</div>`;
  }).join('');

  return `
    <div class="quiz-block quiz-batch">
      ${titleHtml}
      <div class="quiz-batch-questions">${questionsHtml}</div>
      ${progressHtml}
      <button class="btn btn-primary quiz-continue" disabled>Send answers</button>
    </div>
  `;
}

// ============================================================================
// Interaction Handlers (called from event delegation)
// ============================================================================

/**
 * Handle multiple-choice option click — toggles selection.
 * User can change their mind until Continue is clicked.
 */
export function handleQuizOptionClick(optionBtn: HTMLButtonElement): void {
  const quizBlock = optionBtn.closest('.quiz-block') as HTMLElement;
  if (!quizBlock || quizBlock.classList.contains('answered')) return;

  // Deselect siblings, select this one
  const siblings = quizBlock.querySelectorAll('.quiz-option');
  for (const sib of siblings) {
    sib.classList.toggle('selected', sib === optionBtn);
    sib.setAttribute('aria-checked', String(sib === optionBtn));
  }

  updateQuizContinueState(quizBlock);
}

/**
 * Handle typing in a fill-blank/translate input — keeps the Send button
 * gated on all questions having an answer.
 */
export function handleQuizInputChange(input: HTMLInputElement): void {
  const quizBlock = input.closest('.quiz-block') as HTMLElement;
  if (!quizBlock || quizBlock.classList.contains('answered')) return;
  updateQuizContinueState(quizBlock);
}

function isBlockAnswered(el: HTMLElement): boolean {
  if (el.classList.contains('quiz-multiple-choice')) {
    return !!el.querySelector('.quiz-option.selected');
  }
  const input = el.querySelector<HTMLInputElement>('.quiz-text-input');
  return !!input?.value?.trim();
}

/**
 * Enable the block's Send button only when every question is answered.
 * For batch quizzes the button lives on the outer block.
 */
function updateQuizContinueState(blockEl: HTMLElement): void {
  const root = blockEl.closest<HTMLElement>('.quiz-batch') ?? blockEl;
  const continueBtn = root.querySelector<HTMLButtonElement>('.quiz-continue');
  if (!continueBtn) return;

  const isBatch = root.classList.contains('quiz-batch');
  const blocks = isBatch ? root.querySelectorAll('.quiz-batch-item .quiz-block') : [root];
  const answered = Array.from(blocks).filter((b) => isBlockAnswered(b as HTMLElement)).length;
  continueBtn.disabled = answered < blocks.length;
  const progress = root.querySelector('.quiz-batch-progress');
  if (progress) progress.textContent = progressText(answered, blocks.length);
  root.style.setProperty('--quiz-answered', String(answered / blocks.length));
}

/**
 * Handle "Send answers" / "Continue" button click.
 * Validates all questions have answers, then sends to chat for LLM evaluation.
 */
export function handleQuizContinue(continueBtn: HTMLButtonElement): void {
  const quizBlock = continueBtn.closest('.quiz-block') as HTMLElement;
  if (!quizBlock || quizBlock.classList.contains('answered')) return;

  // Validate all questions have answers
  const isBatch = quizBlock.classList.contains('quiz-batch');
  const blocks = isBatch
    ? quizBlock.querySelectorAll('.quiz-batch-item .quiz-block')
    : [quizBlock];

  for (const block of blocks) {
    if (nudgeIfUnanswered(block as HTMLElement)) return;
  }

  // Lock the quiz
  quizBlock.classList.add('answered');
  showMultipleChoiceFeedback(blocks);

  void sendAnswers(quizBlock);
}

/** Send the answers as the user's; a quiz that couldn't be sent opens again. */
async function sendAnswers(quizBlock: HTMLElement): Promise<void> {
  const messageId = quizBlock.closest<HTMLElement>('.message')?.dataset.messageId;
  const sent = await sendQuiz?.(
    collectQuizAnswers(quizBlock),
    messageId ? { action: { type: 'quiz_answers', source_message_id: messageId } } : {}
  );
  if (!sent) quizBlock.classList.remove('answered');
}

/**
 * Point the user at an unanswered question (flash it, scroll to it, focus
 * a text answer). Returns false when the question is answered.
 */
function nudgeIfUnanswered(el: HTMLElement): boolean {
  if (el.classList.contains('quiz-multiple-choice')) {
    if (el.querySelector('.quiz-option.selected')) return false;
  } else {
    const input = el.querySelector('.quiz-text-input') as HTMLInputElement;
    if (input?.value?.trim()) return false;
    input?.focus();
  }
  el.classList.add('quiz-incomplete');
  el.scrollIntoView?.({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  setTimeout(() => el.classList.remove('quiz-incomplete'), 1500);
  return true;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Multiple-choice answers carry their correct index, so they get instant
 * right/wrong feedback on submit. Free-text answers (fill-blank, translate)
 * stay with the tutor, who can judge near-misses and typos.
 */
function showMultipleChoiceFeedback(blocks: Iterable<Element>): void {
  for (const block of blocks) {
    const el = block as HTMLElement;
    if (!el.classList.contains('quiz-multiple-choice') || el.dataset.correct === undefined) continue;
    const correct = el.querySelector<HTMLElement>(`.quiz-option[data-index="${el.dataset.correct}"]`);
    const picked = el.querySelector<HTMLElement>('.quiz-option.selected');
    correct?.classList.add('correct');
    if (picked && picked !== correct) picked.classList.add('incorrect');
  }
}

function collectQuizAnswers(quizBlock: HTMLElement): string {
  const isBatch = quizBlock.classList.contains('quiz-batch');
  const blocks = isBatch
    ? quizBlock.querySelectorAll('.quiz-batch-item .quiz-block')
    : [quizBlock];

  const answers: string[] = [];

  let i = 0;
  for (const block of blocks) {
    i++;
    const el = block as HTMLElement;
    const question = el.querySelector('.quiz-question')?.textContent || '';

    let userAnswer: string;
    if (el.classList.contains('quiz-multiple-choice')) {
      const selected = el.querySelector('.quiz-option.selected');
      userAnswer = selected?.textContent || '(no answer)';
    } else {
      const input = el.querySelector('.quiz-text-input') as HTMLInputElement;
      userAnswer = input?.value?.trim() || '(no answer)';
    }

    answers.push(`${i}. ${question} \u2192 ${userAnswer}`);
  }

  return `My quiz answers:\n\n${answers.join('\n')}`;
}
