/**
 * The composer toolbar's two menus: the icons keep their places whatever the
 * model's name (attach, options, then the model), and only one menu is open
 * at a time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => null }));
vi.mock('@/api/conversations', () => ({ conversations: { setAnonymousMode: vi.fn(() => Promise.resolve()) } }));
vi.mock('@/api/costs', () => ({ costs: {} }));
vi.mock('@/components/Toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/components/SpendBanner', () => ({ refreshSpendWarning: vi.fn() }));
vi.mock('@/components/CompactionIndicator', () => ({ updateCompactionIndicator: vi.fn() }));
vi.mock('@/components/FactsIndicator', () => ({ updateFactsIndicator: vi.fn() }));
vi.mock('@/components/ScheduleIndicator', () => ({ updateScheduleIndicator: vi.fn() }));

import { useStore } from '@/state/store';
import { mountAppShell } from '@/core/startup/app-shell';
import { initToolbarButtons } from '@/core/toolbar';
import { initModelSelector } from '@/components/ModelSelector';

let app: HTMLDivElement;
const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const optionsOpen = (): boolean => document.querySelector('.toolbar-toggles')?.classList.contains('open') ?? false;
const modelsOpen = (): boolean => !byId('model-dropdown').classList.contains('hidden');

beforeEach(() => {
  app = document.createElement('div');
  app.id = 'app';
  document.body.appendChild(app);
  mountAppShell(app);
  useStore.setState({
    models: [
      { id: 'fast', short_name: 'Fast', description: 'Quick everyday answers' },
      { id: 'advanced', short_name: 'Advanced', description: 'The most thorough answers' },
    ],
    defaultModel: 'fast',
    currentConversation: null,
  });
  initToolbarButtons();
  initModelSelector();
});

afterEach(() => {
  app.remove();
});

describe('the composer toolbar', () => {
  it('puts the model after the options, so no icon moves when its name changes', () => {
    const left = document.querySelector('.toolbar-left') as HTMLElement;
    const order = Array.from(left.children).map((el) => el.id || el.className);
    expect(order.indexOf('toolbar-options-btn')).toBeLessThan(order.indexOf('model-selector'));
    expect(order.indexOf('attach-btn')).toBe(0);
  });

  it('closes the options when the model list opens', () => {
    byId('toolbar-options-btn').click();
    expect(optionsOpen()).toBe(true);

    byId('model-selector-btn').click();

    expect(modelsOpen()).toBe(true);
    expect(optionsOpen()).toBe(false);
    expect(byId('toolbar-options-btn').getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the model list when the options open', () => {
    byId('model-selector-btn').click();
    byId('toolbar-options-btn').click();

    expect(optionsOpen()).toBe(true);
    expect(modelsOpen()).toBe(false);
  });
});
