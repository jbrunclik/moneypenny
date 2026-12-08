/**
 * The admin page's "Model provider" section: which provider (Gemini or
 * OpenAI) serves every chat, agent and side call. One switch for everyone;
 * a provider without credentials on the server can't be picked
 * (docs/features/model-providers.md).
 */
import { admin } from '../api/admin';
import { ApiError } from '../api/http';
import type { ModelProvider, ModelProviderState } from '../types/api';
import { createElement } from '../utils/dom';
import { createLogger } from '../utils/logger';

const log = createLogger('components/AdminModelProvider');

const PROVIDERS: readonly { id: ModelProvider; label: string }[] = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'openai', label: 'OpenAI' },
];

function optionButton(
  provider: (typeof PROVIDERS)[number],
  state: ModelProviderState,
  onPick: (id: ModelProvider) => void,
): HTMLButtonElement {
  const active = state.active === provider.id;
  const available = state.available.includes(provider.id);
  const button = createElement(
    'button',
    {
      type: 'button',
      class: `btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'} model-provider-option`,
      'data-provider': provider.id,
      'aria-pressed': String(active),
    },
    [
      provider.label,
      ...(available
        ? []
        : [createElement('span', { class: 'model-provider-missing' }, ['credentials missing'])]),
    ],
  );
  button.disabled = !available;
  if (!active) button.addEventListener('click', () => onPick(provider.id));
  return button;
}

/** The section element: the two options once the state has loaded. */
export function createModelProviderSection(): HTMLElement {
  const options = createElement(
    'div',
    { class: 'model-provider-options', role: 'group', 'aria-label': 'Model provider' },
    [createElement('p', { class: 'admin-loading' }, ['Loading…'])],
  );
  const status = createElement('div', { class: 'model-provider-status' });
  const section = createElement('section', { class: 'admin-section model-provider-section' }, [
    createElement('h2', {}, ['Model provider']),
    createElement('p', { class: 'admin-note' }, [
      'Serves every chat, agent and side call for everyone, from the next message.',
    ]),
    options,
    status,
  ]);

  const render = (state: ModelProviderState): void => {
    options.replaceChildren(...PROVIDERS.map((p) => optionButton(p, state, pick)));
  };
  const pick = (provider: ModelProvider): void => {
    status.replaceChildren();
    options.querySelectorAll('button').forEach((b) => (b.disabled = true));
    admin
      .setModelProvider(provider)
      .then(render)
      .catch((error: unknown) => {
        log.error('Failed to switch the model provider', { error });
        // A refusal (400) says why, e.g. which credentials are missing
        const reason =
          error instanceof ApiError && error.status === 400 && error.message
            ? error.message
            : 'The provider could not be switched.';
        status.replaceChildren(createElement('p', { class: 'admin-error' }, [reason]));
        return admin.getModelProvider().then(render);
      })
      .catch((error: unknown) => log.error('Failed to reload the model provider', { error }));
  };

  void admin
    .getModelProvider()
    .then(render)
    .catch((error: unknown) => {
      log.error('Failed to load the model provider', { error });
      options.replaceChildren(
        createElement('p', { class: 'admin-error' }, ['The model provider could not be loaded.']),
      );
    });
  return section;
}
