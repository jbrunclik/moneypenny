/**
 * The sandboxed artifact frame's entry (src/templates/artifact-frame.html).
 *
 * Says "ready" to the chat, takes the first init from its parent (the
 * artifact's HTML, theme and saved state), renders it with the design system
 * loaded, and keeps the theme in step. Every other message is ignored.
 */
import '@fontsource-variable/inter';
import '@fontsource-variable/bricolage-grotesque';
import './design-system.css';
import { installBridgeClient } from './bridge-client';
import { loadArtifact } from './loader';
import { isToFrame, type FromFrame } from './protocol';
import { readableHtml } from './readable';

// allow-modals is granted for an artifact's own Print button; prompt() would
// let artifact code ask for typed input (a password) in a browser dialog, so
// it is gone before any artifact script runs (alert/confirm only show text)
// (configurable: once replaced, the native prompt is not reachable from this
// realm anyway - only a child frame's own, which has nowhere to send an answer)
Object.defineProperty(window, 'prompt', { value: () => null, writable: false, configurable: true });

// The frame is an opaque-origin sandbox and only the app may embed it
// (frame-ancestors 'self'), so the parent is the only possible receiver
const post = (message: FromFrame): void => window.parent.postMessage(message, '*');
const client = installBridgeClient(window, post);
// UI-local (F2): the frame renders its first init only
let initialized = false;

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window.parent || !isToFrame(event.data)) return;
  const message = event.data;
  if (message.type === 'mp:theme') {
    client.applyTheme(message.theme);
    return;
  }
  if (message.type === 'mp:read') {
    post({ type: 'mp:readable', html: readableHtml(document) });
    return;
  }
  if (initialized) return;
  initialized = true;
  client.applyInit(message.state, message.theme);
  void loadArtifact(document, message.html).then(() => {
    client.restoreChecklist();
    post({ type: 'mp:rendered' });
  });
});

post({ type: 'mp:ready' });
