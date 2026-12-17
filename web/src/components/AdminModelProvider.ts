/**
 * The admin tools' model provider field: which provider (Gemini or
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
      class: 'segment model-provider-option',
      'data-provider': provider.id,
      'aria-pressed': String(active),
    },
    [available ? provider.label : `${provider.label} (not set up)`],
  );
  button.disabled = !available;
  if (!active) button.addEventListener('click', () => onPick(provider.id));
  return button;
}

/** The field: the two providers once the state has loaded. */
export function createModelProviderField(): HTMLElement {
  const options = createElement('div', { class: 'segments model-provider-options', role: 'group', 'aria-label': 'Model provider' });
  const status = createElement('p', { class: 'field-error model-provider-status', role: 'alert' });
  const section = createElement('div', { class: 'field model-provider-field' }, [
    createElement('span', { class: 'field-label' }, ['Model provider']),
    options,
    createElement('span', { class: 'field-hint' }, ['Answers every chat, agent and background call from the next message on.']),
    status,
  ]);

  const render = (state: ModelProviderState): void => {
    options.replaceChildren(...PROVIDERS.map((p) => optionButton(p, state, pick)));
  };
  const pick = (provider: ModelProvider): void => {
    status.textContent = '';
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
            : 'Couldn’t change the provider. Try again.';
        status.textContent = reason;
        return admin.getModelProvider().then(render);
      })
      .catch((error: unknown) => log.error('Failed to reload the model provider', { error }));
  };

  void admin
    .getModelProvider()
    .then(render)
    .catch((error: unknown) => {
      log.error('Failed to load the model provider', { error });
      status.textContent = 'Couldn’t load the model provider.';
    });
  return section;
}
