# Topic notes

What the user's chats settled about a lasting topic: the conclusions, the context and
the dated decisions with their reasons. Notes are **not in the prompt**. The agent
looks them up when a topic comes back. Built Dec 23 2026; the reasoning is in the
[design](../superpowers/specs/2026-12-23-topic-notes-design.md).

## What belongs in a note

- A lasting topic: where it stands, what was ruled out, what is open.
- **Home passport**: a note per installed thing ("Bathroom / shower") with its maker,
  model, dimensions, settings, spare parts, service steps and history.
- **A choice that comes back**: why this size, length or material, and what was
  rejected and why.

Not: general knowledge, errands, gifts, one-off purchases. These rules live in the
`manage_notes` docstring.

## One owner per fact

| What | Owner |
|---|---|
| Short current facts about the user | Memory |
| Training and lesson plans | The sports or language program's data |
| A project's facts | Project memory |
| A receipt, contract or manual | Saved documents |
| Reasons, history, what was ruled out, open questions | The note |

A note **links** to the owners (`sports:<id>`, `language:<id>`, `project:<id>`,
`document:<id>`) instead of copying them. `open_note` loads the current facts from
there, adds related memories, and tells the model they win over the note
([note_facts.py](../../src/agent/note_facts.py)).

## Tools

[tools/notes.py](../../src/agent/tools/notes.py):

- **`manage_notes(operations)`** - `create`, `patch` (an exact, unique span of the
  body), `decide` (append a dated decision) and `delete`. All-or-nothing, with a line
  per operation. Texts go through `find_injection`. Sports and language chats cannot
  write notes. A note made in a project chat links to the project but stays private.
- **`search_notes(query)`** - words and meaning, best first.
- **`open_note(id)`** - the note, its decisions and the current facts.

The agent looks after the notes without being asked: it saves what the user settles on a
lasting topic, updates it when that changes, merges and deletes. The `manage_notes`
docstring says when; most chats need no note.

A `create` close to an existing note is refused once, naming that note: by meaning
(`NOTE_HINT_MIN_SIMILARITY`), or by a shared title word where that note has no vector. The
agent then updates that note, or repeats the create with `separate_from`. Similarity
alone cannot decide: different notes of one user reach 0.81 (Dec 23 2026). A note the
same batch deletes does not count, so a merge goes through.

None is bound in an anonymous chat. A job needs a grant; `manage_memory` brings the two
reading tools, never the writing one. A job without `search_memory` gets a note's linked
program and project facts, but no memories. Links reach personal documents, not a
project's.

## The first-message hint

A model does not look for what it does not know exists. So an ordinary chat's first
message is compared with the notes' embeddings, and a clear match adds one line of
guidance naming the note ([note_hint.py](../../src/agent/note_hint.py)). The lookup
runs beside the turn's preparation and is dropped after `NOTE_HINT_TIMEOUT_SECONDS`.

The cutoff belongs to the embedding model. On `gemini-embedding-001`, 0.65 found the
right note for 22 of 25 chats and hinted wrongly in 2 of 34 (0.6: 23 and 11; 0.7: 16
and 0). Those notes were written from the same chats, so real numbers will be lower.
A model without a measured cutoff gives no hint.

## A chat's notes stay in view

A tool's result is gone by the next turn, so a note read in one reply was out of sight
when the user settled something in the next. Each reply keeps the notes its turn used in
`messages.topic_notes` (`{id, title, action}`, action `opened`, `created`, `updated` or
`deleted`; [note_uses.py](../../src/agent/note_uses.py)). It does two things:

- **The reminder**: every later turn of the chat gets one line of guidance naming the
  last three notes it used and when to update them. Not in anonymous, planner, sports
  and language chats.
- **The line under the reply**: "Note updated: Bike cranks", like the memory line
  (`note_changes` in the API, reading is not shown;
  [note-changes.ts](../../web/src/components/messages/note-changes.ts)). A tap opens the
  note over the chat. "Previous version" holds the text before the last turn that
  changed it; an added decision is removed in its own row.

Changes are recorded as each write lands (`record_note_change` in
[tool_results.py](../../src/agent/tool_results.py)), so a turn cut off by a timeout or
Stop still shows them. An unattended run's report carries the line too, and the tool
tells the run to name its change, which a silent run would hide. A regenerated reply
loses the old reply's line, but its turn gets the reminder; after an edited message the
change is only in the Library.

## Library

The Notes section ([NoteSection.ts](../../web/src/components/NoteSection.ts),
[routes/notes.py](../../src/api/routes/notes.py)) opens a note, edits its title and
text, removes a wrong decision, brings back the text before the last change, deletes
and restores. An edit names the text it started from and gets a 409 when the agent
changed the note meanwhile.

A note without a vector (a failed embedding call, a provider added later) is found by
words only until its next change; `scripts/backfill_embeddings.py --kind note` fills it in.

## Settings

| Setting | Default | What |
|---|---|---|
| `NOTES_MAX_ENTRIES` | 300 | Notes per user |
| `NOTES_SOFT_DELETE_RETENTION_DAYS` | 30 | Days a deleted note can be restored |
| `NOTES_MAX_OPS_PER_CALL` | 5 | Operations per `manage_notes` call |
| `NOTES_SEARCH_MAX_RESULTS` | 8 | Notes a search lists |
| `NOTE_TITLE_MAX_CHARS`, `NOTE_BODY_MAX_CHARS`, `NOTE_DECISION_MAX_CHARS` | 80, 4000, 500 | Text limits; `NoteSection.ts` repeats the first two |
| `NOTE_MAX_DECISIONS` | 50 | Decisions per note |
| `NOTE_MAX_MEMORIES`, `NOTE_FACT_MAX_CHARS`, `NOTE_FACTS_MAX_CHARS` | 8, 1500, 12000 | Current facts `open_note` adds: memories, characters per program value, characters in all (a cut is marked) |
| `NOTE_HINT_TIMEOUT_SECONDS` | 1.5 | Longest a turn waits for the hint |
| `NOTE_HINT_MIN_SIMILARITY` | 0.65 | Hint cutoff on the Gemini embedding model |

## Measure

Log lines: "Note written", "Note operation rejected", "Notes searched", "Note opened"
(`other_chat`), "Note hint" (`score`, `shown`), "Note hint timed out", "Note reminder" (`note_ids`), "Notes purged".
What to read from them is in [regular-review.md](../regular-review.md).

## Testing

`test_notes_tool.py`, `test_note_hint.py`, `test_note_uses.py`, `test_db_notes.py`, `test_routes_notes.py`,
`note-section.test.ts`, `note-changes.test.ts`, `notes.spec.ts`, `note-changes.spec.ts`, `library.visual.ts`, and the `notes_*` evals
(cases seed notes with `notes:`; `notes_used: true` adds the reminder).
