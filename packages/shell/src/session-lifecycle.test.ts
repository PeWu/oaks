import { afterEach, expect, it, vi } from 'vitest';
import type { DataSource } from './datasource-interface.js';
import { MediaProxy } from './media-proxy.js';
import { PaneSession } from './pane-session.js';

it.each(['old-first', 'new-first', 'abort'])(
  'does not repopulate invalidated media (%s)',
  async (order) => {
    const proxy = new MediaProxy();
    const asset = (size: number) => ({ mimeType: 'image/png', data: new ArrayBuffer(size) });
    let release!: () => void;
    const old = {
      id: 'shared',
      getMedia: () =>
        new Promise((resolve) => {
          release = () => resolve(asset(10));
        }),
    } as unknown as DataSource;
    const getMedia = vi.fn(async () => asset(20));
    const next = { id: 'shared', getMedia } as unknown as DataSource;
    const ac = new AbortController();
    const params = { mediaId: 'M' };
    const pending = proxy.resolve(old, params, ac.signal);
    if (order === 'abort') ac.abort();
    else proxy.clear();
    if (order === 'new-first') await proxy.resolve(next, params);
    release();
    await pending;
    expect((await proxy.resolve(next, params))?.data.byteLength).toBe(20);
    expect(getMedia).toHaveBeenCalledTimes(1);
    expect(proxy.cachedBytes).toBe(20);
    expect(proxy.entryCount).toBe(1);
  },
);

// Deterministic transfers: deliver either booted notification before the other.
class TestPort {
  onmessage?: (ev: { data: unknown }) => void;
  start = vi.fn();
  close = vi.fn();
  postMessage = vi.fn();
  send(data: unknown) {
    this.onmessage?.({ data });
  }
}
function mount(
  source: Partial<DataSource> = {},
  extraOpts: Partial<ConstructorParameters<typeof PaneSession>[0]> = {},
) {
  const ports: TestPort[] = [];
  vi.stubGlobal(
    'MessageChannel',
    class {
      port1 = new TestPort();
      port2 = {};
      constructor() {
        ports.push(this.port1);
      }
    },
  );
  const iframe = {
    style: {},
    setAttribute: vi.fn(),
    remove: vi.fn(),
    contentWindow: { postMessage: vi.fn() },
    onload: () => {},
  };
  vi.stubGlobal('document', { createElement: () => iframe });
  let receive!: (ev: unknown) => void;
  vi.stubGlobal('window', {
    addEventListener: (_: string, fn: typeof receive) => {
      receive = fn;
    },
    removeEventListener: vi.fn(),
  });
  const windowOpener = vi.fn(() => false),
    onPopupBlocked = vi.fn();
  const pane = new PaneSession({
    paneId: 'p',
    rootPersonId: 'A',
    selectedPersonId: null,
    locale: 'en',
    container: { replaceChildren: vi.fn() } as unknown as HTMLElement,
    dataSource: { nativeFormat: 'simple', getSourceInfo: () => ({}), ...source } as DataSource,
    windowOpener,
    callbacks: { onPopupBlocked },
    ...extraOpts,
  });
  const ready = pane.mountDevMode({ url: 'http://localhost:5174', supportedFormats: ['simple'] });
  const devReady = () =>
    receive({ source: iframe.contentWindow, data: { type: 'oaks:dev-ready' } });
  return {
    ports,
    pane,
    ready,
    devReady,
    load: () => iframe.onload(),
    windowOpener,
    onPopupBlocked,
  };
}
afterEach(() => vi.unstubAllGlobals());
const booted = { kind: 'notification', method: 'booted' };
const readyMessage = {
  kind: 'notification',
  method: 'ready',
  params: { settingsSchema: { sections: [] }, supportedExports: [] },
};
it.each(['load', 'retry', 'dev-first'])('initializes one dev port (%s wins)', async (winner) => {
  const { ports, pane, ready, devReady, load } = mount();
  if (winner === 'dev-first') devReady();
  load();
  if (winner !== 'dev-first') {
    devReady();
    devReady();
  }
  expect(ports).toHaveLength(winner === 'dev-first' ? 1 : 2);
  const active = ports[winner === 'retry' ? 1 : 0]!;
  active.send(booted);
  for (const port of ports) {
    port.send(booted);
    if (port !== active) {
      expect(port.close).toHaveBeenCalledOnce();
      expect(port.postMessage).not.toHaveBeenCalled();
    }
  }
  expect(active.postMessage).toHaveBeenCalledOnce();
  expect(active.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'notification',
      method: 'init',
      params: expect.objectContaining({
        hostCapabilities: {
          notifications: ['hostShortcut'],
          features: ['rpc.unsupportedMethod'],
        },
      }),
    }),
  );
  active.send(readyMessage);
  await ready;
  pane.destroy();
  expect(active.close).toHaveBeenCalledOnce();
});

it.each(['primary', 'extra', 'live'])('guards deferred link lookup (%s)', async (stage) => {
  const url = 'https://example.org/';
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const extra = vi.fn(async () => {
    if (stage === 'extra') await gate;
    return [url];
  });
  const { ports, pane, ready, load, windowOpener, onPopupBlocked } = mount({
    getPersonUrl: async () => {
      if (stage === 'primary') await gate;
      return url;
    },
    getPersonWebLinks: extra,
  });
  load();
  const port = ports[0]!;
  port.send(booted);
  port.send(readyMessage);
  await ready;
  port.send({
    kind: 'request',
    method: 'openPersonLink',
    requestId: 'link',
    params: { personId: 'A', url },
  });
  await Promise.resolve();
  if (stage !== 'live') pane.destroy();
  release();
  await new Promise((r) => setImmediate(r));
  expect(extra).toHaveBeenCalledTimes(stage === 'primary' ? 0 : 1);
  expect(windowOpener).toHaveBeenCalledTimes(stage === 'live' ? 1 : 0);
  expect(onPopupBlocked).toHaveBeenCalledTimes(stage === 'live' ? 1 : 0);
  if (stage === 'live') pane.destroy();
});

it.each([
  [true, 'dataset', 1],
  [false, 'dataset', 2],
  [true, undefined, 2],
] as const)('scopes getAll for eager=%s scope=%s', async (isEager, getAllScope, calls) => {
  const getAll = vi.fn(async () => ({
    format: 'simple' as const,
    data: { individuals: [], families: [] },
    complete: isEager,
  }));
  const { ports, pane, ready, load } = mount({ isEager, getAllScope, getAll });
  load();
  const port = ports[0]!;
  port.send(booted);
  port.send(readyMessage);
  await ready;
  for (const id of ['A', 'B']) {
    pane.setRootPerson(id);
    port.send({ kind: 'request', method: 'getAll', requestId: id, params: {} });
    await Promise.resolve();
    expect(port.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: id, payload: expect.objectContaining({ ok: true }) }),
    );
  }
  expect(getAll).toHaveBeenCalledTimes(calls);
  pane.destroy();
});

it('hardens inbound frames, forwards hostCapabilities, caps concurrency, and does not mutate root on requestRootPerson', async () => {
  const roots: string[] = [];
  const selected: Array<string | null> = [];
  const signals: AbortSignal[] = [];
  const resolvers: Array<() => void> = [];
  const getAll = vi.fn(
    (opts?: { signal?: AbortSignal; rootPersonId?: string }) =>
      new Promise<{
        format: 'simple';
        data: { individuals: never[]; families: never[] };
        complete: boolean;
      }>((resolve) => {
        if (opts?.signal) signals.push(opts.signal);
        resolvers.push(() =>
          resolve({ format: 'simple', data: { individuals: [], families: [] }, complete: false }),
        );
      }),
  );
  const { ports, pane, ready, load } = mount(
    { isEager: false, getAll },
    {
      hostCapabilities: { rpcs: ['searchPeople'], features: ['test'] },
      maxConcurrentRequests: 1,
      callbacks: {
        onRequestRootPerson: (id) => roots.push(id),
        onSelectPerson: (id) => selected.push(id),
        onProtocolMessage: () => {},
      },
    },
  );
  load();
  const port = ports[0]!;
  port.send(booted);
  expect(port.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'notification',
      method: 'init',
      params: expect.objectContaining({
        hostCapabilities: {
          rpcs: ['searchPeople'],
          notifications: ['hostShortcut'],
          features: ['rpc.unsupportedMethod', 'test'],
        },
      }),
    }),
  );

  // Malformed ready is ignored
  port.send({ kind: 'notification', method: 'ready', params: { bad: true } });
  expect(pane.currentState).toBe('booting');

  port.send(readyMessage);
  await ready;

  // Malformed response / selectPerson do not throw
  port.send({ kind: 'response', requestId: 's_exp_1', payload: null });
  port.send({ kind: 'notification', method: 'selectPerson', params: { personId: 123 } });
  expect(selected).toEqual([]);

  // requestRootPerson notifies callback without mutating internal rootPersonId
  port.send({ kind: 'notification', method: 'requestRootPerson', params: { personId: 'B' } });
  expect(roots).toEqual(['B']);
  port.send({ kind: 'request', method: 'getAll', requestId: 'r1', params: {} });
  expect(getAll).toHaveBeenLastCalledWith(expect.objectContaining({ rootPersonId: 'A' }));

  // Exceeding maxConcurrentRequests returns RATE_LIMITED
  port.send({ kind: 'request', method: 'getAll', requestId: 'r2', params: {} });
  expect(port.postMessage).toHaveBeenLastCalledWith({
    kind: 'response',
    requestId: 'r2',
    payload: {
      ok: false,
      error: { code: 'RATE_LIMITED', message: 'Too many concurrent requests', retryable: true },
    },
  });

  // Duplicate requestId aborts prior controller
  port.send({ kind: 'request', method: 'getAll', requestId: 'r1', params: {} });
  expect(signals[0]?.aborted).toBe(true);
  resolvers.forEach((fn) => fn());
  await new Promise((r) => setImmediate(r));

  // Unknown RPC returns UNSUPPORTED_METHOD
  port.send({ kind: 'request', method: 'futureRpc', requestId: 'u1', params: {} });
  await Promise.resolve();
  expect(port.postMessage).toHaveBeenLastCalledWith({
    kind: 'response',
    requestId: 'u1',
    payload: {
      ok: false,
      error: { code: 'UNSUPPORTED_METHOD', message: 'Unknown RPC method: futureRpc' },
    },
  });
  pane.destroy();
});
