import { createElement, getElementById } from '../utils/dom';
import { useStore } from '../state/store';
import { conversations as conversationsApi } from '../api/conversations';
import { toast } from './Toast';
import { createLogger } from '../utils/logger';
import { CHECK_ICON, createIconElement } from '../utils/icons';
import { isTempConversation } from '../utils/conversation-id';

const log = createLogger('model-selector');

/**
 * Initialize model selector event handlers
 */
export function initModelSelector(): void {
  const btn = getElementById<HTMLButtonElement>('model-selector-btn');
  const dropdown = getElementById<HTMLDivElement>('model-dropdown');

  if (!btn || !dropdown) return;

  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  dropdown.setAttribute('role', 'listbox');

  // Toggle dropdown
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleModelDropdown();
  });

  // Close dropdown when clicking outside
  document.addEventListener('click', (e) => {
    if (
      !dropdown.contains(e.target as Node) &&
      !btn.contains(e.target as Node)
    ) {
      closeModelDropdown();
    }
  });

  // Keyboard navigation: arrows move focus, Enter selects, Escape closes
  btn.addEventListener('keydown', (e) => {
    if (dropdown.classList.contains('hidden')) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        toggleModelDropdown();
        moveFocusedOption(dropdown, e.key === 'ArrowDown' ? 1 : -1);
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveFocusedOption(dropdown, e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter') {
      const focused = dropdown.querySelector<HTMLElement>('.model-option.focused');
      if (focused?.dataset.modelId) {
        e.preventDefault();
        void selectModel(focused.dataset.modelId);
      }
    } else if (e.key === 'Escape') {
      closeModelDropdown();
    }
  });

  // Handle model selection (event delegation), here and in the options menu
  for (const list of [dropdown, compactModelList()]) {
    list?.addEventListener('click', (e) => {
      const modelId = (e.target as HTMLElement).closest<HTMLElement>('[data-model-id]')?.dataset.modelId;
      if (modelId) void selectModel(modelId);
    });
  }
}

/** The choices in the message options menu, shown where the picker's button does not fit. */
function compactModelList(): HTMLDivElement | null {
  return getElementById<HTMLDivElement>('model-options-compact');
}

/**
 * Move the keyboard focus highlight between dropdown options.
 */
function moveFocusedOption(dropdown: HTMLElement, delta: number): void {
  const options = Array.from(dropdown.querySelectorAll<HTMLElement>('.model-option'));
  if (options.length === 0) return;
  const currentIndex = options.findIndex((o) => o.classList.contains('focused'));
  const nextIndex =
    currentIndex === -1
      ? delta > 0
        ? 0
        : options.length - 1
      : (currentIndex + delta + options.length) % options.length;
  options.forEach((o, i) => o.classList.toggle('focused', i === nextIndex));
}

/**
 * Toggle model dropdown visibility.
 * Re-renders dropdown content when opening to ensure checkmark reflects current model.
 */
function toggleModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>('model-dropdown');
  if (!dropdown) return;

  const isHidden = dropdown.classList.contains('hidden');
  if (isHidden) {
    // Re-render dropdown content before showing to ensure checkmark is correct
    renderModelDropdown();
  }
  dropdown.classList.toggle('hidden');
  getElementById<HTMLButtonElement>('model-selector-btn')?.setAttribute(
    'aria-expanded',
    String(isHidden),
  );
}

/**
 * Close model dropdown
 */
function closeModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>('model-dropdown');
  dropdown?.classList.add('hidden');
  getElementById<HTMLButtonElement>('model-selector-btn')?.setAttribute('aria-expanded', 'false');
}

/**
 * Select a model
 */
async function selectModel(modelId: string): Promise<void> {
  const store = useStore.getState();
  const { currentConversation, models } = store;

  // Get the model to display
  const model = models.find((m) => m.id === modelId);
  if (!model) return;

  // Get previous model for rollback
  const previousModelId = currentConversation?.model || store.pendingModel || store.defaultModel;
  const previousModel = models.find((m) => m.id === previousModelId);

  // Update UI immediately (optimistic update) - show short name in button
  updateCurrentModelDisplay(model.short_name);
  closeModelDropdown();

  // If no conversation exists, store as pending model
  if (!currentConversation) {
    store.setPendingModel(modelId);
    log.debug('Set pending model (no conversation)', { modelId });
    return;
  }

  // For temp conversations (not yet persisted), just update locally
  // The model will be used when the conversation is created on first message
  if (isTempConversation(currentConversation.id)) {
    store.updateConversation(currentConversation.id, { model: modelId });
    log.debug('Updated model for temp conversation', { modelId, conversationId: currentConversation.id });
    return;
  }

  // For persisted conversations, update on server
  try {
    await conversationsApi.update(currentConversation.id, { model: modelId });
    store.updateConversation(currentConversation.id, { model: modelId });
  } catch (error) {
    log.error('Failed to update model', { error, modelId, conversationId: currentConversation.id });
    // Revert optimistic update on failure
    if (previousModel) {
      updateCurrentModelDisplay(previousModel.short_name);
    }
    toast.error('Failed to change model. Please try again.');
  }
}

/**
 * Update current model display text (shows short name in button)
 */
function updateCurrentModelDisplay(shortName: string): void {
  const display = getElementById<HTMLSpanElement>('current-model-name');
  if (display) {
    display.textContent = shortName;
  }
}

/**
 * Render model dropdown options
 */
export function renderModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>('model-dropdown');
  if (!dropdown) return;

  const { models, currentConversation, pendingModel, defaultModel } = useStore.getState();
  // Priority: conversation model > pending model > default model
  const currentModelId = currentConversation?.model || pendingModel || defaultModel;

  const options = (): HTMLElement[] =>
    models.map((model) => {
      const selected = model.id === currentModelId;
      return createElement(
        'div',
        {
          class: `model-option ${selected ? 'selected' : ''}`,
          role: 'option',
          'aria-selected': String(selected),
          'data-model-id': model.id,
          'data-short-name': model.short_name,
        },
        [
          createElement('span', { class: 'model-option-text' }, [
            createElement('span', { class: 'model-name' }, [model.short_name]),
            createElement('span', { class: 'model-option-desc' }, [model.description]),
          ]),
          selected && createIconElement('model-check', CHECK_ICON),
        ]
      );
    });
  dropdown.replaceChildren(...options());
  const compact = compactModelList();
  compact?.replaceChildren(...options());
  compact?.classList.toggle('hidden', models.length <= 1);

  // No choice to make (non-admins get only the Fast model): no picker
  dropdown.closest('.model-selector')?.classList.toggle('hidden', models.length <= 1);

  // Update current model display (show short name in button)
  const currentModel = models.find((m) => m.id === currentModelId);
  if (currentModel) {
    updateCurrentModelDisplay(currentModel.short_name);
  }
}