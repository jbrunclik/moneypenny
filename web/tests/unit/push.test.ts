/**
 * Push on this device: turning it on and off, the state Settings shows, and
 * what a tapped notification does in an open app.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  api: { getVapidPublicKey: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn(), sendTest: vi.fn() },
  reload: vi.fn(),
  sync: vi.fn(),
}));
vi.mock('@/api/push', () => ({ push: m.api }));
vi.mock('@/core/conversation', () => ({ reloadCurrentConversation: m.reload }));
vi.mock('@/sync/SyncManager', () => ({ getSyncManager: () => ({ incrementalSync: m.sync }) }));

import type * as Push from '@/core/push';
import type { useStore as Store } from '@/state/store';

const ENDPOINT = 'https://push.example/device';
const KEYS = { p256dh: 'p', auth: 'a' };

let push: typeof Push;
let useStore: typeof Store;
let subscription: { endpoint: string; toJSON: () => object; unsubscribe: ReturnType<typeof vi.fn> } | null;
let subscribe: ReturnType<typeof vi.fn>;
let askPermission: ReturnType<typeof vi.fn>;
let registered: boolean;
let onWorkerMessage: (event: { data: unknown }) => void;

function permission(now: NotificationPermission, answer: NotificationPermission = now): void {
  askPermission = vi.fn(() => Promise.resolve(answer));
  vi.stubGlobal('Notification', { permission: now, requestPermission: askPermission });
}

const device = (json: object = { endpoint: ENDPOINT, keys: KEYS }) => ({
  endpoint: ENDPOINT,
  toJSON: () => json,
  unsubscribe: vi.fn(() => Promise.resolve(true)),
});

beforeEach(async () => {
  vi.resetModules(); // the worker listener installs once per module
  vi.clearAllMocks();
  subscription = null;
  registered = true;
  subscribe = vi.fn(() => Promise.resolve((subscription = device())));
  const registration = {
    scope: '/',
    pushManager: { getSubscription: () => Promise.resolve(subscription), subscribe },
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      ready: Promise.resolve(registration),
      register: vi.fn(() => {
        registered = true;
        return Promise.resolve(registration);
      }),
      getRegistration: () => Promise.resolve(registered ? registration : undefined),
      addEventListener: (_type: string, handler: typeof onWorkerMessage) => {
        onWorkerMessage = handler;
      },
    },
  });
  vi.stubGlobal('PushManager', class {});
  permission('default', 'granted');
  m.api.getVapidPublicKey.mockResolvedValue({ enabled: true, public_key: '-_8' });
  m.api.subscribe.mockResolvedValue({ success: true });
  m.api.unsubscribe.mockResolvedValue(undefined);
  push = await import('@/core/push');
  ({ useStore } = await import('@/state/store'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  window.history.replaceState(null, '', '/');
});

describe('turning notifications on', () => {
  it('subscribes with the server key and stores the device', async () => {
    expect(await push.enablePush()).toBe('subscribed');

    const options = subscribe.mock.calls[0]?.[0] as PushSubscriptionOptionsInit;
    expect(options.userVisibleOnly).toBe(true);
    // base64url: '-_8' is the bytes fb ff
    expect([...new Uint8Array(options.applicationServerKey as ArrayBuffer)]).toEqual([0xfb, 0xff]);
    expect(m.api.subscribe).toHaveBeenCalledWith({ endpoint: ENDPOINT, keys: KEYS });
  });

  it('registers the worker first when startup could not', async () => {
    registered = false;
    expect(await push.enablePush()).toBe('subscribed');
    expect(navigator.serviceWorker.register).toHaveBeenCalledWith('/sw.js');
  });

  it.each([
    ['denied', 'denied'],
    ['default', 'not-subscribed'],
  ] as const)('subscribes nothing when the answer is %s', async (answer, state) => {
    permission('default', answer);
    expect(await push.enablePush()).toBe(state);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('does not ask when the server has no push', async () => {
    m.api.getVapidPublicKey.mockResolvedValue({ enabled: false, public_key: null });
    expect(await push.enablePush()).toBe('server-disabled');
    expect(askPermission).not.toHaveBeenCalled();
  });

  it('is not on when the browser gave no keys, and fails when the server did not store it', async () => {
    subscribe.mockResolvedValueOnce(device({ endpoint: ENDPOINT }));
    expect(await push.enablePush()).toBe('not-subscribed');
    expect(m.api.subscribe).not.toHaveBeenCalled();

    m.api.subscribe.mockRejectedValue(new Error('offline'));
    await expect(push.enablePush()).rejects.toThrow('offline');
  });
});

describe('turning notifications off', () => {
  it('unsubscribes the device and tells the server, or only the device when offline', async () => {
    const mine = (subscription = device());
    m.api.unsubscribe.mockRejectedValue(new Error('offline'));

    expect(await push.disablePush()).toBe('not-subscribed');
    expect(mine.unsubscribe).toHaveBeenCalled();
    expect(m.api.unsubscribe).toHaveBeenCalledWith(ENDPOINT);
  });

  it('has nothing to do on a device that was never on', async () => {
    expect(await push.disablePush()).toBe('not-subscribed');
    expect(m.api.unsubscribe).not.toHaveBeenCalled();
  });
});

describe('the state Settings shows', () => {
  it('follows the subscription, the permission and the server', async () => {
    expect(await push.getPushState()).toBe('not-subscribed');
    subscription = device();
    expect(await push.getPushState()).toBe('subscribed');
    permission('denied');
    expect(await push.getPushState()).toBe('denied');
    m.api.getVapidPublicKey.mockRejectedValue(new Error('offline'));
    expect(await push.getPushState()).toBe('server-disabled');
  });

  it('asks an iPhone to install the app, and says other browsers cannot', async () => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(await push.getPushState()).toBe('unsupported');
    expect(await push.disablePush()).toBe('unsupported');

    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone)');
    expect(await push.getPushState()).toBe('ios-needs-install');
    expect(await push.enablePush()).toBe('ios-needs-install');
    agent.mockRestore();
  });
});

describe('at startup', () => {
  it('stores this device again, so a changed endpoint heals', async () => {
    subscription = device();
    await push.resyncPushSubscription();
    expect(m.api.subscribe).toHaveBeenCalledWith({ endpoint: ENDPOINT, keys: KEYS });
  });

  it('sends nothing for a device that is off, and never fails the start', async () => {
    await push.resyncPushSubscription();
    expect(m.api.subscribe).not.toHaveBeenCalled();

    subscription = device();
    m.api.subscribe.mockRejectedValue(new Error('offline'));
    await expect(push.resyncPushSubscription()).resolves.toBeUndefined();
  });
});

describe('a message from the worker', () => {
  it('syncs at once when a push arrived, and ignores anything unknown', async () => {
    await push.registerServiceWorker();
    onWorkerMessage({ data: { type: 'something-else' } });
    onWorkerMessage({ data: null });
    expect(m.sync).not.toHaveBeenCalled();

    onWorkerMessage({ data: { type: 'push-received' } });
    expect(m.sync).toHaveBeenCalledTimes(1);
  });
});

describe('a tapped notification in an open app', () => {
  const tap = (url: string) => onWorkerMessage({ data: { type: 'push-navigate', url } });

  it('goes to its chat', async () => {
    await push.registerServiceWorker();
    tap('/#/conversations/c1');
    expect(window.location.hash).toBe('#/conversations/c1');
    expect(m.reload).not.toHaveBeenCalled();
  });

  it('reloads the chat when it is already open', async () => {
    window.history.replaceState(null, '', '/#/conversations/c1');
    useStore.setState({
      currentConversation: { id: 'c1', title: 'c1', model: 'm', created_at: '', updated_at: '' },
    });
    await push.registerServiceWorker();
    tap('/#/conversations/c1');
    await vi.waitFor(() => expect(m.sync).toHaveBeenCalled());
    expect(m.reload).toHaveBeenCalledWith('c1');
  });
});
