/**
 * The Agents page, its editor and the runs in an agent's chat
 */
import { test, expect, waitForSidebarSettled } from '../global-setup';
import { appReady, pageSettled } from '../e2e/waits';

interface AgentFixture {
  id: string;
  name: string;
  schedule?: string | null;
  enabled?: boolean;
  has_pending_approval?: boolean;
  unread_count?: number;
  next_run_at?: string | null;
  system_type?: string | null;
  // Agent fields the job list doesn't show (kept so the fixtures read as agents)
  [unused: string]: unknown;
}

interface AgentsFixture {
  agents?: AgentFixture[];
  pending_approvals?: Array<Record<string, unknown>>;
  recent_executions?: Array<{ agent_id: string; status: string; trigger_type: string; started_at: string; [unused: string]: unknown }>;
  total_unread?: number;
  agents_waiting?: number;
  stats?: { days: number; total_runs: number; total_completed: number; total_failed: number; total_cost_display: string };
}

/** Seed the job list (GET /api/jobs) from agent-shaped fixtures: each agent is its standing job. */
async function seedAgents(page: import('@playwright/test').Page, cc: AgentsFixture): Promise<void> {
  const jobs = (cc.agents ?? []).map((agent) => ({
    id: agent.id,
    kind: 'recurring',
    standing: true,
    area: 'agents',
    title: agent.name,
    conversation_id: `conv-${agent.id}`,
    conversation_title: `Agent: ${agent.name}`,
    when: agent.schedule ? 'every day at 09:00' : 'on demand',
    ends: 'until cancelled',
    status: agent.enabled === false ? 'paused' : 'active',
    paused_reason: agent.enabled === false ? 'disabled' : null,
    next_run_at: agent.next_run_at ?? null,
    system_type: agent.system_type ?? null,
    editable: !agent.system_type,
    unread_count: agent.unread_count ?? 0,
    has_pending_approval: agent.has_pending_approval ?? false,
    cost_7d_display: null,
    runs_7d: 0,
    recent_runs: (cc.recent_executions ?? [])
      .filter((run) => run.agent_id === agent.id)
      .map((run) => ({ status: run.status, trigger_type: run.trigger_type, started_at: run.started_at, error: run.status === 'failed' ? 'Garmin login expired' : null, cost_display: '0.04 Kč' })),
  }));
  const overview = {
    jobs,
    // A run waiting on its card: the same proposal card as in the agent's chat
    pending_approvals: (cc.pending_approvals ?? []).map((a) => ({
      id: a.id,
      kind: 'agent_action',
      summary: a.description,
      details: [{ label: 'Tool', value: a.tool_name }],
      options: [{ label: 'Approve', description: '' }],
      state: 'pending',
      chosen: null,
      result: null,
      job_id: a.agent_id,
      job_name: a.agent_name,
      conversation_id: `conv-${String(a.agent_id)}`,
      created_at: a.created_at ?? new Date().toISOString(),
    })),
    stats: cc.stats ?? { days: 7, total_runs: 0, total_completed: 0, total_failed: 0, total_cost_display: '' },
    total_unread: cc.total_unread ?? 0,
    jobs_waiting: cc.agents_waiting ?? 0,
    jobs_with_errors: 0,
  };
  await page.request.post('/test/set-jobs-overview', { data: { overview } });
}

test.describe('Visual: Agents Sidebar Entry', () => {
  test('agents entry default state', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.agents-entry');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('agents-entry-default.png');
  });

  test('agents entry hover state', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.agents-entry');
    await waitForSidebarSettled(page);

    await page.locator('.agents-entry').hover();
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('agents-entry-hover.png');
  });

  test('agents entry active state', async ({ page }) => {
    await page.goto('/#/agents');
    await page.waitForSelector('.agents-entry.active');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('agents-entry-active.png');
  });

  test('agents entry with badge', async ({ page }) => {
    await seedAgents(page, {
          pending_approvals: [],
          agents: [
            {
              id: 'agent-1',
              name: 'Daily Brief',
              schedule: '0 9 * * *',
              timezone: 'America/New_York',
              enabled: true,
              tool_permissions: ['web_search', 'todoist'],
              conversation_id: 'conv-1',
              has_pending_approval: false,
              unread_count: 3,
            },
          ],
          recent_executions: [],
          total_unread: 3,
          agents_waiting: 0,
    });

    await page.goto('/');
    await page.waitForSelector('.agents-entry');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('agents-entry-with-badge.png');
  });

  test('agents entry with waiting indicator', async ({ page }) => {
    await seedAgents(page, {
          pending_approvals: [
            {
              id: 'approval-1',
              agent_id: 'agent-1',
              agent_name: 'Research Agent',
              tool_name: 'todoist',
              tool_args: { operation: 'add_task', content: 'Test task' },
              description: 'Create Todoist task "Test task"',
              created_at: new Date().toISOString(),
            },
          ],
          agents: [
            {
              id: 'agent-1',
              name: 'Research Agent',
              schedule: '0 * * * *',
              timezone: 'UTC',
              enabled: true,
              tool_permissions: ['web_search', 'todoist'],
              conversation_id: 'conv-1',
              has_pending_approval: true,
              unread_count: 0,
            },
          ],
          recent_executions: [],
          total_unread: 0,
          agents_waiting: 1,
    });

    await page.goto('/');
    await page.waitForSelector('.agents-entry');
    await waitForSidebarSettled(page);
    await page.waitForTimeout(500); // Wait for animation

    await expect(page.locator('.sidebar')).toHaveScreenshot('agents-entry-with-waiting.png');
  });

  test('planner and agents side by side with badges', async ({ page }) => {
    // Todoist connected so the planner shows (the sidebar reads the flag
    // from /auth/me, which the E2E server answers from this fixture)
    await page.request.post('/test/set-planner-integrations', {
      data: { todoist: true, calendar: false },
    });

    // Set command center data with badges
    await seedAgents(page, {
          pending_approvals: [
            {
              id: 'approval-1',
              agent_id: 'agent-1',
              agent_name: 'Test Agent',
              tool_name: 'todoist',
              tool_args: { operation: 'add_task', content: 'Test' },
              description: 'Create task',
              created_at: new Date().toISOString(),
            },
          ],
          agents: [
            {
              id: 'agent-1',
              name: 'Test Agent',
              schedule: '0 9 * * *',
              timezone: 'UTC',
              enabled: true,
              tool_permissions: ['todoist'],
              conversation_id: 'conv-1',
              has_pending_approval: true,
              unread_count: 5,
            },
          ],
          recent_executions: [],
          total_unread: 5,
          agents_waiting: 1,
    });

    await page.goto('/');
    await page.waitForSelector('.planner-entry');
    await waitForSidebarSettled(page);
    await page.waitForSelector('.agents-entry');
    await waitForSidebarSettled(page);
    await pageSettled(page);

    await expect(page.locator('.sidebar')).toHaveScreenshot('sidebar-nav-row-with-badges.png');
  });
});

// Days long past, so every label is a date and not "Yesterday"
const PAGE: AgentsFixture = {
  pending_approvals: [
    {
      id: 'approval-1',
      agent_id: 'agent-2',
      agent_name: 'Meal planner',
      tool_name: 'Todoist',
      description: 'Add 14 items to the Todoist list “Groceries”',
      created_at: '2026-01-17T09:00:00Z',
    },
  ],
  agents: [
    { id: 'agent-1', name: 'Daily briefing', schedule: '0 9 * * *', next_run_at: '2027-01-18T08:00:00Z', unread_count: 2 },
    { id: 'agent-2', name: 'Meal planner', schedule: '0 9 * * *', next_run_at: '2027-01-18T08:00:00Z', has_pending_approval: true },
    { id: 'agent-3', name: 'Social monitor', schedule: null, enabled: false },
  ],
  recent_executions: [
    { agent_id: 'agent-1', status: 'failed', trigger_type: 'scheduled', started_at: '2026-01-17T08:00:00Z' },
    { agent_id: 'agent-1', status: 'completed', trigger_type: 'manual', started_at: '2026-01-16T08:00:00Z' },
  ],
  stats: { days: 7, total_runs: 12, total_completed: 11, total_failed: 1, total_cost_display: '0.40 Kč' },
  total_unread: 2,
  agents_waiting: 1,
};

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 900 }],
  ['mobile', { width: 375, height: 900 }],
] as const) {
  test.describe(`Visual: Agents page (${name})`, () => {
    test.use({ viewport });
    // The fixtures' dates are in 2026: in another year they would show theirs
    test.beforeEach(({ page }) => page.clock.setFixedTime(new Date('2026-12-16T10:00:00')));

    test('nothing scheduled', async ({ page }) => {
      await page.goto('/#/agents');
      await page.waitForSelector('.agents-empty');
      await pageSettled(page);
      await expect(page.locator('.main')).toHaveScreenshot(`agents-empty-${name}.png`);
    });

    test('what waits, the jobs and their runs', async ({ page }) => {
      await seedAgents(page, PAGE);
      await page.goto('/#/agents');
      const runs = page.locator('.job-row').first().locator('.job-runs');
      // A click while the list is being replaced lands on the old row
      await runs.waitFor();
      await page.waitForLoadState('networkidle');
      await pageSettled(page);
      await runs.locator('summary').click();
      await expect(runs).toHaveAttribute('open', '');
      await page.mouse.move(0, 0);
      await pageSettled(page);
      await expect(page.locator('.main')).toHaveScreenshot(`agents-page-${name}.png`);
    });

    test('the editor', async ({ page }) => {
      await page.route('**/api/jobs/agent-1', (route) =>
        route.fulfill({
          json: {
            id: 'agent-1',
            name: 'Daily briefing',
            description: null,
            instructions: 'Sum up my day: what is in the calendar, what is due, and the weather.',
            schedule: null,
            timezone: 'Europe/Prague',
            enabled: true,
            grants: ['todoist', 'todoist:write', 'google_calendar'],
            model: null,
            conversation_id: 'conv-agent-1',
            fresh_context: true,
          },
        })
      );
      await seedAgents(page, PAGE);
      await page.goto('/#/agents');
      await page.locator('.job-row').first().locator('.job-more').click();
      await page.getByRole('menuitem', { name: 'Edit agent' }).click();
      await page.waitForSelector('.agent-form');
      await pageSettled(page);
      await expect(page.locator('#agent-editor .info-popup-content')).toHaveScreenshot(`agent-editor-${name}.png`);
    });
  });
}

test.describe('Visual: Agent Trigger Messages', () => {
  // The fixtures' dates are in 2026: in another year they would show theirs
  test.beforeEach(({ page }) => page.clock.setFixedTime(new Date('2026-12-16T10:00:00')));

  test('manual trigger message', async ({ page }) => {
    // Seed a conversation with a trigger message
    await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Agent: Daily Briefing',
            messages: [
              {
                role: 'user',
                content: '[Manual trigger at 2026-01-15 09:00 UTC]',
              },
              {
                role: 'assistant',
                content: 'Good morning! Here is your daily briefing...',
              },
            ],
          },
        ],
      },
    });

    await page.goto('/');
    await appReady(page);

    // Click on the seeded conversation
    const convItem = page.locator('.conversation-item').first();
    await convItem.click();
    await page.waitForSelector('.message.trigger-message');
    await pageSettled(page);

    await expect(page.locator('#messages')).toHaveScreenshot('trigger-message-manual.png');
  });

  test('scheduled trigger message', async ({ page }) => {
    // Seed a conversation with a scheduled trigger message
    await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Agent: Research Assistant',
            messages: [
              {
                role: 'user',
                content: '[Scheduled run at 2026-01-15 14:00 UTC]',
              },
              {
                role: 'assistant',
                content: 'I found some relevant articles for you...',
              },
            ],
          },
        ],
      },
    });

    await page.goto('/');
    await appReady(page);

    // Click on the seeded conversation
    const convItem = page.locator('.conversation-item').first();
    await convItem.click();
    await page.waitForSelector('.message.trigger-message');
    await pageSettled(page);

    await expect(page.locator('#messages')).toHaveScreenshot('trigger-message-scheduled.png');
  });

  test('agent chain trigger message', async ({ page }) => {
    // Seed a conversation with an agent chain trigger message
    await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Agent: Follow-up Agent',
            messages: [
              {
                role: 'user',
                content: '[Triggered by another agent at 2026-01-15 16:30 UTC]',
              },
              {
                role: 'assistant',
                content: 'Following up on the previous analysis...',
              },
            ],
          },
        ],
      },
    });

    await page.goto('/');
    await appReady(page);

    // Click on the seeded conversation
    const convItem = page.locator('.conversation-item').first();
    await convItem.click();
    await page.waitForSelector('.message.trigger-message');
    await pageSettled(page);

    await expect(page.locator('#messages')).toHaveScreenshot('trigger-message-agent-chain.png');
  });

  test('multiple trigger messages in conversation', async ({ page }) => {
    // Seed a conversation with multiple trigger messages
    await page.request.post('/test/seed', {
      data: {
        conversations: [
          {
            title: 'Agent: Daily Briefing',
            messages: [
              {
                role: 'user',
                content: '[Scheduled run at 2026-01-14 09:00 UTC]',
              },
              {
                role: 'assistant',
                content: 'Good morning! Here is yesterday\'s briefing.',
              },
              {
                role: 'user',
                content: '[Scheduled run at 2026-01-15 09:00 UTC]',
              },
              {
                role: 'assistant',
                content: 'Good morning! Here is today\'s briefing.',
              },
            ],
          },
        ],
      },
    });

    await page.goto('/');
    await appReady(page);

    // Click on the seeded conversation
    const convItem = page.locator('.conversation-item').first();
    await convItem.click();
    await page.waitForSelector('.message.trigger-message');
    await pageSettled(page);

    await expect(page.locator('#messages')).toHaveScreenshot('trigger-messages-multiple.png');
  });
});
