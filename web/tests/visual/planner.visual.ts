/**
 * Visual regression tests for Planner feature
 */
import { test, expect, waitForSidebarSettled } from '../global-setup';
import type { Page } from '@playwright/test';
import { pageSettled } from '../e2e/waits';

test.describe('Visual: Planner Sidebar Entry', () => {
  test('planner entry default state', async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });

    await page.goto('/');
    await page.waitForSelector('.planner-entry');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('planner-entry-default.png');
  });

  test('planner entry hover state', async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });

    await page.goto('/');
    await page.waitForSelector('.planner-entry');
    await waitForSidebarSettled(page);

    await page.locator('.planner-entry').hover();
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('planner-entry-hover.png');
  });

  test('planner entry active state', async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-entry.active');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('planner-entry-active.png');
  });
});

test.describe('Visual: Planner Dashboard - Desktop', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });
  });

  test('dashboard full layout with multiple days', async ({ page }) => {
    // Set comprehensive dashboard data
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Team Standup',
                  start: '2024-12-25T09:00:00',
                  end: '2024-12-25T09:30:00',
                  is_all_day: false,
                  location: 'Conference Room A',
                },
                {
                  id: 'event-2',
                  summary: 'Client Meeting',
                  start: '2024-12-25T14:00:00',
                  end: '2024-12-25T15:30:00',
                  is_all_day: false,
                  location: 'Zoom',
                },
              ],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Review pull requests',
                  priority: 3,
                  project_name: 'Development',
                },
                {
                  id: 'task-2',
                  content: 'Update documentation',
                  priority: 2,
                  project_name: 'Development',
                },
              ],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [
                {
                  id: 'event-3',
                  summary: 'Project Review',
                  start: '2024-12-26T10:00:00',
                  end: '2024-12-26T11:00:00',
                  is_all_day: false,
                },
              ],
              tasks: [
                {
                  id: 'task-3',
                  content: 'Prepare presentation',
                  priority: 4,
                  project_name: 'Marketing',
                },
              ],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [
                {
                  id: 'task-4',
                  content: 'Code review',
                  priority: 2,
                  project_name: 'Development',
                },
              ],
            },
            {
              date: '2024-12-28',
              day_name: 'Saturday',
              events: [
                {
                  id: 'event-4',
                  summary: 'Weekend Hiking Trip',
                  is_all_day: true,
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
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('#planner-dashboard');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('dashboard-full.png');
  });

  test('dashboard with overdue tasks', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Regular task for today',
                  priority: 2,
                  project_name: 'Work',
                },
              ],
            },
          ],
          overdue_tasks: [
            {
              id: 'overdue-1',
              content: 'Critical bug fix',
              priority: 4,
              project_name: 'Production',
              due_string: 'Dec 20',
            },
            {
              id: 'overdue-2',
              content: 'Submit expense report',
              priority: 3,
              project_name: 'Admin',
              due_string: 'Dec 22',
            },
          ],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: null,
          calendar_error: null,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-item-task');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('dashboard-overdue.png');
  });

  test('dashboard error states', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: 'Failed to fetch tasks: Token expired',
          calendar_error: 'API rate limit exceeded',
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.error-line');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('dashboard-errors.png');
  });

  test('dashboard empty state', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          todoist_error: null,
          calendar_error: null,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.dashboard-empty');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('dashboard-empty.png');
  });

  test('week section collapsed', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [{ id: 'task-1', content: 'Today task', priority: 2 }],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [{ id: 'task-2', content: 'Tomorrow task', priority: 2 }],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [{ id: 'task-3', content: 'Friday task', priority: 2 }],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.dashboard-later');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('week-collapsed.png');
  });

  test('week section expanded', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [{ id: 'task-1', content: 'Today task', priority: 2 }],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [{ id: 'task-2', content: 'Tomorrow task', priority: 2 }],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [{ id: 'task-3', content: 'Friday task', priority: 2 }],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.dashboard-later');

    // Click to expand
    await page.locator('.dashboard-later > summary').click();
    await page.waitForTimeout(400); // Wait for expand animation

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('week-expanded.png');
  });

  test('planner item hover state', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Team Standup',
                  start: '2024-12-25T09:00:00',
                  end: '2024-12-25T09:30:00',
                  is_all_day: false,
                },
                {
                  id: 'event-2',
                  summary: 'Client Presentation',
                  start: '2024-12-25T14:00:00',
                  end: '2024-12-25T15:30:00',
                  is_all_day: false,
                  location: 'Conference Room B',
                },
              ],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Review pull requests',
                  priority: 3,
                  project_name: 'Development',
                },
                {
                  id: 'task-2',
                  content: 'Update documentation',
                  priority: 2,
                  project_name: 'Development',
                },
              ],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [
                {
                  id: 'event-3',
                  summary: 'Project Planning Session',
                  start: '2024-12-26T10:00:00',
                  end: '2024-12-26T11:30:00',
                  is_all_day: false,
                },
              ],
              tasks: [
                {
                  id: 'task-3',
                  content: 'Prepare Q1 budget',
                  priority: 4,
                  project_name: 'Finance',
                },
              ],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [
                {
                  id: 'task-4',
                  content: 'Code review for feature-x',
                  priority: 2,
                  project_name: 'Development',
                },
                {
                  id: 'task-5',
                  content: 'Team retrospective prep',
                  priority: 1,
                  project_name: 'Management',
                },
              ],
            },
            {
              date: '2024-12-28',
              day_name: 'Saturday',
              events: [
                {
                  id: 'event-4',
                  summary: 'Family Brunch',
                  is_all_day: true,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-29',
              day_name: 'Sunday',
              events: [],
              tasks: [
                {
                  id: 'task-6',
                  content: 'Weekly meal prep',
                  priority: 1,
                  project_name: 'Personal',
                },
              ],
            },
            {
              date: '2024-12-30',
              day_name: 'Monday',
              events: [
                {
                  id: 'event-5',
                  summary: 'Year-end Review Meeting',
                  start: '2024-12-30T13:00:00',
                  end: '2024-12-30T14:00:00',
                  is_all_day: false,
                },
              ],
              tasks: [
                {
                  id: 'task-7',
                  content: 'Submit expense reports',
                  priority: 3,
                  project_name: 'Admin',
                },
              ],
            },
            {
              date: '2024-12-31',
              day_name: 'Tuesday',
              events: [
                {
                  id: 'event-6',
                  summary: 'New Year\'s Eve Party',
                  start: '2024-12-31T20:00:00',
                  is_all_day: false,
                  location: 'Downtown',
                },
              ],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-item');

    await page.locator('.planner-item:visible').first().hover();
    await pageSettled(page);

    await expect(page.locator('.dashboard-day').first()).toHaveScreenshot('item-hover.png');
  });

  test('priority indicators P2, P3, P4', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Low priority task (P1)',
                  priority: 1,
                  project_name: 'Work',
                },
                {
                  id: 'task-2',
                  content: 'Medium priority task (P2)',
                  priority: 2,
                  project_name: 'Work',
                },
                {
                  id: 'task-3',
                  content: 'High priority task (P3)',
                  priority: 3,
                  project_name: 'Work',
                },
                {
                  id: 'task-4',
                  content: 'Urgent task (P4)',
                  priority: 4,
                  project_name: 'Work',
                },
              ],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [
                {
                  id: 'task-5',
                  content: 'Review marketing materials',
                  priority: 2,
                  project_name: 'Marketing',
                },
              ],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [
                {
                  id: 'task-6',
                  content: 'Plan sprint goals',
                  priority: 3,
                  project_name: 'Development',
                },
              ],
            },
            {
              date: '2024-12-28',
              day_name: 'Saturday',
              events: [],
              tasks: [
                {
                  id: 'task-7',
                  content: 'Grocery shopping',
                  priority: 1,
                  project_name: 'Personal',
                },
              ],
            },
            {
              date: '2024-12-29',
              day_name: 'Sunday',
              events: [],
              tasks: [
                {
                  id: 'task-8',
                  content: 'Prepare weekly report',
                  priority: 2,
                  project_name: 'Work',
                },
              ],
            },
            {
              date: '2024-12-30',
              day_name: 'Monday',
              events: [],
              tasks: [
                {
                  id: 'task-9',
                  content: 'Security audit follow-up',
                  priority: 4,
                  project_name: 'DevOps',
                },
              ],
            },
            {
              date: '2024-12-31',
              day_name: 'Tuesday',
              events: [],
              tasks: [
                {
                  id: 'task-10',
                  content: 'Year-end documentation',
                  priority: 3,
                  project_name: 'Admin',
                },
              ],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: false,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-item');
    await pageSettled(page);

    await expect(page.locator('.dashboard-day').first()).toHaveScreenshot('priority-indicators.png');
  });

  test('all-day event styling', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Christmas Holiday',
                  is_all_day: true,
                },
                {
                  id: 'event-2',
                  summary: 'Lunch with Family',
                  start: '2024-12-25T12:00:00',
                  end: '2024-12-25T13:30:00',
                  is_all_day: false,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [
                {
                  id: 'event-3',
                  summary: 'Boxing Day Sales',
                  is_all_day: true,
                },
                {
                  id: 'event-4',
                  summary: 'Coffee with Sarah',
                  start: '2024-12-26T10:00:00',
                  end: '2024-12-26T11:00:00',
                  is_all_day: false,
                  location: 'Starbucks',
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [
                {
                  id: 'event-5',
                  summary: 'Team Lunch',
                  start: '2024-12-27T12:30:00',
                  end: '2024-12-27T14:00:00',
                  is_all_day: false,
                  location: 'Italian Restaurant',
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-28',
              day_name: 'Saturday',
              events: [
                {
                  id: 'event-6',
                  summary: 'Weekend Getaway',
                  is_all_day: true,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-29',
              day_name: 'Sunday',
              events: [
                {
                  id: 'event-7',
                  summary: 'Weekend Getaway (Day 2)',
                  is_all_day: true,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-30',
              day_name: 'Monday',
              events: [
                {
                  id: 'event-8',
                  summary: 'Back to Work - Team Sync',
                  start: '2024-12-30T09:00:00',
                  end: '2024-12-30T10:00:00',
                  is_all_day: false,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-31',
              day_name: 'Tuesday',
              events: [
                {
                  id: 'event-9',
                  summary: 'New Year\'s Eve',
                  is_all_day: true,
                },
                {
                  id: 'event-10',
                  summary: 'NYE Party',
                  start: '2024-12-31T21:00:00',
                  is_all_day: false,
                  location: 'Downtown',
                },
              ],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: false,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-item-event');
    await pageSettled(page);

    await expect(page.locator('.dashboard-day').first()).toHaveScreenshot('all-day-event.png');
  });

  // The header's width follows the date line's text, so a masked but real
  // current date still changes the screenshot size from day to day. Pin
  // server_time so these three header shots are deterministic.
  async function setFixedDateDashboard(page: Page): Promise<void> {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });
  }

  test('top bar and its menu', async ({ page }) => {
    await setFixedDateDashboard(page);
    await page.goto('/#/planner');
    await page.waitForSelector('.planner-chat-divider');
    await pageSettled(page);

    await expect(page.locator('#chat-header')).toHaveScreenshot('planner-bar.png');
    await page.click('.chat-header-more');
    await pageSettled(page);
    await expect(page.locator('.action-sheet')).toHaveScreenshot('planner-menu.png');
  });
});

test.describe('Visual: Planner Dashboard - Mobile', () => {
  test.use({ viewport: { width: 375, height: 667 } }); // iPhone SE

  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });
  });

  test('mobile dashboard layout', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Morning Meeting',
                  start: '2024-12-25T09:00:00',
                  end: '2024-12-25T10:00:00',
                  is_all_day: false,
                  location: 'Conference Room',
                },
              ],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Review code',
                  priority: 3,
                  project_name: 'Development',
                },
              ],
            },
          ],
          overdue_tasks: [
            {
              id: 'overdue-1',
              content: 'Urgent task',
              priority: 4,
              project_name: 'Work',
              due_string: 'Dec 20',
            },
          ],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('#planner-dashboard');
    // Deterministic data-render wait: the previous fixed 500ms flaked under
    // full-suite load when the seeded events/tasks rendered late (T1)
    await expect(page.locator('#planner-dashboard')).toContainText('Morning Meeting');
    await expect(page.locator('#planner-dashboard')).toContainText('Urgent task');

    // Small tolerance: webkit antialiasing jitters a handful of pixels
    // between runs on this full-page shot
    await expect(page).toHaveScreenshot('mobile-dashboard.png', {
      fullPage: true,
      maxDiffPixels: 64,
    });
  });

  test('mobile action buttons layout', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.planner-chat-divider');
    await pageSettled(page);

    await expect(page.locator('#chat-header')).toHaveScreenshot('mobile-buttons.png');
  });
});

test.describe('Visual: Planner Integration States', () => {
  test('only todoist connected', async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: false },
    });

    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [],
              tasks: [
                {
                  id: 'task-1',
                  content: 'Todoist task',
                  priority: 2,
                  project_name: 'Work',
                },
              ],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: false,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('#planner-dashboard');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('todoist-only.png');
  });

  test('only calendar connected', async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: false, calendar: true },
    });

    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Calendar event',
                  start: '2024-12-25T10:00:00',
                  is_all_day: false,
                },
              ],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: false,
          calendar_connected: true,
          server_time: '2024-12-25T10:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('#planner-dashboard');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('calendar-only.png');
  });
});

test.describe('Visual: Health Summary Strip', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });
  });

  test('health summary with all values', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                {
                  id: 'event-1',
                  summary: 'Morning Meeting',
                  start: '2024-12-25T09:00:00',
                  end: '2024-12-25T10:00:00',
                  is_all_day: false,
                },
              ],
              tasks: [],
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: true,
          weather_connected: false,
          health_summary: {
            training_readiness: { score: 85, level: 'HIGH' },
            sleep: { duration_hours: 7.5, quality: 'GOOD' },
            resting_hr: 52,
            body_battery: 78,
            stress_avg: 28,
            steps_today: 8432,
            recent_activities: [],
          },
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.locator('.dashboard-health > summary').click();
    await pageSettled(page);

    await expect(page.locator('.dashboard-health')).toHaveScreenshot('health-summary-full.png');
  });

  test('health summary with partial values', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            { date: '2024-12-25', day_name: 'Today', events: [], tasks: [] },
            { date: '2024-12-26', day_name: 'Tomorrow', events: [], tasks: [] },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: true,
          weather_connected: false,
          health_summary: {
            training_readiness: null,
            sleep: { duration_hours: 6.2, quality: 'FAIR' },
            resting_hr: 58,
            body_battery: null,
            stress_avg: 42,
            steps_today: null,
            recent_activities: [],
          },
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.locator('.dashboard-health > summary').click();
    await pageSettled(page);

    await expect(page.locator('.dashboard-health')).toHaveScreenshot('health-summary-partial.png');
  });

  test('health summary hidden when garmin not connected', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            { date: '2024-12-25', day_name: 'Today', events: [], tasks: [] },
            { date: '2024-12-26', day_name: 'Tomorrow', events: [], tasks: [] },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: false,
          weather_connected: false,
          health_summary: null,
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    // Loaded (the loading state has no chat divider)
    await expect(page.locator('.planner-chat-divider')).toBeVisible();

    // Health strip should not be present
    const healthStrip = page.locator('.dashboard-health');
    await expect(healthStrip).toHaveCount(0);
  });

  test('health summary mobile wrap', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });

    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            { date: '2024-12-25', day_name: 'Today', events: [], tasks: [] },
            { date: '2024-12-26', day_name: 'Tomorrow', events: [], tasks: [] },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: true,
          weather_connected: false,
          health_summary: {
            training_readiness: { score: 100, level: 'PRIME' },
            sleep: { duration_hours: 7.9, quality: 'EXCELLENT' },
            resting_hr: 49,
            body_battery: 46,
            stress_avg: 34,
            steps_today: 3705,
            recent_activities: [],
          },
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.locator('.dashboard-health > summary').click();
    await pageSettled(page);

    await expect(page.locator('.dashboard-health')).toHaveScreenshot('health-summary-mobile.png');
  });
});

test.describe('Visual: Weather Badges', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });
  });

  test('weather badges on day headers', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                { id: 'event-1', summary: 'Meeting', start: '2024-12-25T10:00:00', end: '2024-12-25T11:00:00', is_all_day: false },
              ],
              tasks: [],
              weather: { temperature_high: 8, temperature_low: 2, precipitation: 0, symbol_code: 'clearsky_day', summary: '2-8°C' },
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [{ id: 'task-1', content: 'Task', priority: 2 }],
              weather: { temperature_high: 5, temperature_low: -1, precipitation: 3.2, symbol_code: 'rain', summary: '-1-5°C, 3.2mm rain' },
            },
            {
              date: '2024-12-27',
              day_name: 'Friday',
              events: [],
              tasks: [{ id: 'task-2', content: 'Friday task', priority: 1 }],
              weather: { temperature_high: -3, temperature_low: -8, precipitation: 5.0, symbol_code: 'snow', summary: '-8--3°C, 5mm snow' },
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: false,
          weather_connected: true,
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.weather-badge');
    await pageSettled(page);

    await expect(page.locator('#planner-dashboard')).toHaveScreenshot('weather-badges.png');
  });

  test('days without weather data', async ({ page }) => {
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [{ id: 'event-1', summary: 'Meeting', start: '2024-12-25T10:00:00', is_all_day: false }],
              tasks: [],
              weather: null,
            },
            {
              date: '2024-12-26',
              day_name: 'Tomorrow',
              events: [],
              tasks: [{ id: 'task-1', content: 'Task', priority: 2 }],
              weather: null,
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: false,
          weather_connected: false,
          server_time: '2024-12-25T08:00:00',
        },
      },
    });

    await page.goto('/#/planner');
    // Loaded (the loading state has no chat divider)
    await expect(page.locator('.planner-chat-divider')).toBeVisible();

    // No weather badges should be present
    const badges = page.locator('.weather-badge');
    await expect(badges).toHaveCount(0);
  });
});

test.describe('Visual: Time Indicator & Past Events', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: true },
    });
  });

  test('time indicator and dimmed past events', async ({ page }) => {
    // Use a fixed reference time so screenshots are deterministic
    const refNow = new Date('2024-12-25T14:00:00');
    const pastStart = new Date(refNow.getTime() - 3 * 3600000); // 3 hours ago = 11:00
    const pastEnd = new Date(refNow.getTime() - 2 * 3600000); // 2 hours ago = 12:00
    const futureStart = new Date(refNow.getTime() + 1 * 3600000); // 1 hour from now = 15:00
    const futureEnd = new Date(refNow.getTime() + 2 * 3600000); // 2 hours from now = 16:00
    const todayStr = refNow.toISOString().split('T')[0];

    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: todayStr,
              day_name: 'Today',
              events: [
                { id: 'event-past', summary: 'Past Meeting', start: pastStart.toISOString(), end: pastEnd.toISOString(), is_all_day: false },
                { id: 'event-future', summary: 'Upcoming Meeting', start: futureStart.toISOString(), end: futureEnd.toISOString(), is_all_day: false, location: 'Conference Room' },
              ],
              tasks: [{ id: 'task-1', content: 'Today task', priority: 3, project_name: 'Work' }],
            },
            {
              date: new Date(refNow.getTime() + 86400000).toISOString().split('T')[0],
              day_name: 'Tomorrow',
              events: [],
              tasks: [],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          garmin_connected: false,
          weather_connected: false,
          server_time: refNow.toISOString(),
        },
      },
    });

    await page.goto('/#/planner');
    await page.waitForSelector('.time-indicator');
    await pageSettled(page);

    await expect(page.locator('.dashboard-day').first()).toHaveScreenshot('time-indicator-past-events.png');
  });
});

test.describe('Visual: Planner - time for tasks and shared events', () => {
  const family = {
    is_all_day: false,
    calendar_id: 'family',
    calendar_summary: 'Family',
    members: [
      { id: 'u1', name: 'Eva' },
      { id: 'u2', name: 'Petr' },
    ],
  };

  test.beforeEach(async ({ page }) => {
    await page.request.post('/test/set-planner-integrations', { data: { todoist: true, calendar: true } });
    await page.request.post('/test/set-planner-dashboard', {
      data: {
        dashboard: {
          days: [
            {
              date: '2024-12-25',
              day_name: 'Today',
              events: [
                { ...family, id: 'e1', summary: 'Swimming', start: '2024-12-25T17:00:00', end: '2024-12-25T18:00:00', owner_ids: ['u1'] },
                { ...family, id: 'e2', summary: 'Parents evening', start: '2024-12-25T18:30:00', end: '2024-12-25T19:30:00', owner_ids: ['u2'], takes_my_time: false },
                { id: 'e3', summary: 'Finish the newsletter', start: '2024-12-25T20:00:00', end: '2024-12-25T21:00:00', is_all_day: false, calendar_id: 'primary', task_id: 't1' },
              ],
              tasks: [
                { id: 't1', content: 'Finish the newsletter', priority: 4, due_date: '2024-12-25T22:00:00' },
                { id: 't2', content: 'Pay the school trip', priority: 1, due_date: '2024-12-25', project_name: 'Family' },
              ],
            },
          ],
          overdue_tasks: [],
          todoist_connected: true,
          calendar_connected: true,
          server_time: '2024-12-25T16:00:00',
        },
      },
    });
  });

  for (const [name, size] of Object.entries({ desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } })) {
    test(`reserved time and owners, ${name}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto('/#/planner');
      await page.waitForSelector('#planner-dashboard .planner-item-owner');
      await pageSettled(page);
      await expect(page.locator('#planner-dashboard')).toHaveScreenshot(`planning-${name}.png`);
      await page.locator('.planner-item-owner').last().click();
      await pageSettled(page);
      await expect(page.locator('.action-sheet')).toHaveScreenshot(`event-owner-${name}.png`);
    });
  }

  for (const [name, size] of Object.entries({ desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } })) {
    test(`reserved time that no longer fits, ${name}`, async ({ page }) => {
      const at = (id: string, summary: string, start: string, end: string, more: object = {}): object => ({
        id, summary, start: `2024-12-25T${start}:00`, end: `2024-12-25T${end}:00`, is_all_day: false, calendar_id: 'primary', ...more,
      });
      await page.request.post('/test/set-planner-dashboard', {
        data: {
          dashboard: {
            days: [
              {
                date: '2024-12-25',
                day_name: 'Today',
                events: [
                  at('e1', 'Client meeting', '17:00', '18:00'),
                  at('r1', 'Finish the newsletter', '17:30', '18:30', { task_id: 't1', needs_change: 'Overlaps Client meeting, 17:00–18:00' }),
                  at('r2', 'Choose photos for the website', '19:00', '20:00', { task_id: 't2' }),
                  at('r3', 'Pay the school trip', '20:30', '21:00', { task_id: 't3', needs_change: 'Task is done', task_done: true }),
                ],
                tasks: [
                  { id: 't1', content: 'Finish the newsletter', priority: 4, due_date: '2024-12-25T22:00:00' },
                  { id: 't2', content: 'Choose photos for the website', priority: 1, due_date: '2024-12-25' },
                ],
              },
            ],
            overdue_tasks: [],
            todoist_connected: true,
            calendar_connected: true,
            server_time: '2024-12-25T16:00:00',
          },
        },
      });
      await page.setViewportSize(size);
      await page.goto('/#/planner');
      await page.waitForSelector('.planner-item-misfit');
      await pageSettled(page);
      await expect(page.locator('#planner-dashboard')).toHaveScreenshot(`planning-misfit-${name}.png`);
    });
  }

  test("a proposed time being changed, and why it does not fit", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const row = (id: string, title: string, start: string, end: string): Record<string, string> => ({
      task_id: id, event_id: id, title, start: `2024-12-26T${start}:00+01:00`, end: `2024-12-26T${end}:00+01:00`,
    });
    await page.request.post('/test/seed-proposal', {
      data: {
        time_blocks: {
          details: {
            'Thu 26 Dec, 14:15–15:15': 'Finish the newsletter · due 16:00',
            'Thu 26 Dec, 16:30–17:15': 'Sort the photos · due 19:00',
          },
          blocks: [row('b1', 'Finish the newsletter', '14:15', '15:15'), row('b2', 'Sort the photos', '16:30', '17:15')],
        },
      },
    });
    await page.route('**/api/proposals/*/blocks/b2', (route) =>
      route.fulfill({
        status: 400,
        json: { error: { code: 'VALIDATION_ERROR', message: '“Sort the photos”: 17:30–18:15 overlaps “Swimming” (17:00–18:00).' } },
      })
    );
    await page.goto('/#/planner');
    const card = page.locator('.proposal-card');
    await card.getByRole('button', { name: 'Edit time for Sort the photos' }).click();
    await card.getByLabel('Start').fill('17:30');
    await card.getByRole('button', { name: 'Update' }).click();
    await expect(card.getByRole('alert')).toContainText('overlaps');
    await pageSettled(page);
    await expect(card).toHaveScreenshot('time-block-editor.png');
  });
});
