/**
 * E2E tests for Planner feature
 */
import { test, expect } from "../global-setup";
import type { Page } from "@playwright/test";
import { appReady } from "./waits";

/** Pick an action from the top bar's More menu. */
async function plannerMenu(page: Page, label: string): Promise<void> {
  await page.click(".chat-header-more");
  await page.locator(".action-sheet-item", { hasText: label }).click();
}

test.describe("Planner - Sidebar Entry Visibility", () => {
  test("shows planner entry when todoist connected", async ({ page }) => {
    // Set todoist as connected
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: false },
    });

    await page.goto("/");
    await appReady(page);

    // Planner entry should be visible in sidebar
    const plannerEntry = page.locator(".planner-entry");
    await expect(plannerEntry).toBeVisible();
    await expect(plannerEntry).toContainText("Planner");
  });

  test("shows planner entry when calendar connected", async ({ page }) => {
    // Set calendar as connected
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: false, calendar: true },
    });

    await page.goto("/");
    await appReady(page);

    // Planner entry should be visible in sidebar
    const plannerEntry = page.locator(".planner-entry");
    await expect(plannerEntry).toBeVisible();
  });

  test("shows planner entry when both integrations connected", async ({ page }) => {
    // Set both as connected
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });

    await page.goto("/");
    await appReady(page);

    // Planner entry should be visible in sidebar
    const plannerEntry = page.locator(".planner-entry");
    await expect(plannerEntry).toBeVisible();
  });

  test("hides planner entry when no integrations connected", async ({ page }) => {
    // Set both as disconnected
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: false, calendar: false },
    });

    await page.goto("/");
    await appReady(page);

    // Planner entry should NOT be visible
    const plannerEntry = page.locator(".planner-entry");
    await expect(plannerEntry).not.toBeVisible();
  });
});

test.describe("Planner - Navigation", () => {
  test.beforeEach(async ({ page }) => {
    // Enable planner by connecting todoist
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("navigates to planner via sidebar click", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Click the planner entry
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();

    // Should show planner dashboard
    const plannerDashboard = page.locator("#planner-dashboard");
    await expect(plannerDashboard).toBeVisible();

    // Should have its title in the bar
    await expect(page.locator(".chat-header-title")).toHaveText("Planner");

    // URL should be updated
    await expect(page).toHaveURL(/#\/planner$/);
  });

  test("navigates to planner via deep link", async ({ page }) => {
    // Enable planner first
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: false },
    });

    // Navigate directly to planner route
    await page.goto("/#/planner");

    // Should show planner dashboard
    const plannerDashboard = page.locator("#planner-dashboard");
    await expect(plannerDashboard).toBeVisible({ timeout: 10000 });
  });

  test("browser back from planner returns to previous view", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Create a conversation first
    await page.click("#new-chat-btn");
    await page.fill("#message-input", "Test message");
    await page.click("#send-btn");
    await page.waitForSelector(".message.assistant");

    // Navigate to planner
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Go back
    await page.goBack();

    // Should be back on the conversation
    await expect(page.locator("#messages")).toBeVisible();
  });

  test("planner entry has active state when on planner view", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Click the planner entry
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();

    // Entry should have active class
    await expect(plannerEntry).toHaveClass(/active/);
  });
});

test.describe("Planner - Dashboard Display", () => {
  test.beforeEach(async ({ page }) => {
    // Enable planner with both integrations
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("displays dashboard with events and tasks", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for dashboard to load
    const dashboard = page.locator("#planner-dashboard");
    await expect(dashboard).toBeVisible();

    // Should show Today section
    const todaySection = page.locator(".dashboard-day").first();
    await expect(todaySection).toContainText("Today");

    // Should show events section (from mock data)
    await expect(dashboard).toContainText("Now · ");

    // Should show tasks section (from mock data)
    await expect(dashboard).toContainText("Tasks");
  });

  test("displays overdue tasks section when present", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for dashboard to load
    const dashboard = page.locator("#planner-dashboard");
    await expect(dashboard).toBeVisible();

    // First in today's tasks (mock data has one overdue task when todoist connected)
    const first = page.locator(".dashboard-day").first().locator(".planner-item-task").first();
    await expect(first).toHaveAttribute("data-overdue", "true");
  });

  test("shows dashboard with partial integrations", async ({ page }) => {
    // Connect only calendar (todoist disconnected)
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: false, calendar: true },
    });

    await page.goto("/#/planner");

    // Should show dashboard even with one integration disconnected
    const dashboard = page.locator("#planner-dashboard");
    await expect(dashboard).toBeVisible();

    // Should show events from calendar
    await expect(dashboard).toContainText("Now · ");

    // Should show days sections
    await expect(dashboard.locator(".dashboard-day").first()).toBeVisible();
  });
});

test.describe("Planner - Actions", () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("refresh button triggers dashboard reload", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for initial dashboard load
    await expect(page.locator("#planner-dashboard")).toBeVisible();
    await expect(page.locator(".dashboard-day").first()).toBeVisible();

    // Click refresh
    const reload = page.waitForResponse(
      (r) => r.url().includes("/api/planner") && r.request().method() === "GET",
    );
    await plannerMenu(page, "Refresh planner");
    await reload;

    // Should show loading state briefly or just update (mock is fast)
    // Verify dashboard is still visible after refresh
    await expect(page.locator(".dashboard-day").first()).toBeVisible();
  });

  test("reset button resets conversation", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for dashboard to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    await plannerMenu(page, "Clear planner chat");
    const reset = page.waitForResponse((r) => r.url().includes("/api/planner/reset"));
    await page.click(".modal-confirm");
    await reset;

    // Dashboard should still be visible after reset
    await expect(page.locator("#planner-dashboard")).toBeVisible();
  });
});

test.describe("Planner - Week Section", () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("week section is collapsible", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for dashboard to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    const weekSection = page.locator(".dashboard-later");
    const summary = weekSection.locator("summary");

    await expect(summary).toContainText("Coming up");

    // Click to expand/collapse (default is collapsed)
    if (await weekSection.evaluate((el) => !(el as HTMLDetailsElement).open)) {
      await summary.click();
      // Should be expanded now
      await expect(weekSection).toHaveAttribute("open", "");
    }
  });
});

test.describe("Planner - Copy to Clipboard", () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("can copy event item to clipboard", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", "Webkit does not support clipboard permissions");

    // Grant clipboard permissions (only runs on non-webkit browsers)
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

    await page.goto("/#/planner");

    // Wait for dashboard to load
    const eventItem = page.locator(".planner-item:visible").first();
    await expect(eventItem).toBeVisible();

    // Hover over an event item to reveal copy button
    await eventItem.hover();

    // Click copy button
    const copyBtn = eventItem.locator(".planner-item-copy");
    await copyBtn.click();

    // Button should show checkmark briefly
    await expect(copyBtn).toHaveClass(/copied/);

    // Verify clipboard content (event should have summary)
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBeTruthy();
  });
});

test.describe("Planner - Empty States", () => {
  test("shows empty state when no events or tasks", async ({ page }) => {
    // Set custom empty dashboard
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: false, calendar: false },
    });

    // This test won't run because planner entry is hidden when no integrations
    // Instead, test with integrations but empty data
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });

    await page.request.post("/test/set-planner-dashboard", {
      data: {
        dashboard: {
          days: [
            { date: "2025-01-11", day_name: "Today", events: [], tasks: [] },
            { date: "2025-01-12", day_name: "Tomorrow", events: [], tasks: [] },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: null,
          calendar_error: null,
          server_time: new Date().toISOString(),
        },
      },
    });

    await page.goto("/#/planner");

    // Wait for dashboard to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Should show "No events or tasks" message in day sections
    await expect(page.locator(".dashboard-empty")).toBeVisible();
  });
});

test.describe("Planner - Error States", () => {
  test("shows error message when integration has error", async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });

    // Set dashboard with error
    await page.request.post("/test/set-planner-dashboard", {
      data: {
        dashboard: {
          days: [],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: "Token expired",
          calendar_error: null,
          server_time: new Date().toISOString(),
        },
      },
    });

    await page.goto("/#/planner");

    // Should show error message
    const errorMsg = page.locator(".error-line");
    await expect(errorMsg).toBeVisible();
    await expect(errorMsg).toContainText("Todoist");
    await expect(errorMsg).toContainText("Tasks and deadlines are missing below.");
  });
});

test.describe("Planner - UI State Management", () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("model selector shows planner model when navigating to planner", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Check initial model selector state (should show default model)
    const modelSelector = page.locator("#current-model-name");
    await modelSelector.textContent();

    // Navigate to planner
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();

    // Wait for planner to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Model selector should show the planner's model (Fast by default for planner)
    // The model name should be displayed in the selector
    await expect(modelSelector).toBeVisible();
    const plannerModel = await modelSelector.textContent();
    expect(plannerModel).toBeTruthy();
  });

  test("cost display changes when navigating to planner", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Create a conversation with some cost
    await page.click("#new-chat-btn");
    await page.fill("#message-input", "Hello");
    await page.click("#send-btn");
    await page.waitForSelector(".message.assistant");

    // The chat's cost is in its More menu (it loads after the reply)
    await expect(async () => {
      await page.click(".chat-header-more");
      const cost = page.locator(".action-sheet-note");
      const shown = await cost.isVisible();
      await page.keyboard.press("Escape");
      expect(shown).toBe(true);
    }).toPass();

    // Navigate to planner
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();

    // Wait for planner to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // The planner's own menu: nothing of the previous chat can leak in
    await page.click(".chat-header-more");
    await expect(page.locator(".action-sheet")).toContainText("Refresh planner");
    await expect(page.locator(".action-sheet-note")).toHaveCount(0);
  });

  test("model selector updates when switching from conversation to planner", async ({ page }) => {
    await page.goto("/");
    await appReady(page);

    // Create a conversation with non-default model
    await page.click("#new-chat-btn");

    // Change to the Advanced slot
    await page.click("#model-selector-btn");
    await page.click('[data-model-id="advanced"]');

    // Verify model changed
    const modelSelector = page.locator("#current-model-name");
    await expect(modelSelector).toContainText("Advanced");

    // Send a message to persist the conversation
    await page.fill("#message-input", "Test");
    await page.click("#send-btn");
    await page.waitForSelector(".message.assistant");

    // Navigate to planner
    const plannerEntry = page.locator(".planner-entry");
    await plannerEntry.click();

    // Wait for planner to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Model selector should show the planner's model (Fast), not Advanced
    await expect(modelSelector).toContainText("Fast");
  });

  test("New Chat during the planner load is not overwritten by the planner", async ({ page }) => {
    // The planner's loading placeholder already carries #planner-dashboard,
    // so a click can land mid-load; the load must not render over the new chat
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/planner/conversation", async (route) => {
      await held;
      await route.continue();
    });

    await page.goto("/#/planner");
    await expect(page.locator("#planner-dashboard .loading-line")).toBeVisible();
    await page.click("#new-chat-btn");
    await expect(page.locator(".welcome-message")).toBeVisible();

    release();
    await page.waitForResponse("**/api/planner/conversation");
    await page.waitForTimeout(500); // a span for a wrong dashboard render to show (none must)
    await expect(page.locator("#planner-dashboard")).toHaveCount(0);
    await expect(page.locator(".welcome-message")).toBeVisible();
  });

  test("UI state is properly reset when leaving planner", async ({ page }) => {
    await page.goto("/#/planner");

    // Wait for planner to load
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Navigate away from planner by clicking "New Chat"
    await page.click("#new-chat-btn");

    // Should show welcome message
    await expect(page.locator(".welcome-message")).toBeVisible();

    // No chat yet, so no chat menu either
    await expect(page.locator(".chat-header-more")).toHaveCount(0);

    // Model selector should show default model
    const modelSelector = page.locator("#current-model-name");
    await expect(modelSelector).toBeVisible();
  });
});

test.describe("Planner - Calendar Labels", () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
  });

  test("shows calendar labels on non-primary calendar events", async ({ page }) => {
    // Enable planner first
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });

    // Use current date to avoid past date filtering issues
    const today = new Date().toISOString().split("T")[0];

    // Set dashboard with events from multiple calendars
    await page.request.post("/test/set-planner-dashboard", {
      data: {
        dashboard: {
          days: [
            {
              date: today,
              day_name: "Today",
              events: [
                {
                  id: "1",
                  summary: "Primary Calendar Event",
                  start: `${today}T10:00:00Z`,
                  end: `${today}T11:00:00Z`,
                  is_all_day: false,
                  calendar_id: "primary",
                  calendar_summary: "My Calendar",
                },
                {
                  id: "2",
                  summary: "Work Calendar Event",
                  start: `${today}T14:00:00Z`,
                  end: `${today}T15:00:00Z`,
                  is_all_day: false,
                  calendar_id: "work@example.com",
                  calendar_summary: "Work Calendar",
                },
                {
                  id: "3",
                  summary: "Family Calendar Event",
                  start: `${today}T16:00:00Z`,
                  end: `${today}T17:00:00Z`,
                  is_all_day: false,
                  calendar_id: "family@example.com",
                  calendar_summary: "Family",
                },
              ],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: null,
          calendar_error: null,
          server_time: `${today}T00:00:00Z`,
        },
      },
    });

    await page.goto("/#/planner");
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Wait for dashboard to load events
    await page.waitForLoadState("networkidle");

    // Get all event items
    const events = page.locator(".planner-item-event");
    await expect(events).toHaveCount(3, { timeout: 10000 });

    // Primary calendar event should NOT have a calendar label
    const primaryEvent = events.first();
    await expect(primaryEvent).toContainText("Primary Calendar Event");
    await expect(primaryEvent.locator(".planner-item-source")).not.toBeVisible();

    // Work calendar event should have a calendar label
    const workEvent = events.nth(1);
    await expect(workEvent).toContainText("Work Calendar Event");
    const workLabel = workEvent.locator(".planner-item-source");
    await expect(workLabel).toBeVisible();
    await expect(workLabel).toContainText("Work Calendar");

    // Family calendar event should have a calendar label
    const familyEvent = events.nth(2);
    await expect(familyEvent).toContainText("Family Calendar Event");
    const familyLabel = familyEvent.locator(".planner-item-source");
    await expect(familyLabel).toBeVisible();
    await expect(familyLabel).toContainText("Family");
  });

  test("primary calendar events have no label", async ({ page }) => {
    // Enable planner first
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });

    // Use current date to avoid past date filtering issues
    const today = new Date().toISOString().split("T")[0];

    // Set dashboard with only primary calendar events
    await page.request.post("/test/set-planner-dashboard", {
      data: {
        dashboard: {
          days: [
            {
              date: today,
              day_name: "Today",
              events: [
                {
                  id: "1",
                  summary: "Event 1",
                  start: `${today}T10:00:00Z`,
                  end: `${today}T11:00:00Z`,
                  is_all_day: false,
                  calendar_id: "primary",
                  calendar_summary: "My Calendar",
                },
                {
                  id: "2",
                  summary: "Event 2",
                  start: `${today}T14:00:00Z`,
                  end: `${today}T15:00:00Z`,
                  is_all_day: false,
                  calendar_id: "primary",
                  calendar_summary: "My Calendar",
                },
              ],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: null,
          calendar_error: null,
          server_time: `${today}T00:00:00Z`,
        },
      },
    });

    await page.goto("/#/planner");
    await expect(page.locator("#planner-dashboard")).toBeVisible();

    // Wait for dashboard to load events
    await page.waitForLoadState("networkidle");

    // None of the events should have calendar labels
    const calendarLabels = page.locator(".planner-item-source");
    await expect(calendarLabels).toHaveCount(0);
  });
});

test.describe("Planner - Time for tasks and shared events", () => {
  const day = (offset: number): string =>
    new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv");
  const shared = {
    id: "shared-1",
    summary: "Parents evening",
    start: `${day(1)}T17:30:00`,
    end: `${day(1)}T19:00:00`,
    is_all_day: false,
    calendar_id: "family@example.com",
    calendar_summary: "Family",
    members: [
      { id: "u1", name: "Eva" },
      { id: "u2", name: "Petr" },
    ],
    owner_ids: [],
    takes_my_time: true,
  };

  test.beforeEach(async ({ page }) => {
    await page.request.post("/test/set-planner-integrations", {
      data: { todoist: true, calendar: true },
    });
    await page.request.post("/test/set-planner-dashboard", {
      data: {
        dashboard: {
          days: [
            { date: day(0), day_name: "Today", events: [], tasks: [] },
            {
              date: day(1),
              day_name: "Tomorrow",
              events: [shared],
              tasks: [
                {
                  id: "t1",
                  content: "Finish the newsletter",
                  priority: 1,
                  due_date: `${day(1)}T16:00:00`,
                },
              ],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: new Date().toISOString(),
        },
      },
    });
    await page.goto("/#/planner");
    await expect(page.locator("#planner-dashboard")).toContainText("Due 16:00");
  });

  test("Plan asks the planner chat for time for that task", async ({ page }) => {
    await page.getByRole("button", { name: "Find time for Finish the newsletter" }).click();
    await expect(page.locator(".message.user").last()).toContainText(
      "Find time for “Finish the newsletter”",
    );
  });

  test("Plan tomorrow asks for the whole day", async ({ page }) => {
    await page.getByRole("button", { name: "Plan tomorrow" }).click();
    await expect(page.locator(".message.user").last()).toContainText("Plan tomorrow");
  });

  test("a shared event is handed to one person", async ({ page }) => {
    let saved: unknown;
    await page.route("**/api/planner/event-owner", async (route) => {
      saved = route.request().postDataJSON();
      await route.fulfill({ status: 204 });
    });
    const owner = page.locator(".planner-item-owner");
    await expect(owner).toHaveText("Everyone");
    await owner.click();
    await page.getByRole("menuitem", { name: "Petr", exact: true }).click();
    await expect(owner).toHaveText("Petr");
    expect(saved).toEqual({
      calendar_id: "family@example.com",
      event_id: "shared-1",
      owner_ids: ["u2"],
      usual: false,
    });
  });

  test("a calendar one can only view says so, and nothing changes", async ({ page }) => {
    await page.route("**/api/planner/event-owner", (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: {
            code: "CONFLICT",
            message: "You can only view this calendar, not change it.",
            retryable: false,
          },
        },
      }),
    );
    const owner = page.locator(".planner-item-owner");
    await owner.click();
    await page.getByRole("menuitem", { name: "Petr", exact: true }).click();
    await expect(
      page.locator(".toast", { hasText: "You can only view this calendar" }),
    ).toBeVisible();
    await expect(owner).toHaveText("Everyone");
  });
});
