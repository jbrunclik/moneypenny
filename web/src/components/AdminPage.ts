/**
 * Admin tools (S12): an overview for the accounts in ADMIN_EMAILS - the
 * family's spend, the AI providers, and how the app is doing (agents, replies,
 * errors, system), folded until needed. Names and numbers only; the backend never sends conversation
 * titles or content.
 */
import { admin } from '../api/admin';
import type { AdminOverview } from '../types/api';
import { createElement } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { formatCalendarDay, formatDay, formatDayTime, monthSoFar } from '../utils/relative-time';
import { toMillis } from '../utils/timestamps';
import { createDeviceChecksFold } from './AdminDeviceChecks';
import { createModelProviderField } from './AdminModelProvider';
import { closeDialog, openDialog, type Dialog } from './Dialog';
import { createDisclosure } from './Disclosure';
import { createErrorLine, createLoadingLine, detailRows } from './PageParts';
import { ledger, moneyLead } from './money-parts';

const log = createLogger('components/AdminPage');

type Spend = AdminOverview['spend'];

const DIALOG_ID = 'admin-tools';
const TITLE = 'Admin tools';
const BYTES_PER_MB = 1024 * 1024;
const MS_PER_SECOND = 1000;

export interface AdminPageOptions {
  /** Start the device check runner (core; the dialog closes first) */
  onRunDeviceChecks?: () => void;
}

const FEATURE_LABELS: Record<string, string> = {
  chat: 'Chat',
  agents: 'Agents',
  planner: 'Planner',
  sports: 'Sports',
  language: 'Language',
  deleted: 'Deleted chats',
  side: 'Side calls',
};

/** side_costs features (src/services/side_costs.py) */
const SIDE_CALL_LABELS: Record<string, string> = {
  title: 'Titles',
  program_review: 'Program reviews',
  instructions_review: 'Instructions reviews',
  ai_assist: 'AI assist',
  compaction: 'Compaction',
  memory_review: 'Memory review',
  memory_defrag: 'Memory defrag',
  memory_summary: 'Memory summaries',
  embedding: 'Embeddings',
};

function seconds(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '-' : `${(ms / MS_PER_SECOND).toFixed(1)} s`;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / BYTES_PER_MB)} MB`;
}

/** A server instant in local time: "Today 14:02", "Mon 14 Dec 08:31". */
function dateTime(iso: string | null | undefined): string {
  const ms = iso ? toMillis(iso) : NaN;
  if (Number.isNaN(ms)) return '-';
  const { day, time } = formatDayTime(new Date(ms).toISOString());
  return `${day} ${time}`;
}

type Child = Node | string | null | false | undefined;

const el = createElement;

function section(title: string, body: Child[], note: HTMLElement | null = null): HTMLElement {
  return el('section', { class: 'settings-group admin-section' }, [
    el('div', { class: 'money-head' }, [el('h4', { class: 'settings-group-title' }, [title]), note]),
    ...body,
  ]);
}

/** A part looked at only when something is off: its state at the right of its fold. */
function fold(title: string, detail: string, body: Child[]): HTMLDetailsElement {
  const details = createDisclosure([title], body, { detail, className: 'admin-fold' });
  // Opened at the sheet's foot, it would grow out of sight: show its first row
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
    // Its first row, not the whole block: scroll only as far as that row needs
    const first = details.querySelector('.disclosure-body :is(li, tr)') ?? details.querySelector('.disclosure-body > *');
    first?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  });
  return details;
}

/**
 * The last 30 days as bars. A slider lies over them, so a tap, a drag or the
 * arrow keys read out any day; it starts on the latest.
 */
function spendChart(daily: Spend['daily']): HTMLElement {
  const max = Math.max(...daily.map((d) => d.amount.usd), 0);
  const bars = daily.map((day) => {
    const bar = el('span', { class: 'spend-bar' });
    bar.style.height = `${max > 0 ? Math.round((day.amount.usd / max) * 100) : 0}%`;
    return bar;
  });
  const date = el('span', { class: 'spend-date' });
  const amount = el('strong', { class: 'spend-amount' });
  const last = daily.length - 1;
  const input = el('input', {
    type: 'range',
    class: 'spend-input',
    min: '0',
    max: String(last),
    value: String(last),
    'aria-label': 'Day',
  });
  const read = (): void => {
    const index = Number(input.value);
    const day = daily[index];
    if (!day) return;
    bars.forEach((bar, i) => bar.classList.toggle('spend-bar-current', i === index));
    date.textContent = formatCalendarDay(day.date);
    amount.textContent = day.amount.formatted;
    input.setAttribute('aria-valuetext', `${date.textContent}: ${day.amount.formatted}`);
  };
  input.addEventListener('input', read);
  read();
  const first = daily[0];
  const end = daily[last];
  return el('div', { class: 'spend-chart' }, [
    el('div', { class: 'spend-readout' }, [date, amount]),
    el('div', { class: 'spend-plot' }, [...bars, input]),
    el('div', { class: 'spend-axis' }, [
      el('span', {}, [first ? formatDay(first.date) : '']),
      el('span', {}, [end ? formatDay(end.date) : '']),
    ]),
  ]);
}

function shares(title: string, list: Spend['by_feature'], labels: Record<string, string>): HTMLElement {
  return el('div', { class: 'admin-shares' }, [
    el('h5', {}, [title]),
    el(
      'ul',
      {},
      list.map((s) => el('li', {}, [el('span', {}, [labels[s.name] ?? s.name]), el('span', {}, [s.amount.formatted])]))
    ),
  ]);
}

function sideCalls(list: Spend['side_calls']): HTMLElement[] {
  if (list.length === 0) return [];
  const items = list.map((c) =>
    el('li', {}, [
      el('span', {}, [SIDE_CALL_LABELS[c.name] ?? c.name]),
      el('span', {}, [`${c.calls} ${c.calls === 1 ? 'call' : 'calls'} · ${c.amount.formatted}`]),
    ])
  );
  return [
    el('div', { class: 'admin-shares admin-side-calls' }, [el('h5', {}, ['Background calls']), el('ul', {}, items)]),
  ];
}

function spendSections(spend: Spend, asOf: string): HTMLElement[] {
  const people = spend.users.map((u) => [
    u.name,
    { text: u.today.formatted, warn: u.over_threshold },
    u.month.formatted,
    String(u.month_chats),
    String(u.month_turns),
  ]);
  return [
    moneyLead(
      `Family spending · ${monthSoFar(new Date(toMillis(asOf)))}`,
      spend.month.formatted,
      `${spend.today.formatted} today, background calls included`
    ),
    section('Daily spending', [spendChart(spend.daily)], el('span', { class: 'field-hint' }, ['Last 30 days'])),
    section('People', [
      ledger({
        id: 'admin-people',
        label: 'Spending by person',
        head: ['Person', 'Today', 'This month', 'Chats', 'Replies'],
        rows: people,
      }),
      el('p', { class: 'field-hint money-note' }, [
        `Chats and agent runs only. An amount over ${spend.threshold.formatted.replace(' ', '\u00a0')} a day is marked.`,
      ]),
      fold('Where it went', 'This month', [
        el('div', { class: 'admin-columns' }, [
          shares('By feature', spend.by_feature, FEATURE_LABELS),
          shares('By model', spend.by_model, {}),
          ...sideCalls(spend.side_calls),
        ]),
      ]),
    ]),
  ];
}

function agentsFold(agents: AdminOverview['agents']): HTMLElement {
  const failures = agents.recent_failures.map((f) =>
    el('li', {}, [
      el('strong', {}, [f.agent_name]),
      ` (${f.user_name}), ${dateTime(f.started_at)}`,
      el('br'),
      el('span', { class: 'admin-error-text' }, [f.error]),
    ])
  );
  return fold('Agents', agents.failed_7d ? `${agents.failed_7d} of ${agents.runs_7d} runs failed` : `${agents.runs_7d} runs`, [
    detailRows([
      ['Runs', String(agents.runs_7d)],
      ['Failed', String(agents.failed_7d)],
      ['Waiting for approval', String(agents.pending_approvals)],
    ]),
    failures.length > 0 && el('h5', {}, ['Latest failures']),
    failures.length > 0 && el('ul', { class: 'admin-failures' }, failures),
  ]);
}

/** Web search: each provider's use of its quota this period. */
function searchTable(search: AdminOverview['search']): HTMLElement[] {
  const rows = search.providers.map((p) => [
    p.provider,
    p.quota === null || p.quota === undefined ? 'no limit' : `${p.used} of ${p.quota}`,
    p.configured && p.available ? 'In use' : { text: p.configured ? 'Used up or down' : 'No key', warn: p.configured },
  ]);
  return [
    ledger({ id: 'admin-search', label: 'Web search', head: ['Web search', 'Used', 'State'], rows }),
    ...(search.degraded_today
      ? [el('p', { class: 'admin-search-degraded' }, ['Search fell back to the free provider today.'])]
      : []),
  ];
}

function providersSection(search: AdminOverview['search']): HTMLElement {
  return section(
    'AI providers',
    [createModelProviderField(), ...searchTable(search)],
    el('span', { class: 'field-hint' }, ['For the whole family'])
  );
}

function qualityFold(quality: AdminOverview['quality']): HTMLElement {
  return fold('Replies', `${seconds(quality.median_ms)} typical`, [
    detailRows([
      ['Replies', String(quality.turns_7d)],
      ['Typical time', seconds(quality.median_ms)],
      ['Slowest 5%', seconds(quality.p95_ms)],
      ['With tool errors', `${(quality.tool_error_rate * 100).toFixed(1)}%`],
    ]),
  ]);
}

const BROWSER_ERROR_KINDS: Record<string, string> = {
  error: 'Uncaught',
  unhandled_rejection: 'Unhandled rejection',
  logged: 'Logged',
};

function browserError(e: AdminOverview['browser_errors'][number]): HTMLElement {
  const people = e.users === 1 ? '1 person' : `${e.users} people`;
  const meta = [
    BROWSER_ERROR_KINDS[e.kind] ?? e.kind,
    `${e.count}×`,
    people,
    `last ${dateTime(e.last_seen)}`,
    e.path ?? '',
    e.app_version ? `build ${e.app_version}` : '',
  ].filter(Boolean);
  return el('li', {}, [
    el('span', { class: 'admin-error-text' }, [e.message]),
    el('br'),
    el('span', { class: 'admin-browser-error-meta' }, [meta.join(' · ')]),
    !!e.stack && el('details', {}, [el('summary', {}, ['Stack']), el('pre', {}, [e.stack])]),
  ]);
}

const times = (n: number): string => (n === 0 ? 'None' : `${n}×`);

function browserErrorsFold(errors: AdminOverview['browser_errors']): HTMLElement {
  return fold('Browser errors', times(errors.reduce((sum, e) => sum + e.count, 0)), [
    errors.length
      ? el('ul', { class: 'admin-failures admin-browser-errors' }, errors.map(browserError))
      : el('p', { class: 'field-hint' }, ['No browser errors in the last 7 days.']),
  ]);
}

type LayoutCheck = AdminOverview['layout_checks'][number];

// What each check means, and which way it failed (core/layout-checks.ts)
const LAYOUT_CHECKS: Record<string, { label: string; shapes: Record<string, string> }> = {
  composer_gap: { label: 'Composer off the keyboard', shapes: { gap: 'gap above it', overlap: 'covered by it' } },
  stranded_pan: {
    label: 'Page left scrolled',
    shapes: { 'keyboard-open': 'keyboard open', 'keyboard-closed': 'keyboard closed' },
  },
  inset_mismatch: {
    label: 'Keyboard space wrong',
    shapes: { stuck: 'left after closing', missing: 'missing', off: 'wrong size' },
  },
  anchor_drift: {
    label: 'Sent message moved',
    shapes: { 'keyboard-open': 'keyboard opening', 'keyboard-close': 'keyboard closing' },
  },
  scroll_bottom_miss: { label: 'Scroll to the end fell short', shapes: { short: '' } },
};

function layoutWhere(c: LayoutCheck): string {
  if (c.standalone_count === c.count) return 'home-screen app';
  if (c.standalone_count === 0) return 'browser tab';
  return `${c.standalone_count} in the app, ${c.count - c.standalone_count} in a tab`;
}

function layoutCheck(c: LayoutCheck): HTMLElement {
  const known = LAYOUT_CHECKS[c.invariant];
  const shape = known ? (known.shapes[c.shape] ?? c.shape) : c.shape;
  const meta = [
    `${c.count}×`,
    c.users === 1 ? '1 person' : `${c.users} people`,
    layoutWhere(c),
    c.ios_version ? `iOS ${c.ios_version}` : '',
    `last ${dateTime(c.last_seen)}`,
  ].filter(Boolean);
  const numbers = Object.entries(c.measurements)
    .map(([name, value]) => `${name} ${value}`)
    .join('\n');
  return el('li', { 'data-invariant': c.invariant }, [
    el('span', { class: 'admin-layout-name' }, [known?.label ?? c.invariant]),
    !!shape && ' ',
    !!shape && el('span', { class: 'admin-layout-shape' }, [shape]),
    el('br'),
    el('span', { class: 'admin-browser-error-meta' }, [meta.join(' · ')]),
    el('details', {}, [el('summary', {}, ['Latest numbers']), el('pre', {}, [numbers])]),
  ]);
}

/** Group checks by build (app version + [kbN] marker), newest build first. */
function byBuild(checks: AdminOverview['layout_checks']): LayoutCheck[][] {
  const builds = new Map<string, LayoutCheck[]>();
  for (const check of checks) {
    const key = `${check.app_version ?? ''}|${check.build_marker ?? ''}`;
    builds.set(key, [...(builds.get(key) ?? []), check]);
  }
  return [...builds.values()];
}

function layoutBuild(checks: LayoutCheck[], currentVersion: string | null | undefined): HTMLElement {
  const first = checks[0];
  const total = checks.reduce((sum, c) => sum + c.count, 0);
  const name = [first?.app_version ?? 'unknown build', first?.build_marker ?? ''].filter(Boolean).join(' · ');
  const deployed = !!first?.app_version && first.app_version === currentVersion;
  return el('div', { class: 'admin-layout-build' }, [
    el('h5', {}, [
      el('span', {}, [name]),
      deployed && el('span', { class: 'admin-layout-current' }, ['Deployed']),
      el('span', { class: 'admin-layout-total' }, [`${total}×`]),
    ]),
    el('ul', { class: 'admin-failures admin-layout-checks' }, checks.map(layoutCheck)),
  ]);
}

function layoutChecksFold(checks: AdminOverview['layout_checks'], currentVersion: string | null | undefined): HTMLElement {
  return fold('Layout checks', times(checks.reduce((sum, c) => sum + c.count, 0)), [
    ...(checks.length
      ? byBuild(checks).map((build) => layoutBuild(build, currentVersion))
      : [el('p', { class: 'field-hint' }, ['No layout check failed in the last 7 days.'])]),
    el('p', { class: 'field-hint' }, [
      'Phones and tablets check the keyboard and scroll layout as they are used; a check a build fails and the one before it did not is a regression.',
    ]),
  ]);
}

function systemFold(system: AdminOverview['system']): HTMLElement {
  return fold('System', `Backup ${dateTime(system.last_backup_at)}`, [
    detailRows([
      ['Version', system.version ?? '-'],
      ['Database', megabytes(system.database_bytes)],
      ['File store', megabytes(system.files_bytes)],
      ['Last backup', dateTime(system.last_backup_at)],
      ['Latest migration', system.latest_migration ?? '-'],
      ['Users', String(system.users)],
    ]),
  ]);
}

/** The body for an overview; `deviceChecks` joins the health folds. */
export function renderAdminOverview(data: AdminOverview, deviceChecks: HTMLElement | null = null): HTMLElement[] {
  return [
    ...spendSections(data.spend, data.generated_at),
    providersSection(data.search),
    section('Health', [
      agentsFold(data.agents),
      qualityFold(data.quality),
      browserErrorsFold(data.browser_errors),
      layoutChecksFold(data.layout_checks, data.system.version),
      deviceChecks,
      systemFold(data.system),
    ], el('span', { class: 'field-hint' }, ['Last 7 days'])),
  ];
}

async function load(dialog: Dialog, options: AdminPageOptions): Promise<void> {
  dialog.show({ title: TITLE, body: [createLoadingLine('Loading the family’s numbers…')] });
  const refresh = (): void => void load(dialog, options);
  try {
    const data = await admin.getOverview();
    const { onRunDeviceChecks } = options;
    const checks = onRunDeviceChecks
      ? createDeviceChecksFold(() => {
          closeDialog(DIALOG_ID);
          onRunDeviceChecks();
        })
      : null;
    const again = el('button', { type: 'button', class: 'btn btn-link btn-sm admin-refresh' }, ['Refresh']);
    again.addEventListener('click', refresh);
    const updated = el('div', { class: 'admin-updated' }, [
      el('span', { class: 'field-hint' }, [`Updated ${dateTime(data.generated_at)}`]),
      again,
    ]);
    dialog.show({ title: TITLE, body: [...renderAdminOverview(data, checks), updated] });
  } catch (error) {
    log.error('Failed to load the admin overview', { error });
    dialog.show({
      title: TITLE,
      body: [createErrorLine('Couldn’t load the family’s numbers', 'Try again in a moment.', refresh)],
    });
  }
}

/** Open the admin tools. */
export async function openAdminPage(options: AdminPageOptions = {}): Promise<void> {
  await load(openDialog({ id: DIALOG_ID, title: TITLE, body: [], className: 'dialog-tall dialog-stack' }), options);
}
