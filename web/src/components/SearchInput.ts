/**
 * Search input component for full-text search across conversations.
 *
 * Features:
 * - Debounced input (300ms) to avoid excessive API calls
 * - Search icon and clear button
 * - Escape key clears search and deactivates search mode
 * - Focus activates search mode (shows search results panel)
 */

import { useStore } from '../state/store';
import { search as searchApi } from '../api/search';
import { SEARCH_ICON, CLOSE_ICON, createIconElement, setIcon } from '../utils/icons';
import { createElement, getElementById } from '../utils/dom';
import { createLogger } from '../utils/logger';
import { SEARCH_DEBOUNCE_MS } from '../config';

const log = createLogger('search-input');

let debounceTimeout: ReturnType<typeof setTimeout> | null = null;
// UI-local (F2): a request-race token for the latest query
let currentSearchQuery: string = ''; // Track current query to handle race conditions

/**
 * Initialize search input event handlers
 */
export function initSearchInput(): void {
  const container = getElementById<HTMLDivElement>('search-container');
  if (!container) return;

  // Render the search input
  renderSearchInput();

  // Set up event delegation for the container
  container.addEventListener('input', handleInput);
  container.addEventListener('keydown', handleKeydown);
  container.addEventListener('focus', handleFocus, true);
  container.addEventListener('click', handleClick);

  log.debug('Search input initialized');
}

/**
 * Render the search input HTML
 */
function renderSearchInput(): void {
  const container = getElementById<HTMLDivElement>('search-container');
  if (!container) return;

  const { searchQuery, isSearchActive } = useStore.getState();

  const clearBtn = createElement('button', {
    type: 'button',
    class: 'search-clear-btn',
    'aria-label': 'Clear search',
  });
  setIcon(clearBtn, CLOSE_ICON);
  container.replaceChildren(
    createElement('div', { class: 'search-input-wrapper' }, [
      createIconElement('search-icon', SEARCH_ICON),
      createElement('input', {
        type: 'text',
        id: 'search-input',
        class: 'search-input',
        placeholder: 'Search all chats',
        'aria-label': 'Search all chats',
        title: 'Search all chats',
        value: searchQuery,
        autocomplete: 'off',
        spellcheck: 'false',
      }),
      clearBtn,
    ])
  );
  showInUse(isSearchActive || !!searchQuery);
}

/**
 * While search is on (even with an empty query) the box takes the brand's
 * place and shows the clear button, the way out on a phone. A class, not
 * :focus-within: in WebKit the box closed under the pointer pressing Clear.
 */
function showInUse(inUse: boolean): void {
  getElementById('search-container')?.classList.toggle('in-use', inUse);
  document.querySelector('.search-clear-btn')?.classList.toggle('hidden', !inUse);
}

/**
 * Handle input changes with debounce
 */
function handleInput(event: Event): void {
  const target = event.target as HTMLInputElement;
  if (target.id !== 'search-input') return;

  const query = target.value;

  // Update store immediately for UI responsiveness
  useStore.getState().setSearchQuery(query);

  // Busy at once: until the answer, "no matches" would be a guess
  useStore.getState().setIsSearching(!!query.trim());

  // Debounce the actual search
  if (debounceTimeout) {
    clearTimeout(debounceTimeout);
  }

  debounceTimeout = setTimeout(() => {
    void performSearch(query);
  }, SEARCH_DEBOUNCE_MS);
}

/**
 * Handle keyboard events
 */
function handleKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLInputElement;
  if (target.id !== 'search-input') return;

  if (event.key === 'Escape') {
    event.preventDefault();
    clearSearch();
    target.blur();
    return;
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    moveSelection(event.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (event.key === 'Enter' && !event.isComposing) {
    const items = resultItems();
    const item = items.find((i) => i.classList.contains(SELECTED_CLASS)) ?? items[0];
    if (!item) return;
    event.preventDefault();
    item.click(); // the results' own click handler opens it
  }
}

// The result the arrow keys picked (the focus stays in the input)
const SELECTED_CLASS = 'keyboard-selected';

function resultItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('#conversations-list .search-result-item')];
}

function moveSelection(step: 1 | -1): void {
  const items = resultItems();
  if (items.length === 0) return;
  const current = items.findIndex((i) => i.classList.contains(SELECTED_CLASS));
  const next = current === -1 ? 0 : Math.min(Math.max(current + step, 0), items.length - 1);
  items.forEach((item, index) => {
    const selected = index === next;
    item.classList.toggle(SELECTED_CLASS, selected);
    item.setAttribute('aria-selected', String(selected));
  });
  items[next]?.scrollIntoView({ block: 'nearest' });
}

/**
 * Handle focus - activate search mode
 */
function handleFocus(event: FocusEvent): void {
  const target = event.target as HTMLInputElement;
  if (target.id !== 'search-input') return;

  useStore.getState().activateSearch();

  showInUse(true);

  log.debug('Search activated');
}

/**
 * Handle click events (clear button)
 *
 * UX behavior:
 * - If there's text in the input: clear it but keep search mode active (user might want to search again)
 * - If input is empty (button shown because search is active): exit search mode entirely
 */
function handleClick(event: MouseEvent): void {
  const target = event.target as HTMLElement;
  const clearBtn = target.closest('.search-clear-btn');

  if (clearBtn) {
    event.preventDefault();
    const input = getElementById<HTMLInputElement>('search-input');
    const hasText = input && input.value.trim().length > 0;

    if (hasText) {
      // Clear text but keep search mode active for a new search
      clearSearchText();
      input?.focus();
    } else {
      // No text - exit search mode entirely
      clearSearch();
      input?.blur();
    }
  }
}

/** Ask again for what is in the box (the results' Retry). */
export function retrySearch(): void {
  void performSearch(useStore.getState().searchQuery);
}

/**
 * Perform the search API call
 */
async function performSearch(query: string): Promise<void> {
  // Track this query to handle race conditions
  currentSearchQuery = query;

  // Empty query - clear results but keep search active
  if (!query.trim()) {
    useStore.getState().setSearchResults([], 0);
    useStore.getState().setIsSearching(false);
    return;
  }

  const store = useStore.getState();
  store.setIsSearching(true);

  try {
    log.debug('Searching', { query });
    const response = await searchApi.query(query);

    // Guard: check if query changed during API call
    if (currentSearchQuery !== query) {
      log.debug('Search query changed during API call, ignoring results', {
        searchedQuery: query,
        currentQuery: currentSearchQuery,
      });
      return;
    }

    store.setSearchResults(response.results, response.total);
    log.info('Search completed', { query, resultCount: response.results.length, total: response.total });
  } catch (error) {
    log.error('Search failed', { query, error });
    if (currentSearchQuery === query) useStore.getState().setSearchFailed(true);
  } finally {
    // Only clear loading if this is still the current query
    if (currentSearchQuery === query) {
      useStore.getState().setIsSearching(false);
    }
  }
}

/**
 * Clear search text but keep search mode active (for typing a new query)
 */
function clearSearchText(): void {
  // Cancel any pending debounced search
  if (debounceTimeout) {
    clearTimeout(debounceTimeout);
    debounceTimeout = null;
  }

  currentSearchQuery = '';

  // Clear results but keep search active. An in-flight search no longer
  // owns the loading state (its finally skips a superseded query), so end
  // it here - or the panel stays on "Searching..." until the next keystroke
  useStore.getState().setSearchQuery('');
  useStore.getState().setSearchResults([], 0);
  useStore.getState().setIsSearching(false);

  // Update input
  const input = getElementById<HTMLInputElement>('search-input');
  if (input) {
    input.value = '';
  }

  log.debug('Search text cleared, search mode still active');
}

/**
 * Clear search and deactivate search mode
 */
export function clearSearch(): void {
  // Cancel any pending debounced search
  if (debounceTimeout) {
    clearTimeout(debounceTimeout);
    debounceTimeout = null;
  }

  currentSearchQuery = '';

  // Update store
  useStore.getState().clearSearch();

  // Update input
  const input = getElementById<HTMLInputElement>('search-input');
  if (input) {
    input.value = '';
  }

  showInUse(false);

  log.debug('Search cleared');
}
