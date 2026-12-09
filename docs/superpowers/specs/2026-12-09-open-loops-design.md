# Open loops: the memory review offers a reminder (Dec 9 2026)

## Intent

A user says "I'll call the plumber this week" in a chat and it slips. The
background memory review already rereads every chat every few turns; it should
also notice a promise the user made about themselves, with a time frame, and
offer a reminder for it. From the Nov 15 2026 audit's proactivity findings
(TODO.md, "Open loops").

## Approaches

- **A. A reminder card on the reply the review notes (chosen, Jiri Dec 9 2026:
  "do A and see how it works").** The existing reminder card, filed by the
  review onto the reply its "Remembered" note goes to. Cheapest: the card kind,
  its apply and its expiry are the existing ones. Weak spot: a card expires when
  the user sends any other message, and the review runs while they are often
  still writing - the instructions self-tuning cards expired 2 of 3 times that
  way. That is what the measurement below is for.
- B. Offer it in the next reply in that chat: seen, but only if the user comes
  back to that chat, next to an unrelated answer.
- C. Set the reminder outright and show it on the note with an undo: no expiry
  and no taps, but a wrong guess becomes a push. Kept as the fallback if A's
  cards mostly expire unseen.

## Design

1. **The review spots it.** `MEMORY_REVIEW_PROMPT` gains one optional operation:
   `{"action": "remind", "text": "<what to do, imperative>", "at": "YYYY-MM-DDTHH:MM"}`.
   Only a commitment the **user** makes about **themselves** ("I'll", "I need
   to", "musím") with a time frame ("this week", "by Friday", "tomorrow", a
   date). Not plans of other people, not vague intentions without a time, not
   something the chat already set a reminder for. The time is the morning
   (09:00 local) of the last day the promise allows ("this week" = Friday,
   "tomorrow" = tomorrow); a stated hour wins. At most one per pass.
2. **Checked like the schedule tool's input.** `at` in the future and within
   60 days; `text` 1-200 characters and screened for injection
   (`find_injection`, as `_create` does); dropped when the conversation already
   has a pending reminder card or an active scheduled item whose text matches
   (normalized). A dropped op is logged with its reason, never retried.
3. **Filed as the existing reminder card** - the `schedule` proposal kind with
   a one-off reminder payload built by `scheduling._build("reminder", ...)`, the
   same summary/details/option as the tool's card, so `apply_schedule` and the
   card UI are unchanged. It attaches to the review's note target
   (`_note_target`): `message_id` set directly, not through the turn's request
   id. It expires like every card: the user's next other message.
4. **Cost**: the op rides in the review's existing call (a few output tokens);
   no new model call.

## Measurement (A8)

- Log `Open loop offered` (user_id, conversation_id, proposal_id) and
  `Open loop dropped` (reason). The card's end is already logged on resolve;
  make it joinable to the offer by proposal id.
- Regular review: offered per week, and of those approved / declined / expired.
- Re-measure two weeks after shipping (TODO): mostly expired -> revisit C;
  mostly declined -> the spotting is too eager, tighten the prompt.

## Non-goals

Other people's promises; tasks with no time; creating reminders without the
user's yes; job and agent runs (the review runs only on ordinary chats today);
a new card type or UI.

## Left to the builder

- How a card added after the reply was delivered reaches an open client (the
  note's sync path, or whatever already carries a late card) - it must show
  without a reload, on desktop and mobile.
- The matching rule for "already has a reminder for it".
- 2-3 cases for the review's evals (a promise with a time -> one `remind`; a
  vague plan -> none; someone else's promise -> none), synthetic data only.
- The announcement (Czech and English) in the shipping commit.
