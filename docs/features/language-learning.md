# Language Learning

Language Learning allows users to create dedicated language programs where an AI tutor helps them learn any language through assessments, lessons, and interactive quizzes.

## Overview

Each language program gets its own conversation, a **standing chat** ([spec](../superpowers/specs/2026-11-08-standing-chats-design.md)): every turn is an ordinary chat turn (the normal chat prompt and the user's full chat tools - reminders, facts, calendar, memory, artifacts...) plus a `# This Chat: <program name>` prompt section carrying the tutor instructions and the program's stored data. The AI uses KV storage to persist learner data (profile, assessment, vocabulary, grammar, weak points, session history) across sessions. All quiz evaluation is done by the LLM, not client-side.

## Architecture

### Database

Language conversations use two columns on the `conversations` table:
- `is_language INTEGER DEFAULT 0` - Flags language conversations
- `language_program TEXT DEFAULT NULL` - Program slug (e.g., "spanish")

These are added by migration `0032_add_language_learning.py`. Language conversations are excluded from the main conversation list and FTS search.

### API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/language/programs` | GET | List user's language programs |
| `/api/language/programs` | POST | Create a new program |
| `/api/language/programs/<id>` | DELETE | Delete program + conversation + KV data |
| `/api/language/<program>/conversation` | GET | Get or create program's conversation |
| `/api/language/<program>/reset` | POST | Reset conversation (clear messages) |

### KV Storage

Namespace: `language`

| Key | Description |
|-----|-------------|
| `programs` | JSON array of all programs (id, name, emoji, created_at) |
| `{program_id}:profile` | Learner's native language, goals, preferred learning style |
| `{program_id}:assessment` | Current proficiency level (A1-C2), strengths, areas to improve |
| `{program_id}:vocabulary` | Spaced repetition data per word (next_review, interval, streak, lapses, mastered/leech flags) |
| `{program_id}:grammar` | Grammar concepts covered and mastery level |
| `{program_id}:weak_points` | Error patterns (spelling, grammar, conjugation, etc.) |
| `{program_id}:session_history` | Summary of recent sessions and topics covered |
| `{program_id}:last_session` | Summary of the most recent session |
| `{program_id}:stats` | Total sessions, words learned, quizzes taken, accuracy rates |

### Agent Integration

`standing_for_program("language", ...)` in [standing_context.py](../../src/agent/standing_context.py) fills the tutor prompt (`LANGUAGE_TUTOR_SYSTEM_PROMPT` in `prompt_texts/language.py`) with the real program name and id, appends the quick-action note, and adds the program's KV data (loaded by `program_context.py`) as the section's Data part. `kv_store` is bound with the `language` namespace as its default. The tutor prompt includes:
- KV storage rules and key documentation
- Quiz format specifications (multiple-choice, fill-blank, translate, batch)
- Spaced repetition system (interval doubling to 60d, mastery retirement, leech re-teaching at 3+ lapses, overdue-first ordering, 10-item session cap)
- CEFR level guidance, error correction strategy
- **Response-mode contract**: every tutor message is either a quiz message (single quiz block, last element, answered only via the quiz widget) or a conversation message (typed reply, at most one open question) — never both, because the quiz widget replaces the typing flow
- First session (assessment) and returning session (new lesson) workflows
- L1-aware teaching and comprehensible input (i+1) guidelines

Language turns use the standing-chat static prompt profile (`CacheProfile.STANDING`: the standard static prompt; standing chats also bind `kv_store`): the standing section (instructions and fresh KV data) rides in the per-turn dynamic context, not the cached prefix. Eval: `language_quiz_block`.

## Quiz Blocks

The AI generates interactive quizzes using ` ```quiz ` fenced code blocks with JSON content. **All evaluation is done by the LLM** — the client only collects answers and sends them back.

### Quiz Types

**Multiple Choice**
```json
{
  "type": "multiple-choice",
  "question": "What does 'Hola' mean?",
  "options": ["Goodbye", "Hello", "Thank you", "Please"],
  "correct": 1
}
```

**Fill in the Blank**
```json
{
  "type": "fill-blank",
  "question": "Complete: Je ___ français.",
  "answer": "parle",
  "hint": "First person singular of 'parler'"
}
```

**Translation**
```json
{
  "type": "translate",
  "question": "Translate to English: 'Wo ist der Bahnhof?'",
  "answer": "Where is the train station?"
}
```

**Batch** (multiple questions in one block)
```json
{
  "type": "batch",
  "title": "Vocabulary Review",
  "questions": [...]
}
```

### Evaluation Flow

1. The `marked` renderer intercepts `lang === 'quiz'` code blocks
2. `renderQuizBlock()` in `QuizBlock.ts` parses the JSON and returns HTML (`core/startup/message-ui.ts` hands it to `utils/markdown.ts` via `setQuizRenderer`, since utils never imports UI)
3. Event delegation on `#messages` handles `.quiz-option` and `.quiz-continue` clicks
4. Picking an answer selects it; it can be changed until sent. A batch numbers its questions and counts them ("2 of 3 answered", with a bar)
5. "Send answer(s)" is enabled once everything is answered; trying to send earlier (Enter in a field) shakes the unanswered questions
6. Sending locks the quiz and posts all answers to the LLM in a structured format:
   ```
   My quiz answers:

   1. What does 'Hola' mean? → Hello
   2. Complete: Je ___ français. → parle
   ```
7. The LLM evaluates answers with linguistic nuance and provides feedback
8. Quizzes in older messages are automatically locked (non-interactive)

### Why LLM Evaluation

Client-side string matching can't handle:
- Alternative phrasings ("Where is the station?" vs "Where's the station?")
- Minor spelling variations that are still acceptable
- Equivalent translations with different word order
- Partial credit or "close enough" answers

The LLM evaluates all quiz types (including multiple-choice) for a single, consistent code path.

## Frontend

### Program Creation

New program (`NewProgramDialog.ts`) picks a language from a predefined list. Languages that already have programs are filtered out to prevent duplicates.

### Key Files

| File | Purpose |
|------|---------|
| `web/src/core/programs.ts` | Navigation, CRUD, auto-trigger first message, shared with Sports (`core/language.ts` configures it) |
| `web/src/core/program-header.ts` | Top bar: New program, or back and the More menu in a program |
| `web/src/components/ProgramsPage.ts` | Programs list: last session, Start or Continue |
| `web/src/components/QuizBlock.ts` | Quiz rendering and answer collection |
| `web/src/styles/components/programs.css` | Programs list styles |
| `web/src/styles/components/quiz.css` | Quiz block styles |

### Routing

- `#/language` - Programs list view
- `#/language/{programId}` - Program chat view

### State

Zustand store fields:
- `isLanguageView` - Whether language view is active
- `languagePrograms` - Cached programs list
- `languageCurrentProgram` - Current program ID (when in chat view)
- `languageProgramsLastFetch` - Timestamp for cache invalidation

### Session Lifecycle

- **New program**: Auto-sends "Let's start!" → LLM sees no KV data → runs assessment
- **Returning (open existing)**: Conversation has message history → LLM continues from context
- **New Lesson (reset)**: Messages cleared (with their conversation facts and the chat compaction's running summary), KV data persists → auto-sends "Let's start!" → LLM sees KV data → starts a new lesson (not reassessment)

## Testing

- **Unit tests**: `tests/unit/test_language_db.py` - Database mixin operations
- **Integration tests**: `tests/integration/test_routes_language.py` - API endpoint tests
- **Visual tests**: `web/tests/visual/language.visual.ts` - UI screenshot tests
- **Quiz tests**: `web/tests/unit/quiz-block.test.ts` - Quiz rendering and answer collection
