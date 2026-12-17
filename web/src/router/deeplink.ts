/**
 * Deep linking module for conversation URLs.
 *
 * Uses hash-based routing (#/conversations/{conversationId}) to allow users to:
 * - Bookmark conversations
 * - Share conversation URLs
 * - Use browser back/forward navigation
 * - Reload the page and return to the same conversation
 *
 * Key considerations:
 * - Hash is only updated for persisted conversations (not temp- prefixed)
 * - Hash is cleared when conversation is deleted
 * - Handles conversations not in the initially paginated list by fetching from API
 * - Race conditions: handles temp→persisted transitions, deleted conversations
 */

import { createLogger } from '../utils/logger';

const log = createLogger('deeplink');

/** Route types supported by the router */
export type RouteType = 'home' | 'conversation' | 'project' | 'planner' | 'agents' | 'storage' | 'sports' | 'language' | 'archive' | 'trash' | 'new' | 'unknown';

/** Parsed route information */
interface ParsedRoute {
  type: RouteType;
  conversationId?: string;
  projectId?: string;
}

/** Callback when hash changes to a conversation, planner, agents, storage, sports, or language */
type HashChangeCallback = (conversationId: string | null, isPlanner?: boolean, isAgents?: boolean, isStorage?: boolean, isSports?: boolean, isLanguage?: boolean, isArchive?: boolean, isTrash?: boolean, projectId?: string | null) => void;

// Module state
// UI-local (F2): the hash listener's wiring
let hashChangeCallback: HashChangeCallback | null = null;
let isIgnoringHashChange = false;

/** Routes matched by exact hash (no parameters) */
const EXACT_ROUTES: ReadonlyMap<string, RouteType> = new Map<string, RouteType>([
  ['/planner', 'planner'],
  ['/agents', 'agents'],
  ['/archive', 'archive'], // archived conversations view
  ['/trash', 'trash'], // deleted conversations view
  ['/storage', 'storage'],
]);

/** Program routes: /{prefix} (program list) and /{prefix}/{program} (program chat) */
const PROGRAM_ROUTES: readonly RouteType[] = ['sports', 'language'];

/** Match a parameterless view route (planner, agents, programs, ...), or null. */
function matchViewRoute(cleanHash: string): RouteType | null {
  const exact = EXACT_ROUTES.get(cleanHash);
  if (exact) {
    return exact;
  }
  for (const route of PROGRAM_ROUTES) {
    if (cleanHash === `/${route}` || cleanHash.startsWith(`/${route}/`)) {
      return route;
    }
  }
  return null;
}

/**
 * Parse the current URL hash into a route.
 */
export function parseHash(hash: string = window.location.hash): ParsedRoute {
  // Remove leading # if present
  const cleanHash = hash.startsWith('#') ? hash.slice(1) : hash;

  // Empty hash = home
  if (!cleanHash || cleanHash === '/') {
    return { type: 'home' };
  }

  // #/new?text=... - a new chat with the text in the composer (core/share-link.ts)
  if (cleanHash === '/new' || cleanHash.startsWith('/new?')) {
    return { type: 'new' };
  }

  const viewRoute = matchViewRoute(cleanHash);
  if (viewRoute) {
    return { type: viewRoute };
  }

  // Match /projects/{id}
  const projectId = cleanHash.match(/^\/projects\/([a-zA-Z0-9-]+)$/)?.[1];
  if (projectId !== undefined) {
    return { type: 'project', projectId };
  }

  // Match /conversations/{id}, with ?message={id} for one message (core/reply-link.ts)
  const conversationId = cleanHash.match(/^\/conversations\/([^/?]+)(?:\?.*)?$/)?.[1];
  if (conversationId !== undefined) {
    // Validate it's not a temp conversation in URL (should never happen, but defensive)
    if (!conversationId.startsWith('temp-')) {
      return { type: 'conversation', conversationId };
    }
    log.warn('Temp conversation ID found in URL hash, ignoring', { conversationId });
    return { type: 'home' };
  }

  log.debug('Unknown route', { hash: cleanHash });
  return { type: 'unknown' };
}

/**
 * Get the conversation ID from the current URL hash, if any.
 * Returns null if no conversation is specified or if the URL points to a temp conversation.
 */
export function getConversationIdFromHash(): string | null {
  const route = parseHash();
  return route.type === 'conversation' ? route.conversationId ?? null : null;
}

/**
 * Update the URL hash to point to a conversation.
 * Only updates for persisted conversations (not temp-).
 *
 * @param conversationId - The conversation ID to set, or null to clear
 * @param options - Optional configuration
 * @param options.replace - Use replaceState instead of pushState (default: false)
 */
export function setConversationHash(
  conversationId: string | null,
  options: { replace?: boolean } = {}
): void {
  // For temp conversations, clear the hash instead of setting it
  // This ensures the URL accurately reflects that no persisted conversation is selected
  // Using replaceState to avoid cluttering browser history
  if (conversationId && conversationId.startsWith('temp-')) {
    log.debug('Clearing hash for temp conversation', { conversationId });
    const currentHash = window.location.hash;
    if (currentHash && currentHash !== '') {
      isIgnoringHashChange = true;
      history.replaceState(null, '', window.location.pathname);
      setTimeout(() => {
        isIgnoringHashChange = false;
      }, 0);
    }
    return;
  }

  const newHash = conversationId ? `#/conversations/${conversationId}` : '';
  const currentHash = window.location.hash;

  // Only update if hash is actually changing
  if (currentHash === newHash || (currentHash === '' && newHash === '')) {
    return;
  }

  log.debug('Updating hash', { from: currentHash, to: newHash, replace: options.replace });

  // Temporarily ignore the resulting hashchange event
  isIgnoringHashChange = true;

  if (options.replace) {
    // Replace current history entry (for initial load, temp→persisted transitions)
    history.replaceState(null, '', newHash || window.location.pathname);
  } else {
    // Push new history entry (for user navigation)
    history.pushState(null, '', newHash || window.location.pathname);
  }

  // Reset ignore flag after a tick (hashchange is async)
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Clear the conversation hash (e.g., when conversation is deleted).
 * Uses replaceState to avoid adding to history.
 */
export function clearConversationHash(): void {
  setConversationHash(null, { replace: true });
}

/**
 * Set the URL hash to the planner route.
 */
export function setPlannerHash(): void {
  const newHash = '#/planner';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting planner hash', { from: currentHash });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Set the URL hash to the agents route.
 */
export function setArchiveHash(): void {
  const newHash = '#/archive';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting archive hash', { from: currentHash });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Set the URL hash to the trash route.
 */
export function setTrashHash(): void {
  const newHash = '#/trash';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting trash hash', { from: currentHash });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

export function setAgentsHash(): void {
  const newHash = '#/agents';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting agents hash', { from: currentHash });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/** Set the URL hash to a project's page. */
export function setProjectHash(projectId: string): void {
  const newHash = `#/projects/${projectId}`;
  if (window.location.hash === newHash) {
    return;
  }
  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Set the URL hash to the storage route.
 */
export function setStorageHash(): void {
  const newHash = '#/storage';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting storage hash', { from: currentHash });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Set the URL hash to the sports route.
 * @param program Optional program ID for program-specific deep link
 */
export function setSportsHash(program?: string): void {
  const newHash = program ? `#/sports/${program}` : '#/sports';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting sports hash', { from: currentHash, program });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Get the sports program ID from the current hash, if any.
 */
export function getSportsProgramFromHash(): string | null {
  const cleanHash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const match = cleanHash.match(/^\/sports\/([^/]+)$/);
  return match?.[1] ?? null;
}

/**
 * Set the URL hash to the language route.
 * @param program Optional program ID for program-specific deep link
 */
export function setLanguageHash(program?: string): void {
  const newHash = program ? `#/language/${program}` : '#/language';
  const currentHash = window.location.hash;

  if (currentHash === newHash) {
    return;
  }

  log.debug('Setting language hash', { from: currentHash, program });

  isIgnoringHashChange = true;
  history.pushState(null, '', newHash);
  setTimeout(() => {
    isIgnoringHashChange = false;
  }, 0);
}

/**
 * Get the language program ID from the current hash, if any.
 */
export function getLanguageProgramFromHash(): string | null {
  const cleanHash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const match = cleanHash.match(/^\/language\/([^/]+)$/);
  return match?.[1] ?? null;
}

/**
 * Push an empty hash entry to browser history.
 * Use this when creating a new temp conversation so back button navigates to previous conversation.
 */
export function pushEmptyHash(): void {
  setConversationHash(null, { replace: false });
}

/**
 * Handle hash changes from browser back/forward navigation.
 */
function handleHashChange(): void {
  if (isIgnoringHashChange) {
    log.debug('Ignoring programmatic hash change');
    return;
  }

  const route = parseHash();
  log.debug('Hash changed via navigation', { route });
  if (route.type === 'new') return; // core/share-link.ts opens it

  if (hashChangeCallback) {
    if (route.type === 'planner') {
      hashChangeCallback(null, true, false, false, false, false, false, false);
    } else if (route.type === 'agents') {
      hashChangeCallback(null, false, true, false, false, false, false, false);
    } else if (route.type === 'storage') {
      hashChangeCallback(null, false, false, true, false, false, false, false);
    } else if (route.type === 'sports') {
      hashChangeCallback(null, false, false, false, true, false, false, false);
    } else if (route.type === 'language') {
      hashChangeCallback(null, false, false, false, false, true, false, false);
    } else if (route.type === 'archive') {
      hashChangeCallback(null, false, false, false, false, false, true, false);
    } else if (route.type === 'trash') {
      hashChangeCallback(null, false, false, false, false, false, false, true);
    } else if (route.type === 'project' && route.projectId) {
      hashChangeCallback(null, false, false, false, false, false, false, false, route.projectId);
    } else if (route.type === 'conversation' && route.conversationId) {
      hashChangeCallback(route.conversationId, false, false, false, false, false, false, false);
    } else {
      // Home or unknown route - pass null to indicate no conversation selected
      hashChangeCallback(null, false, false, false, false, false, false, false);
    }
  }
}

/** Initial route information returned by initDeepLinking */
export interface InitialRoute {
  conversationId: string | null;
  isPlanner: boolean;
  isAgents: boolean;
  isStorage: boolean;
  isSports: boolean;
  isLanguage: boolean;
  isArchive: boolean;
  isTrash: boolean;
  /** A project's page (#/projects/{id}) */
  projectId?: string | null;
}

/**
 * Initialize deep linking.
 * Call this once during app initialization, after components are ready.
 *
 * @param onHashChange - Callback invoked when URL hash changes via browser navigation
 * @returns The initial route info: conversation ID and whether it's planner/agents
 */
export function initDeepLinking(onHashChange: HashChangeCallback): InitialRoute {
  log.info('Initializing deep linking');

  hashChangeCallback = onHashChange;

  // Listen for browser back/forward navigation
  window.addEventListener('hashchange', handleHashChange);

  // Return the initial route info for the caller to handle
  const initialRoute = parseHash();

  if (initialRoute.type === 'planner') {
    log.info('Initial route is planner');
    return { conversationId: null, isPlanner: true, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: false };
  }

  if (initialRoute.type === 'agents') {
    log.info('Initial route is agents');
    return { conversationId: null, isPlanner: false, isAgents: true, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: false };
  }

  if (initialRoute.type === 'storage') {
    log.info('Initial route is storage');
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: true, isSports: false, isLanguage: false, isArchive: false, isTrash: false };
  }

  if (initialRoute.type === 'sports') {
    log.info('Initial route is sports');
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: true, isLanguage: false, isArchive: false, isTrash: false };
  }

  if (initialRoute.type === 'language') {
    log.info('Initial route is language');
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: true, isArchive: false, isTrash: false };
  }

  if (initialRoute.type === 'trash') {
    log.info('Initial route is trash');
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: true };
  }

  if (initialRoute.type === 'archive') {
    log.info('Initial route is archive');
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: true, isTrash: false };
  }

  if (initialRoute.type === 'project' && initialRoute.projectId) {
    log.info('Initial route is a project', { projectId: initialRoute.projectId });
    return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: false, projectId: initialRoute.projectId };
  }

  if (initialRoute.type === 'conversation' && initialRoute.conversationId) {
    log.info('Initial route has conversation', { conversationId: initialRoute.conversationId });
    return { conversationId: initialRoute.conversationId, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: false };
  }

  // Check if the hash contains a temp conversation ID and clear it
  // This handles the case where a temp ID somehow ended up in the URL
  const hash = window.location.hash;
  if (hash.includes('/conversations/temp-')) {
    log.warn('Clearing temp conversation ID from URL');
    clearConversationHash();
  }

  return { conversationId: null, isPlanner: false, isAgents: false, isStorage: false, isSports: false, isLanguage: false, isArchive: false, isTrash: false };
}

/**
 * Clean up deep linking listeners.
 * Call this on logout to prevent stale handlers.
 */
export function cleanupDeepLinking(): void {
  log.debug('Cleaning up deep linking');
  window.removeEventListener('hashchange', handleHashChange);
  hashChangeCallback = null;
  isIgnoringHashChange = false;
}

/**
 * Check if a conversation ID looks valid (basic validation).
 * Does not verify the conversation exists on the server.
 */
export function isValidConversationId(id: string): boolean {
  // UUIDs are 36 chars with hyphens, but backend may use other formats
  // Just check it's not empty and doesn't have obviously invalid chars
  if (!id || id.length === 0 || id.length > 100) {
    return false;
  }
  // Allow alphanumeric and hyphens
  return /^[a-zA-Z0-9-]+$/.test(id);
}

