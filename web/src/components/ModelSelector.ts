import { clearElement, createElement, getElementById } from "../utils/dom";
import { useStore } from "../state/store";
import { conversations as conversationsApi } from "../api/conversations";
import { toast } from "./Toast";
import { createLogger } from "../utils/logger";
import {
  CHECK_ICON,
  createIconElement,
  MODEL_ADVANCED_ICON,
  MODEL_BALANCED_ICON,
  MODEL_FAST_ICON,
  setIcon,
  type IconHtml,
} from "../utils/icons";
import { isTempConversation } from "../utils/conversation-id";
import type { Model } from "../types/api";

const log = createLogger("model-selector");

/** Each slot's layers: one, two, three (a model id is its slot) */
const TIER_ICONS: Readonly<Record<string, IconHtml>> = {
  fast: MODEL_FAST_ICON,
  balanced: MODEL_BALANCED_ICON,
  advanced: MODEL_ADVANCED_ICON,
};

/**
 * Initialize model selector event handlers
 */
export function initModelSelector(): void {
  const btn = getElementById<HTMLButtonElement>("model-selector-btn");
  const dropdown = getElementById<HTMLDivElement>("model-dropdown");

  if (!btn || !dropdown) return;

  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  dropdown.setAttribute("role", "listbox");

  // Toggle dropdown
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleModelDropdown();
  });

  // Close dropdown when clicking outside
  document.addEventListener("click", (e) => {
    if (!dropdown.contains(e.target as Node) && !btn.contains(e.target as Node)) {
      closeModelDropdown();
    }
  });

  // Keyboard navigation: arrows move focus, Enter selects, Escape closes
  btn.addEventListener("keydown", (e) => {
    if (dropdown.classList.contains("hidden")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        toggleModelDropdown();
        moveFocusedOption(dropdown, e.key === "ArrowDown" ? 1 : -1);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      moveFocusedOption(dropdown, e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      const focused = dropdown.querySelector<HTMLElement>(".model-option.focused");
      if (focused?.dataset.modelId) {
        e.preventDefault();
        void selectModel(focused.dataset.modelId);
      }
    } else if (e.key === "Escape") {
      closeModelDropdown();
    }
  });

  // Handle model selection (event delegation)
  dropdown.addEventListener("click", (e) => {
    const modelId = (e.target as HTMLElement).closest<HTMLElement>("[data-model-id]")?.dataset
      .modelId;
    if (modelId) void selectModel(modelId);
  });
}

/**
 * Move the keyboard focus highlight between dropdown options.
 */
function moveFocusedOption(dropdown: HTMLElement, delta: number): void {
  const options = Array.from(dropdown.querySelectorAll<HTMLElement>(".model-option"));
  if (options.length === 0) return;
  const currentIndex = options.findIndex((o) => o.classList.contains("focused"));
  const nextIndex =
    currentIndex === -1
      ? delta > 0
        ? 0
        : options.length - 1
      : (currentIndex + delta + options.length) % options.length;
  options.forEach((o, i) => o.classList.toggle("focused", i === nextIndex));
}

/**
 * Toggle model dropdown visibility.
 * Re-renders dropdown content when opening to ensure checkmark reflects current model.
 */
function toggleModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>("model-dropdown");
  if (!dropdown) return;

  const isHidden = dropdown.classList.contains("hidden");
  if (isHidden) {
    // Re-render dropdown content before showing to ensure checkmark is correct
    renderModelDropdown();
  }
  dropdown.classList.toggle("hidden");
  getElementById<HTMLButtonElement>("model-selector-btn")?.setAttribute(
    "aria-expanded",
    String(isHidden),
  );
}

/**
 * Close model dropdown
 */
function closeModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>("model-dropdown");
  dropdown?.classList.add("hidden");
  getElementById<HTMLButtonElement>("model-selector-btn")?.setAttribute("aria-expanded", "false");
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
  updateCurrentModelDisplay(model);
  closeModelDropdown();

  // If no conversation exists, store as pending model
  if (!currentConversation) {
    store.setPendingModel(modelId);
    log.debug("Set pending model (no conversation)", { modelId });
    return;
  }

  // For temp conversations (not yet persisted), just update locally
  // The model will be used when the conversation is created on first message
  if (isTempConversation(currentConversation.id)) {
    store.updateConversation(currentConversation.id, { model: modelId });
    log.debug("Updated model for temp conversation", {
      modelId,
      conversationId: currentConversation.id,
    });
    return;
  }

  // For persisted conversations, update on server
  try {
    await conversationsApi.update(currentConversation.id, { model: modelId });
    store.updateConversation(currentConversation.id, { model: modelId });
  } catch (error) {
    log.error("Failed to update model", { error, modelId, conversationId: currentConversation.id });
    // Revert optimistic update on failure
    if (previousModel) {
      updateCurrentModelDisplay(previousModel);
    }
    toast.error("Couldn’t change the model. Try again.");
  }
}

/**
 * Show the model in the button: its slot's icon and short name
 */
function updateCurrentModelDisplay(model: Model): void {
  const display = getElementById<HTMLSpanElement>("current-model-name");
  if (display) {
    display.textContent = model.short_name;
  }
  const iconEl = getElementById<HTMLSpanElement>("current-model-icon");
  if (!iconEl) return;
  const tierIcon = TIER_ICONS[model.id];
  if (tierIcon) setIcon(iconEl, tierIcon);
  else clearElement(iconEl);
}

/** A dropdown row's slot icon, decorative (the name says it) */
function tierIcon(markup: IconHtml): HTMLElement {
  const el = createIconElement("model-tier-icon", markup);
  el.setAttribute("aria-hidden", "true");
  return el;
}

/**
 * Render model dropdown options
 */
export function renderModelDropdown(): void {
  const dropdown = getElementById<HTMLDivElement>("model-dropdown");
  if (!dropdown) return;

  const { models, currentConversation, pendingModel, defaultModel } = useStore.getState();
  // Priority: conversation model > pending model > default model
  const currentModelId = currentConversation?.model || pendingModel || defaultModel;

  const options = models.map((model) => {
    const selected = model.id === currentModelId;
    const markup = TIER_ICONS[model.id];
    return createElement(
      "div",
      {
        class: `model-option ${selected ? "selected" : ""}`,
        role: "option",
        "aria-selected": String(selected),
        "data-model-id": model.id,
        "data-short-name": model.short_name,
      },
      [
        markup && tierIcon(markup),
        createElement("span", { class: "model-option-text" }, [
          createElement("span", { class: "model-name" }, [model.short_name]),
          createElement("span", { class: "model-option-desc" }, [model.description]),
        ]),
        selected && createIconElement("model-check", CHECK_ICON),
      ],
    );
  });
  dropdown.replaceChildren(...options);

  // No choice to make (non-admins get only the Fast model): no picker
  dropdown.closest(".model-selector")?.classList.toggle("hidden", models.length <= 1);

  // Update current model display (show short name in button)
  const currentModel = models.find((m) => m.id === currentModelId);
  if (currentModel) {
    updateCurrentModelDisplay(currentModel);
  }
}
