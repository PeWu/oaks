import { afterEach, expect, it, vi } from 'vitest';
import { createPlugin, type OaksPluginCallbacks } from './client.js';
import { createRenderController } from './helpers.js';
import type { ShellToPluginMessage, PluginToShellMessage } from './types.js';

const tick = () => new Promise<void>((r) => setImmediate(r));
function mount(callbacks: Partial<OaksPluginCallbacks<'simple'>>, syncDocumentLanguage?: boolean) {
  const sent: PluginToShellMessage[] = [];
  const port = {
    start: vi.fn(),
    close: vi.fn(),
    postMessage: (m: PluginToShellMessage) => sent.push(m),
    onmessage: (_ev: { data: ShellToPluginMessage }) => {},
  };
  const ready = { settingsSchema: { sections: [] }, supportedExports: [] };
  const handle = createPlugin<'simple'>(
    { onInit: () => ready, ...callbacks },
    { port: port as unknown as MessagePort, syncDocumentLanguage },
  );
  const send = (data: ShellToPluginMessage) => port.onmessage({ data });
  send({
    kind: 'notification',
    method: 'init',
    params: {
      protocolVersion: '1',
      paneId: 'pane',
      activeFormat: 'simple',
      locale: 'en',
      theme: 'light',
      rootPersonId: 'A',
      selectedPersonId: null,
      settings: {},
      pluginState: null,
      sourceInfo: { id: 's', label: 's', nativeFormat: 'simple', isEager: true },
    },
  });
  const select = (personId: string) =>
    send({ kind: 'notification', method: 'setSelectedPerson', params: { personId } });
  const requestExport = (requestId: string) =>
    send({ kind: 'request', method: 'export', requestId, params: { format: 'svg' } });
  return { send, select, sent, requestExport, handle };
}
afterEach(() => {
  vi.unstubAllGlobals();
});
it.each([undefined, false])('syncs locale before callbacks unless opted out (%s)', async (sync) => {
  const root = { lang: 'fr' };
  vi.stubGlobal('document', { documentElement: root });
  const seen: string[] = [];
  const onDestroy = vi.fn();
  const { send, handle } = mount(
    {
      async onInit() {
        seen.push(root.lang);
        await tick();
        return { settingsSchema: { sections: [] }, supportedExports: [] };
      },
      onLocaleChange() {
        seen.push(root.lang);
      },
      onDestroy,
    },
    sync,
  );
  for (const locale of ['pl', 'en'])
    send({ kind: 'notification', method: 'setLocale', params: { locale } });
  await tick();
  expect(seen).toEqual(sync === false ? ['fr', 'fr', 'fr'] : ['en', 'pl', 'en']);
  handle.destroy();
  handle.destroy();
  expect(onDestroy).toHaveBeenCalledOnce();
});

it('waits for prior state but handles export cancellation and RPC replies immediately', async () => {
  const painted: string[] = [];
  const { send, select, sent, requestExport, handle } = mount({
    async onSelectedPersonChange(id, ctx) {
      if (id === 'B') await ctx.getAll();
      painted.push(id!);
    },
    onExport(_format, _options, ctx, signal) {
      signal?.throwIfAborted();
      return { mimeType: 'image/svg+xml', data: ctx.init.selectedPersonId! };
    },
  });
  await tick();
  select('B');
  select('C');
  requestExport('cancel');
  requestExport('keep');
  send({ kind: 'notification', method: 'cancelRequest', params: { requestId: 'cancel' } });
  await tick();
  expect(sent).toContainEqual(
    expect.objectContaining({
      requestId: 'cancel',
      payload: expect.objectContaining({ ok: false }),
    }),
  );
  expect(sent.some((m) => m.kind === 'response' && m.requestId === 'keep')).toBe(false);
  const query = sent.find((m) => m.kind === 'request');
  if (query?.kind !== 'request') throw new Error('missing query');
  send({ kind: 'response', requestId: query.requestId, payload: { ok: true, result: {} } });
  await tick();
  expect(painted).toEqual(['B', 'C']);
  expect(sent).toContainEqual({
    kind: 'response',
    requestId: 'keep',
    payload: { ok: true, result: { mimeType: 'image/svg+xml', data: 'C' } },
  });
  handle.destroy();
});

it('lets nonblocking renders cancel B, paint C and export C despite late B', async () => {
  const controller = createRenderController();
  const painted: string[] = [];
  let current: Promise<string | undefined> = Promise.resolve(undefined);
  const { select, send, sent, requestExport, handle } = mount({
    onSelectedPersonChange(id, ctx) {
      current = controller.run(async (token) => {
        await ctx.getAll({ signal: token.signal });
        if (token.isCurrent()) painted.push(id!);
        return id!;
      });
      void current.catch((e) => ctx.reportFatalError(String(e)));
    },
    async onExport() {
      const value = await current;
      if (!value) throw new Error('superseded');
      return { mimeType: 'image/svg+xml', data: value };
    },
  });
  await tick();
  select('B');
  await tick();
  select('C');
  requestExport('svg');
  await tick();
  const ids = sent.flatMap((m) => (m.kind === 'request' ? [m.requestId] : []));
  expect(ids).toHaveLength(2);
  expect(sent).toContainEqual({
    kind: 'notification',
    method: 'cancelRequest',
    params: { requestId: ids[0] },
  });
  for (const requestId of ids.reverse()) {
    send({ kind: 'response', requestId, payload: { ok: true, result: {} } });
    await tick();
  }
  expect(painted).toEqual(['C']);
  expect(sent).toContainEqual({
    kind: 'response',
    requestId: 'svg',
    payload: { ok: true, result: { mimeType: 'image/svg+xml', data: 'C' } },
  });
  expect(sent.some((m) => m.kind === 'notification' && m.method === 'fatalError')).toBe(false);
  handle.destroy();
});

it('returns UNSUPPORTED_METHOD for unknown RPC requests, ignores duplicate init, and rejects export before init completes', async () => {
  const sent: PluginToShellMessage[] = [];
  const port = {
    start: vi.fn(),
    close: vi.fn(),
    postMessage: (m: PluginToShellMessage) => sent.push(m),
    onmessage: (_ev: { data: ShellToPluginMessage }) => {},
  };
  let releaseInit!: () => void;
  let initCalls = 0;
  let openLinkSignal: AbortController | null = null;
  const handle = createPlugin<'simple'>(
    {
      async onInit(_init, ctx) {
        initCalls++;
        openLinkSignal = new AbortController();
        const linkPromise = ctx.openPersonLink('I1', 'https://example.org', {
          signal: openLinkSignal.signal,
        });
        openLinkSignal.abort();
        await expect(linkPromise).rejects.toMatchObject({ code: 'CANCELLED' });
        await new Promise<void>((r) => {
          releaseInit = r;
        });
        return { settingsSchema: { sections: [] }, supportedExports: ['svg'] };
      },
      onExport() {
        return { mimeType: 'image/svg+xml', data: '<svg/>' };
      },
    },
    { port: port as unknown as MessagePort, forwardHostShortcuts: false },
  );

  const initMsg: ShellToPluginMessage = {
    kind: 'notification',
    method: 'init',
    params: {
      protocolVersion: '1',
      paneId: 'pane',
      activeFormat: 'simple',
      locale: 'en',
      theme: 'light',
      rootPersonId: 'A',
      selectedPersonId: null,
      settings: {},
      pluginState: null,
      sourceInfo: { id: 's', label: 's', nativeFormat: 'simple', isEager: true },
    },
  };
  port.onmessage({ data: initMsg });
  port.onmessage({ data: initMsg });
  // Export while onInit is still pending
  port.onmessage({
    data: { kind: 'request', requestId: 'early-exp', method: 'export', params: { format: 'svg' } },
  });
  // Unknown RPC method
  port.onmessage({
    data: {
      kind: 'request',
      requestId: 'unk-1',
      method: 'fitToView',
      params: {},
    } as unknown as ShellToPluginMessage,
  });
  await tick();
  expect(initCalls).toBe(1);
  expect(sent).toContainEqual({
    kind: 'response',
    requestId: 'early-exp',
    payload: {
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Plugin is not initialized yet' },
    },
  });
  expect(sent).toContainEqual({
    kind: 'response',
    requestId: 'unk-1',
    payload: {
      ok: false,
      error: { code: 'UNSUPPORTED_METHOD', message: 'Unknown RPC method: fitToView' },
    },
  });
  releaseInit();
  await tick();
  handle.destroy();
});
