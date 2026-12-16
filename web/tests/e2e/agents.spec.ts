/**
 * Agents: the sidebar entry's badges, the page (what waits, the job rows, the
 * editor) and an agent's chat. The job list against real jobs: job-list.spec.ts.
 */
import { test, expect } from '../global-setup';
import { appReady } from './waits';

/** Seed the page (GET /api/jobs) from agent-shaped fixtures. */
async function seedAgents(page: import('@playwright/test').Page, data: {
  agents?: Array<{
    id: string;
    name: string;
    description?: string;
    schedule?: string;
    timezone?: string;
    enabled?: boolean;
    unread_count?: number;
    has_pending_approval?: boolean;
    last_run_at?: string;
    next_run_at?: string;
    created_at?: string;
    updated_at?: string;
  }>;
  pending_approvals?: Array<{
    id: string;
    agent_id: string;
    agent_name: string;
    tool_name: string;
    description: string;
    status?: string;
    created_at?: string;
  }>;
  total_unread?: number;
  agents_waiting?: number;
}) {
  // The job list (GET /api/jobs): each agent is its standing job
  const jobs = (data.agents || []).map((agent) => ({
    id: agent.id,
    kind: 'recurring',
    standing: true,
    area: 'agents',
    title: agent.name,
    conversation_id: `conv-${agent.id}`,
    conversation_title: `Agent: ${agent.name}`,
    when: agent.schedule ?? 'on demand',
    ends: 'until cancelled',
    status: agent.enabled === false ? 'paused' : 'active',
    paused_reason: agent.enabled === false ? 'disabled' : null,
    next_run_at: agent.next_run_at ?? null,
    system_type: null,
    editable: true,
    unread_count: agent.unread_count ?? 0,
    has_pending_approval: agent.has_pending_approval ?? false,
    cost_7d_display: null,
    runs_7d: 0,
    recent_runs: [],
  }));
  const overview = {
    jobs,
    // A run waiting on its card: the same proposal card as in the agent's chat
    pending_approvals: (data.pending_approvals || []).map((a) => ({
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
      conversation_id: `conv-${a.agent_id}`,
      created_at: a.created_at ?? new Date().toISOString(),
    })),
    stats: { days: 7, total_runs: 0, total_completed: 0, total_failed: 0, total_cost_display: '' },
    total_unread: data.total_unread || 0,
    jobs_waiting: data.agents_waiting || 0,
    jobs_with_errors: 0,
  };
  await page.request.post('/test/set-jobs-overview', { data: { overview } });
}

test.describe('Agents - Sidebar Entry', () => {
  test('shows agents entry in sidebar', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Agents entry should be visible
    const agentsEntry = page.locator('.agents-entry');
    await expect(agentsEntry).toBeVisible();
    await expect(agentsEntry).toContainText('Agents');
  });

  test('shows badge with total unread count', async ({ page }) => {
    // Set command center with unread messages
    await seedAgents(page, {
      agents: [
        {
          id: 'agent-1',
          name: 'Test Agent',
          enabled: true,
          unread_count: 5,
          has_pending_approval: false,
          timezone: 'UTC',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      total_unread: 5,
    });

    await page.goto('/');
    await appReady(page);

    // Badge should show unread count
    const badge = page.locator('.agents-entry .unread-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText('5');
  });

  test('shows waiting indicator when agents need approval', async ({ page }) => {
    // Set command center with pending approval
    await seedAgents(page, {
      agents: [
        {
          id: 'agent-1',
          name: 'Test Agent',
          enabled: true,
          unread_count: 0,
          has_pending_approval: true,
          timezone: 'UTC',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      agents_waiting: 1,
    });

    await page.goto('/');
    await appReady(page);

    // Waiting badge should show count
    const waitingBadge = page.locator('.agents-entry .waiting-badge');
    await expect(waitingBadge).toBeVisible();
    await expect(waitingBadge).toContainText('1');
  });
});

const CREATED = '2026-01-17T10:00:00Z';

function agent(id: string, name: string, extra: object = {}) {
  return { id, name, enabled: true, unread_count: 0, has_pending_approval: false, timezone: 'UTC', created_at: CREATED, updated_at: CREATED, ...extra };
}

const APPROVAL = {
  id: 'approval-1',
  agent_id: 'agent-1',
  agent_name: 'Test Agent',
  tool_name: 'todoist',
  description: 'Add task: Buy groceries',
  status: 'pending',
  created_at: CREATED,
};

test.describe('Agents - Page', () => {
  test('opens from the sidebar, with New agent in the top bar and no composer', async ({ page }) => {
    await seedAgents(page, { agents: [] });
    await page.goto('/');
    await appReady(page);

    await page.locator('.agents-entry').click();

    await expect(page).toHaveURL(/#\/agents$/);
    await expect(page.locator('.agents-empty')).toContainText('Nothing scheduled yet');
    await expect(page.locator('.chat-header-title')).toHaveText('Agents');
    await expect(page.locator('#chat-header').getByRole('button', { name: 'New agent' })).toBeVisible();
    await expect(page.locator('.input-area')).toHaveClass(/hidden/);
  });

  test('has one row per agent; a disabled one is paused, last, and offers Resume', async ({ page }) => {
    await seedAgents(page, {
      agents: [agent('agent-3', 'Paused', { enabled: false }), agent('agent-1', 'Daily Briefing', { unread_count: 2 }), agent('agent-2', 'Research')],
    });
    await page.goto('/#/agents');

    const rows = page.locator('.job-row');
    await expect(rows.locator('.job-name')).toHaveText([/Daily Briefing/, 'Research', 'Paused']);
    await expect(rows.first().locator('.job-unread')).toHaveText('2');
    await expect(rows.last().locator('.job-state')).toHaveText('Paused');
    await expect(rows.last().getByRole('button', { name: /^Resume/ })).toBeVisible();
  });

  test('asks for what waits above the jobs', async ({ page }) => {
    await seedAgents(page, {
      agents: [agent('agent-1', 'Test Agent', { has_pending_approval: true })],
      pending_approvals: [APPROVAL],
      agents_waiting: 1,
    });
    await page.goto('/#/agents');

    const request = page.locator('.agents-request');
    await expect(request).toContainText('Test Agent');
    await expect(request).toContainText('Add task: Buy groceries');
    await expect(request.getByRole('button', { name: 'Approve' })).toBeEnabled();
    await expect(request.getByRole('button', { name: 'Not now' })).toBeEnabled();
    // It waits for this answer, so it can't be run meanwhile
    await expect(page.locator('.job-row').getByRole('button', { name: /^Run now/ })).toHaveCount(0);
  });
});

test.describe('Agents - Editor', () => {
  test('a new agent: Cancel closes it, a missing name is asked for, a permission is saved', async ({ page }) => {
    await seedAgents(page, { agents: [] });
    await page.goto('/#/agents');
    const open = page.locator('#chat-header').getByRole('button', { name: 'New agent' });
    const editor = page.getByRole('dialog', { name: 'New agent' });

    await open.click();
    await expect(editor.getByLabel('Instructions')).toBeFocused();
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await expect(editor).toBeHidden();

    await open.click();
    await editor.getByRole('button', { name: 'Create agent' }).click();
    await expect(editor.getByLabel('Name')).toBeFocused();
    await expect(editor.getByText('Enter an agent name.')).toBeVisible();

    await editor.getByLabel('Name').fill('Coordinator');
    await editor.getByLabel('Other agents').selectOption('use');
    const createRequest = page.waitForRequest(
      (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/jobs'
    );
    await editor.getByRole('button', { name: 'Create agent' }).click();
    const body = (await createRequest).postDataJSON() as { grants: string[] | null };
    expect(body.grants).toContain('trigger_agent');
  });

  test('a schedule says when it runs next', async ({ page }) => {
    await seedAgents(page, { agents: [] });
    await page.goto('/#/agents');
    await page.locator('#chat-header').getByRole('button', { name: 'New agent' }).click();
    const editor = page.getByRole('dialog', { name: 'New agent' });

    await editor.getByRole('button', { name: 'Custom' }).click();
    await editor.locator('#agent-custom-schedule').fill('every Friday at 17:00');
    await expect(editor.locator('#agent-next-run')).toContainText(/Next run · Fri .*17:00/);
  });

  test('edits an agent from its menu', async ({ page }) => {
    await seedAgents(page, { agents: [agent('agent-1', 'Test Agent')] });
    await page.request.post('/test/set-job', {
      data: {
        id: 'agent-1',
        name: 'Test Agent',
        description: 'Test description',
        instructions: 'You are a helpful assistant.',
        grants: [],
        enabled: true,
        schedule: null,
        timezone: 'UTC',
        conversation_id: 'conv-1',
        created_at: CREATED,
        updated_at: CREATED,
      },
    });
    await page.goto('/#/agents');

    await page.locator('.job-row .job-more').click();
    await page.getByRole('menuitem', { name: 'Edit agent' }).click();

    const editor = page.getByRole('dialog', { name: 'Edit agent' });
    await expect(editor.getByLabel('Name')).toHaveValue('Test Agent');
    await expect(editor.getByLabel('Instructions')).toHaveValue('You are a helpful assistant.');
    await editor.locator('.agent-advanced > summary').click();
    await expect(editor.getByLabel('Description')).toHaveValue('Test description');
  });
});

test.describe('Agents - Deep Link Mark Viewed', () => {
  test('deep-linking to an agent conversation marks it viewed', async ({ page }) => {
    // Seed an agent (reuses the approval seed - it creates a full agent
    // conversation; the approval itself is irrelevant here)
    const seedResponse = await page.request.post('/test/seed-agent-with-approval', {
      data: { name: 'Briefing Agent' },
    });
    expect(seedResponse.ok()).toBe(true);
    const seedData = await seedResponse.json();
    const agentId = seedData.job_id;
    const conversationId = seedData.conversation_id;

    // Simulate a push-notification tap: cold open directly on the
    // conversation hash (routes through loadDeepLinkedConversation,
    // NOT selectConversation)
    const markViewedRequest = page.waitForRequest(
      (req) => req.url().includes(`/api/jobs/${agentId}/viewed`) && req.method() === 'POST',
      { timeout: 10000 }
    );
    await page.goto(`/#/conversations/${conversationId}`);
    await page.waitForSelector('.message', { timeout: 10000 });

    // The server-side last_viewed_at reset is what clears the unread badge
    // on OTHER devices - it must fire on this path too
    await markViewedRequest;
  });
});

test.describe('Agents - A run waiting on its card', () => {
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 375, height: 667 },
  ]) {
    test.describe(viewport.name, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });

      test.beforeEach(async ({ page }) => {
        const seed = await page.request.post('/test/seed-agent-with-approval', {
          data: { name: 'Card Agent', description: 'Add task: Buy groceries', tool_name: 'todoist' },
        });
        const { conversation_id: conversationId } = (await seed.json()) as { conversation_id: string };
        await page.goto(`/#/conversations/${conversationId}`);
        await appReady(page);
      });

      test('shows the card under the waiting message, and the chat stays open', async ({ page }) => {
        const card = page.locator('.proposal-card');
        await expect(card.locator('.proposal-card__summary')).toHaveText('Add task: Buy groceries');
        await expect(card.getByRole('button', { name: 'Approve' })).toBeVisible();
        // No lock any more: the user can talk to the agent while its run waits
        await expect(page.locator('#message-input')).toBeEnabled();
        await expect(page.locator('.approval-pending-overlay')).toHaveCount(0);
      });

      test('Not now on the card ends the run', async ({ page }) => {
        const card = page.locator('.proposal-card');
        await card.getByRole('button', { name: 'Not now' }).click();
        await expect(card).toHaveClass(/proposal-card--declined/);
      });

      test('typing ne answers the card with no reply of its own', async ({ page }) => {
        await page.locator('#message-input').fill('ne');
        await page.locator('#send-btn').click();

        await expect(page.locator('.proposal-card')).toHaveClass(/proposal-card--declined/, { timeout: 15_000 });
        await expect(page.locator('.message.assistant .message-content').filter({ hasText: /\S/ })).toHaveCount(1);
      });
    });
  }
});
