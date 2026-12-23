# Topic notes - design

Dec 23 2026. Approved by Jiri the same day.

## Intent

A finished chat is often deleted, and the trash is erased after 14 days. The
short facts survive as memories; the reasoning does not: what was decided, why,
what was ruled out, what is still open. Topic notes keep that. They are looked up
when a topic comes back, not carried in every prompt.

## Goals

- A note covers one lasting area (a bike, the lighting, a financial plan), not one
  chat and not one purchase.
- It has two parts: **where it stands** (short markdown sections, rewritten as things
  change, the previous text kept) and **decisions** (dated, with the reason and what
  would change it; only ever added).
- The agent finds notes by words and by meaning, opens them, and works across several.
- No list of notes in the prompt. A chat's first message that clearly matches a note
  gets one line naming it.
- Notes are private to their user, also when the topic has a shared project.
- On for everyone.

## One owner per fact

A copied fact goes stale. Each kind has one home, and a note links to it:

| Fact | Owner |
|---|---|
| Current facts about the user | Memory |
| Current training plan and numbers | The sports or language program |
| Facts of a project's topic | The project's memory |
| Reasons, history, ruled-out options, open questions | The note |

`open_note` returns the note together with the current values from the owners: the
memories close to it in meaning, and the data of the programs and projects it links
to. The result says those win over older text in the note. A number inside a
dated decision is history and stays as it was.

## What does not belong

One-off purchases, gifts, errands, general knowledge, and suggestions the user never
took up (unless marked as such). A comparison lives until the purchase. What remains
after it depends on whether it matters again:

- **Home passport**: a thing installed at home that will be serviced or repaired gets
  its own note ("Bathroom / shower"): maker, model, dimensions, settings, spare parts,
  service steps and history. The receipt or manual is a saved document it links to.
- **A choice that comes back**: why this size, length or material, and what was ruled
  out. It stays as a decision, so the next choice does not start from nothing.
- Anything else goes.

## Data

- `user_notes`: title, body, `previous_body`, `links` (JSON list: `sports:<program>`,
  `language:<program>`, `project:<id>`, `document:<id>`), source chat, timestamps, `last_opened_at`,
  soft delete.
- `user_note_decisions`: note, `decided_on` (a local date), text, why, revisit.
- Embeddings of kind `note`, over title, body and decisions.

A body edit is a patch of one exact span, as for memories: whole rewrites lose details.
Deleted notes are restorable for `NOTES_SOFT_DELETE_RETENTION_DAYS` (30).

## Tools

- `manage_notes`: `create`, `patch`, `decide` (add a decision), `delete`. All or
  nothing, with a result line per operation.
- `search_notes(query)`: titles, dates and ids, best first.
- `open_note(id)`: the whole note plus the current facts.

Unbound in anonymous mode. An unattended run needs a grant to write; text is scanned
for prompt injection like memories.

## Library

A Notes section: open a note, edit its title and text, remove a wrong decision,
delete, restore. The user may correct a note by hand; it is theirs.

## Build order

1. Store, tools, "save this", the first-message line, the Library section.
2. The agent updates a note when a chat returns to its topic. Built the same day, and
   wider on Jiri's word: the agent decides itself when to save, update, merge or delete,
   and each change shows under the reply like a memory change.
3. The trash pass: a background job turns chats in the trash into notes, saving
   without asking. Anonymous chats never. An off switch in Settings.

## Rejected

- **Raising the memory limits**: memories are re-sent every turn.
- **Notes as saved documents**: those are files, listed every turn, capped at 50.
- **A knowledge graph or a vector database**: a few hundred notes per person.
- **Asking before saving sensitive notes**: an approval queue. Notes are private and
  easy to delete instead.

## Measure

Notes created, opened in a later chat than their source, never opened after 30 days,
first-message lines shown against notes then opened, rejected writes.
