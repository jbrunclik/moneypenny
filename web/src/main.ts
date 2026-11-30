/**
 * Main entry point for the Moneypenny frontend.
 *
 * This file has been refactored into focused modules in web/src/core/:
 * - init.ts: App startup order; startup/: per-feature startup (shell, sign-in, data, sync)
 * - conversation.ts: Conversation CRUD, selection, temp IDs, switching
 * - messaging.ts: Message sending, streaming, batch mode, request management
 * - planner.ts: Planner navigation and management
 * - search.ts: Search result handling and navigation
 * - tts.ts: Text-to-speech functionality
 * - toolbar.ts: Toolbar buttons initialization and state
 * - gestures.ts: Touch gestures and swipe handling
 * - file-actions.ts: File download, preview, clipboard operations
 * - events.ts: Event listeners and message handlers
 *
 * Import directly from the specific module you need, e.g.:
 *   import { sendMessage } from './core/messaging';
 *   import { selectConversation } from './core/conversation';
 */

import '@fontsource-variable/inter';
import '@fontsource-variable/bricolage-grotesque';
import './styles/main.css';
import 'highlight.js/styles/github-dark.css';
// KaTeX (and its CSS) is not here: utils/markdown.ts imports it on the
// first formula (Nov 30 2026). A *static* import's split CSS would never be
// injected (app.py links only the entry's css from the Vite manifest); a
// dynamic import's CSS is linked by Vite's preload helper at load time.

import { init } from './core/init';
import { initStaleChunkReload } from './core/stale-chunks';
import { createLogger } from './utils/logger';
import { markBootStage } from './core/startup/boot-timing';

const log = createLogger('main');

// The app's code starts running (startup timing, core/startup/boot-timing.ts)
markBootStage('script');

// Registered before init so no lazy import can fail unhandled
initStaleChunkReload();

// Start the app
document.addEventListener('DOMContentLoaded', () => {
  void init().catch((error: unknown) => log.error('App initialization failed', { error }));
});
