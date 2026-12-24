/**
 * The service worker (public/sw.js): what it keeps for offline, and what a
 * push and a tap on its notification do. E2E runs with service workers
 * blocked, so this is its only test.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileFunction } from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://app.example';
const CODE = readFileSync(join(__dirname, '../../public/sw.js'), 'utf8');

type Handler = (event: object) => void;
type Page = { url: string; focused: boolean; focus: () => void; postMessage: ReturnType<typeof vi.fn> };

let handlers: Record<string, Handler>;
let stored: Map<string, Map<string, Response>>;
let network: ReturnType<typeof vi.fn<(request: { url: string }) => Promise<Response>>>;
let pages: Page[];
let showNotification: ReturnType<typeof vi.fn>;
let openWindow: ReturnType<typeof vi.fn>;
let badge: { setAppBadge: ReturnType<typeof vi.fn>; clearAppBadge: ReturnType<typeof vi.fn> };

const key = (request: string | { url: string }) =>
  new URL(typeof request === 'string' ? request : request.url, ORIGIN).pathname;

function cacheStorage() {
  const open = (name: string) => {
    const entries = stored.get(name) ?? new Map<string, Response>();
    stored.set(name, entries);
    return {
      put: (request: string | { url: string }, response: Response) => {
        entries.set(key(request), response);
        return Promise.resolve();
      },
      match: (request: string | { url: string }) => Promise.resolve(entries.get(key(request))?.clone()),
    };
  };
  return {
    open: (name: string) => Promise.resolve(open(name)),
    keys: () => Promise.resolve([...stored.keys()]),
    delete: (name: string) => Promise.resolve(stored.delete(name)),
    match: (request: string | { url: string }, { cacheName }: { cacheName: string }) =>
      Promise.resolve(stored.get(cacheName)?.get(key(request))?.clone()),
  };
}

const page = (hash: string, focused = false): Page => ({
  url: `${ORIGIN}/${hash}`,
  focused,
  focus: vi.fn(),
  postMessage: vi.fn(),
});

/** Runs a handler and waits for what it asked the browser to wait for. */
async function fire(type: string, event: object = {}): Promise<void> {
  const waits: unknown[] = [];
  handlers[type]?.({ waitUntil: (work: unknown) => waits.push(work), ...event });
  await Promise.all(waits);
}

/** The worker's answer, or null when it leaves the request to the browser. */
async function load(path: string, mode = 'no-cors', method = 'GET'): Promise<string | null> {
  let answer: Promise<Response> | null = null;
  await fire('fetch', {
    request: { url: new URL(path, ORIGIN).href, mode, method },
    respondWith: (response: Promise<Response>) => {
      answer = response;
    },
  });
  return answer ? (await (answer as Promise<Response>)).text() : null;
}
const open = (path: string) => load(path, 'navigate');
const push = (payload: object) => fire('push', { data: { json: () => payload } });

beforeEach(() => {
  handlers = {};
  stored = new Map();
  pages = [];
  network = vi.fn((request) => Promise.resolve(new Response(`network ${key(request)}`)));
  showNotification = vi.fn(() => Promise.resolve());
  openWindow = vi.fn();
  badge = { setAppBadge: vi.fn(() => Promise.resolve()), clearAppBadge: vi.fn(() => Promise.resolve()) };
  const self = {
    location: { origin: ORIGIN },
    navigator: badge,
    registration: { showNotification },
    clients: { claim: vi.fn(), matchAll: () => Promise.resolve(pages), openWindow },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, handler: Handler) => {
      handlers[type] = handler;
    },
  };
  compileFunction(CODE, ['self', 'caches', 'fetch', 'Response', 'URL'])(self, cacheStorage(), network, Response, URL);
});

const offline = () => network.mockRejectedValue(new TypeError('offline'));

describe('what works offline', () => {
  it('the app opens from its last copy, and says so when there is none', async () => {
    offline();
    expect(await open('/')).toContain('No connection');

    network.mockResolvedValueOnce(new Response('the app'));
    expect(await open('/')).toBe('the app');
    expect(await open('/')).toBe('the app');
  });

  it('another page never replaces the copy of the app', async () => {
    network.mockResolvedValueOnce(new Response('the app'));
    await open('/');
    await open('/privacy');
    offline();
    expect(await open('/')).toBe('the app');
  });

  it('a build file is loaded once', async () => {
    await load('/static/assets/main-1.js');
    expect(await load('/static/assets/main-1.js')).toBe('network /static/assets/main-1.js');
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('a new version drops the files of the old one; the same version keeps them', async () => {
    const files = () => [...(stored.get('assets-v1')?.keys() ?? [])];
    network.mockResolvedValueOnce(new Response('version 1'));
    await open('/');
    await load('/static/assets/main-1.js');

    network.mockResolvedValueOnce(new Response('version 1'));
    await open('/');
    expect(files()).toEqual(['/static/assets/main-1.js']);

    network.mockResolvedValueOnce(new Response('version 2'));
    await open('/');
    await load('/static/assets/main-2.js');
    expect(files()).toEqual(['/static/assets/main-2.js']);
  });

  it('leaves the API, sign-in, other sites and anything but GET to the browser', async () => {
    expect(await load('/api/conversations')).toBeNull();
    expect(await open('/auth/todoist/callback')).toBeNull();
    expect(await load('https://other.example/static/assets/x.js')).toBeNull();
    expect(await load('/static/assets/main-1.js', 'no-cors', 'POST')).toBeNull();
  });

  it('an updated worker removes caches it no longer uses', async () => {
    stored.set('assets-v0', new Map());
    stored.set('assets-v1', new Map());
    await fire('activate');
    expect([...stored.keys()]).toEqual(['assets-v1']);
  });
});

describe('a push', () => {
  const PUSH = { title: 'Done', body: 'Your report', url: '/#/conversations/c1', tag: 't' };

  it('shows a notification and has every open window sync', async () => {
    pages = [page('#/planner', true), page('#/conversations/c1')];
    await push(PUSH);
    expect(showNotification).toHaveBeenCalledWith(
      'Done',
      expect.objectContaining({ body: 'Your report', tag: 't', data: { url: PUSH.url } })
    );
    for (const { postMessage } of pages) expect(postMessage).toHaveBeenCalledWith({ type: 'push-received' });
  });

  it('stays quiet while its chat is in front of the user', async () => {
    pages = [page('#/conversations/c1', true)];
    await push(PUSH);
    expect(showNotification).not.toHaveBeenCalled();
    expect(pages[0]?.postMessage).toHaveBeenCalledWith({ type: 'push-received' });
  });

  it('sets the unread count on the app icon, and clears it at zero', async () => {
    await push({ ...PUSH, badge: 3 });
    expect(badge.setAppBadge).toHaveBeenCalledWith(3);
    await push({ ...PUSH, badge: 0 });
    expect(badge.clearAppBadge).toHaveBeenCalledTimes(1);
  });

  it('shows plain text when the payload is not JSON', async () => {
    const data = {
      json: () => {
        throw new SyntaxError('not JSON');
      },
      text: () => 'hello',
    };
    await fire('push', { data });
    expect(showNotification).toHaveBeenCalledWith('Moneypenny', expect.objectContaining({ body: 'hello' }));
  });
});

describe('a tap on the notification', () => {
  const tap = () =>
    fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/#/conversations/c1' } } });

  it('brings the open app to the front and hands it the address', async () => {
    pages = [page('#/planner')];
    await tap();
    expect(pages[0]?.focus).toHaveBeenCalled();
    expect(pages[0]?.postMessage).toHaveBeenCalledWith({ type: 'push-navigate', url: '/#/conversations/c1' });
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens the app when it is closed', async () => {
    await tap();
    expect(openWindow).toHaveBeenCalledWith('/#/conversations/c1');
  });
});
