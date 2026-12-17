# Planner Dashboard UI

The frontend of [Planner mode](../features/planner.md): a dashboard of calendar events,
tasks, weather and Garmin health metrics rendered above the planner conversation.

## Dashboard Container

`createDashboardElement()` in [PlannerDashboard.ts](../../web/src/components/PlannerDashboard.ts)
builds a `.planner-dashboard-message` element that is inserted at the top of
`#messages`. It is deliberately **not** a `.message`, so message pagination and
message-count logic ignore it. While data loads, the same container holds one line
("Loading your day…").

The page's actions are in the floating top bar ([planner-header.ts](../../web/src/core/planner-header.ts)):
**Today** and **Planner chat** jump within the page, More holds Refresh planner (past every
cache) and Clear planner chat (confirmed; deletes the day's messages and starts a new
analysis).

Content order (`agenda`):

1. **Sources that did not answer** (`.error-line`) - which one, why, and Retry. An
   empty day then says only what the other source knows ("No events" / "No tasks"), and
   the all-clear state is never shown
2. **Today** (`.dashboard-day`) - all-day events, the Now line (`.time-indicator`), the event
   under way (`data-current`) and what is ahead. What is over is folded in "Earlier today (N)".
   Then the tasks, overdue first (`data-overdue`, with their date), and **Health**: one folded
   row with readiness and sleep on it, the rest inside
3. **Tomorrow** - events and tasks
4. **Coming up (N)** (`.dashboard-later`) - the days after, folded, their range at the right
5. **Planner chat** divider (`.planner-chat-divider`), then the messages

With nothing scheduled at all, one empty state (`.dashboard-empty`) replaces the days.

Folds are [Disclosure.ts](../../web/src/components/Disclosure.ts) (`disclosure.css`), shared with
other pages.

## Rows

- **Events**: a fixed time column (7rem, 5.5rem on phones), the title with the location under
  it (opens Google Maps), and the calendar's name at the right when it is not the user's own
- **Tasks**: the ring's colour is the Todoist priority (muted, blue, amber, red with a 2px
  border); project and due date at the right, under the title on phones
- **Plan** (`.planner-item-plan` on a task without reserved time, "Plan today" /
  "Plan tomorrow" in the day's header): sends "Find time for “…”" or "Plan today" to
  the planner chat, which answers with a card
  ([time blocks](../features/planner.md#time-blocks)). Hidden while Todoist or the
  calendar does not answer: the free time is unknown then, not free
- **Reserved time**: the task shows its next block after the due date; the block
  itself is an event with an accent rule (`data-reserved`)
- **Who takes care of it** (`.planner-item-owner`, on a calendar the family shares):
  the name opens a menu ([planner-actions.ts](../../web/src/core/planner-actions.ts)); the
  choice shows at once and goes back if it could not be saved. Someone else's event is
  quieter (`data-someone-else`)
- **Copy** (`.planner-item-copy`, from `data-copy-text`): over the row's end on hover or
  focus. Not on phones, where a long press selects the text

## Scroll Behavior

Planner scrolls to the **top** (to show the dashboard), unlike normal chats which scroll
to the latest message:

```typescript
// In core/planner.ts, after rendering the dashboard and messages
messagesContainer.scrollTop = 0; // NOT scrollToBottom()
```

## Accessibility

- The task ring is `aria-hidden`; icon-only buttons carry an `aria-label`
- A source that did not answer is `role="alert"`, loading is `role="status"`
- Animations follow the global `prefers-reduced-motion` rule in `base.css`

## Testing

- E2E: 23 tests in [planner.spec.ts](../../web/tests/e2e/planner.spec.ts), including UI
  state resets when navigating to and from the planner (model selector shows the
  planner's model, cost display cleared)
- Visual: 24 snapshots in [planner.visual.ts](../../web/tests/visual/planner.visual.ts)
- Details and fixtures: [Frontend and E2E Testing](../testing/frontend.md#planner-tests)

## Key Files

- [web/src/components/PlannerDashboard.ts](../../web/src/components/PlannerDashboard.ts) - dashboard rendering, copy handlers
- [web/src/core/planner.ts](../../web/src/core/planner.ts) - `navigateToPlanner()`, refresh/reset handlers; an approved card updates the agenda in place
- [web/src/styles/components/planner.css](../../web/src/styles/components/planner.css) - dashboard styles

## See Also

- [Planner](../features/planner.md) - backend, dashboard data shape, caching, weather
- [Design System](design-system.md) - tokens used by the dashboard
- [Routing Race Condition Prevention](components.md#routing-race-condition-prevention) - navigation token used by `navigateToPlanner()`
