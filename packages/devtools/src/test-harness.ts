import {
  OAKS_PROTOCOL_VERSION,
  type DataFormat,
  type ExportFormat,
  type ExportOptions,
  type ExportResult,
  type FormatPayload,
  type GedcomData,
  type GetAncestorsParams,
  type GetDescendantsParams,
  type GetMediaParams,
  type GetPeopleParams,
  type HostShortcutEvent,
  type HubData,
  type InitPayload,
  type MediaResponse,
  type OpenPersonLinkResult,
  type PluginState,
  type PluginToShellMessage,
  type ProtocolError,
  type QueryCapability,
  type ReadyPayload,
  type SettingsSchema,
  type SettingsValues,
  type ShellToPluginMessage,
  type SimpleData,
  type SubgraphResponse,
  type ThemeMode,
  type WikiTreeData,
} from '@oaksjs/plugin';

export interface RecordedQueryCall {
  method:
    'getPeople' | 'getAncestors' | 'getDescendants' | 'getAll' | 'getMedia' | 'openPersonLink';
  params: unknown;
  requestId: string;
}

export interface MockPluginHostOptions<F extends DataFormat = 'simple'> {
  /** Data format advertised in `init.activeFormat`. Defaults to `'simple'`. */
  dataFormat?: F;
  /** Default subgraph returned by query RPCs when no per-method handler is provided. */
  defaultData?: FormatPayload<F>;
  /** Default `complete` flag on subgraph responses. Defaults to `true` for `getAll`, `false` for scoped queries. */
  defaultComplete?: boolean;
  /** Default `sourceInfo` in `init`. */
  sourceInfo?: Partial<InitPayload['sourceInfo']>;
  /** Optional allowlist mirroring `manifest.capabilities.queries`; undeclared query RPCs fail with `FORBIDDEN`. */
  allowedQueries?: readonly QueryCapability[];
  onGetPeople?: (
    params: GetPeopleParams,
    signal: AbortSignal,
  ) => Promise<SubgraphResponse<FormatPayload<F>>> | SubgraphResponse<FormatPayload<F>>;
  onGetAncestors?: (
    params: GetAncestorsParams,
    signal: AbortSignal,
  ) => Promise<SubgraphResponse<FormatPayload<F>>> | SubgraphResponse<FormatPayload<F>>;
  onGetDescendants?: (
    params: GetDescendantsParams,
    signal: AbortSignal,
  ) => Promise<SubgraphResponse<FormatPayload<F>>> | SubgraphResponse<FormatPayload<F>>;
  onGetAll?: (
    signal: AbortSignal,
  ) => Promise<SubgraphResponse<FormatPayload<F>>> | SubgraphResponse<FormatPayload<F>>;
  onGetMedia?: (
    params: GetMediaParams,
    signal: AbortSignal,
  ) => Promise<MediaResponse> | MediaResponse;
  onOpenPersonLink?: (params: {
    personId: string;
    url: string;
  }) => Promise<OpenPersonLinkResult> | OpenPersonLinkResult;
}

export interface MockPluginHost<F extends DataFormat = 'simple'> {
  /** Pass this `MessagePort` to `createPlugin(callbacks, { port: host.port })`. */
  readonly port: MessagePort;
  /** Recorded query RPC calls made by the plugin. */
  readonly queries: RecordedQueryCall[];
  /** Recorded `selectPerson` notifications from the plugin. */
  readonly selectedPeople: Array<string | null>;
  /** Recorded `requestRootPerson` notifications from the plugin. */
  readonly rootRequests: string[];
  /** Recorded `updatePluginState` payloads from the plugin. */
  readonly pluginStates: PluginState[];
  /** Recorded `updateSettingsSchema` payloads from the plugin. */
  readonly settingsSchemas: SettingsSchema[];
  /** Recorded `fatalError` notifications from the plugin. */
  readonly fatalErrors: Array<{ message: string; stack?: string }>;
  /** Recorded `hostShortcut` notifications forwarded from the plugin. */
  readonly hostShortcuts: HostShortcutEvent[];
  /** Recorded `cancelRequest` IDs sent by the plugin. */
  readonly cancelledRequestIds: string[];

  /** Resolves once the plugin posts its `booted` notification. */
  waitForBooted(): Promise<void>;
  /** Register before the action. Only future updateSettingsSchema notifications count. */
  waitForSettingsSchema(
    predicate?: (schema: SettingsSchema) => boolean,
    timeoutMs?: number,
  ): Promise<SettingsSchema>;
  /** Sends `init` and resolves with the plugin's `ReadyPayload` (or rejects on `fatalError`). */
  init(overrides?: Partial<InitPayload>): Promise<ReadyPayload>;
  /** Sends `setRootPerson` and waits a macrotask turn. */
  setRootPerson(personId: string | null): Promise<void>;
  /** Sends `setSelectedPerson` and waits a macrotask turn. */
  setSelectedPerson(personId: string | null): Promise<void>;
  /** Sends `setSettings` and waits a macrotask turn. */
  setSettings(settings: SettingsValues): Promise<void>;
  /** Sends `setLocale` and waits a macrotask turn. */
  setLocale(locale: string): Promise<void>;
  /** Sends `setTheme` and waits a macrotask turn. */
  setTheme(theme: ThemeMode): Promise<void>;
  /** Sends an `export` RPC request and resolves with the plugin's `ExportResult`. */
  exportChart(format: ExportFormat, options?: ExportOptions): Promise<ExportResult>;
  /** Yields for a delay; this does not acknowledge delivery or callback completion. */
  flush(ms?: number): Promise<void>;
  /** Closes both ports and aborts any in-flight mock query handlers. */
  close(): void;
}

function emptyPayloadForFormat<F extends DataFormat>(format: F): FormatPayload<F> {
  if (format === 'hub') {
    return {
      people: [],
      families: [],
      places: [],
      sources: [],
      media: [],
    } satisfies HubData as unknown as FormatPayload<F>;
  }
  if (format === 'gedcom') {
    return {
      records: [],
    } satisfies GedcomData as unknown as FormatPayload<F>;
  }
  if (format === 'wikitree') {
    return {
      people: [],
    } satisfies WikiTreeData as unknown as FormatPayload<F>;
  }
  return {
    individuals: [],
    families: [],
  } satisfies SimpleData as unknown as FormatPayload<F>;
}

function isProtocolError(err: unknown): err is ProtocolError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    'message' in err &&
    typeof (err as ProtocolError).code === 'string' &&
    typeof (err as ProtocolError).message === 'string'
  );
}

/**
 * Lightweight `MessageChannel`-based OAKS v1 host test harness for Vitest.
 * Pass `host.port` to `createPlugin(callbacks, { port: host.port })` to test
 * plugin lifecycle, queries, cancellation, exports, and teardown without an iframe.
 */
export function createMockPluginHost<F extends DataFormat = 'simple'>(
  options: MockPluginHostOptions<F> = {},
): MockPluginHost<F> {
  const dataFormat = (options.dataFormat ?? 'simple') as F;
  const channel = new MessageChannel();
  const hostPort = channel.port1;
  const pluginPort = channel.port2;

  const queries: RecordedQueryCall[] = [];
  const selectedPeople: Array<string | null> = [];
  const rootRequests: string[] = [];
  const pluginStates: PluginState[] = [];
  const settingsSchemas: SettingsSchema[] = [];
  const fatalErrors: Array<{ message: string; stack?: string }> = [];
  const hostShortcuts: HostShortcutEvent[] = [];
  const cancelledRequestIds: string[] = [];
  const allowedQueriesSet: ReadonlySet<QueryCapability> | null = options.allowedQueries
    ? new Set(options.allowedQueries)
    : null;

  const activeAborts = new Map<string, AbortController>();
  const pendingExports = new Map<
    string,
    { resolve: (res: ExportResult) => void; reject: (err: Error) => void }
  >();

  let booted = false;
  let resolveBooted: (() => void) | null = null;
  const bootedPromise = new Promise<void>((resolve) => {
    resolveBooted = resolve;
  });

  let readyWaiter: {
    resolve: (ready: ReadyPayload) => void;
    reject: (err: Error) => void;
  } | null = null;

  const schemaWaiters = new Set<{
    receive(schema: SettingsSchema): void;
    reject(error: unknown): void;
  }>();
  let initializing = false;
  let exportSeq = 0;
  let closed = false;

  function assertOpen() {
    if (closed) throw new Error('Mock host closed');
  }
  async function waitForBooted() {
    assertOpen();
    if (!booted) await bootedPromise;
    assertOpen();
  }
  const post = (msg: ShellToPluginMessage) => {
    assertOpen();
    hostPort.postMessage(msg);
  };

  const defaultSubgraph = (isGetAll: boolean): SubgraphResponse<FormatPayload<F>> => ({
    format: dataFormat,
    data: options.defaultData ?? emptyPayloadForFormat(dataFormat),
    complete: options.defaultComplete ?? isGetAll,
  });

  hostPort.onmessage = async (ev: MessageEvent<PluginToShellMessage>) => {
    if (closed) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.kind === 'notification') {
      switch (msg.method) {
        case 'booted':
          booted = true;
          resolveBooted?.();
          break;
        case 'ready':
          if (readyWaiter) {
            const w = readyWaiter;
            readyWaiter = null;
            w.resolve(msg.params);
          }
          break;
        case 'selectPerson':
          selectedPeople.push(msg.params.personId);
          break;
        case 'requestRootPerson':
          rootRequests.push(msg.params.personId);
          break;
        case 'updatePluginState':
          pluginStates.push(msg.params.pluginState);
          break;
        case 'updateSettingsSchema':
          settingsSchemas.push(msg.params.settingsSchema);
          for (const waiter of [...schemaWaiters]) waiter.receive(msg.params.settingsSchema);
          break;
        case 'fatalError':
          fatalErrors.push(msg.params);
          if (readyWaiter) {
            const w = readyWaiter;
            readyWaiter = null;
            w.reject(new Error(`Plugin fatalError during init: ${msg.params.message}`));
          }
          break;
        case 'hostShortcut':
          hostShortcuts.push(msg.params);
          break;
        case 'cancelRequest': {
          cancelledRequestIds.push(msg.params.requestId);
          const ctrl = activeAborts.get(msg.params.requestId);
          if (ctrl) {
            ctrl.abort();
            activeAborts.delete(msg.params.requestId);
          }
          break;
        }
      }
      return;
    }

    if (msg.kind === 'response') {
      const waiter = pendingExports.get(msg.requestId);
      if (!waiter) return;
      pendingExports.delete(msg.requestId);
      if (msg.payload.ok) {
        waiter.resolve(msg.payload.result as ExportResult);
      } else {
        waiter.reject(new Error(`${msg.payload.error.code}: ${msg.payload.error.message}`));
      }
      return;
    }

    if (msg.kind === 'request') {
      queries.push({ method: msg.method, params: msg.params, requestId: msg.requestId });
      if (
        allowedQueriesSet &&
        (msg.method === 'getPeople' ||
          msg.method === 'getAncestors' ||
          msg.method === 'getDescendants' ||
          msg.method === 'getAll') &&
        !allowedQueriesSet.has(msg.method)
      ) {
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: {
            ok: false,
            error: {
              code: 'FORBIDDEN',
              message: `Query method "${msg.method}" is not declared in allowedQueries`,
            },
          },
        });
        return;
      }
      const ctrl = new AbortController();
      activeAborts.set(msg.requestId, ctrl);

      try {
        let result: unknown;
        switch (msg.method) {
          case 'getPeople':
            result = options.onGetPeople
              ? await options.onGetPeople(msg.params, ctrl.signal)
              : defaultSubgraph(false);
            break;
          case 'getAncestors':
            result = options.onGetAncestors
              ? await options.onGetAncestors(msg.params, ctrl.signal)
              : defaultSubgraph(false);
            break;
          case 'getDescendants':
            result = options.onGetDescendants
              ? await options.onGetDescendants(msg.params, ctrl.signal)
              : defaultSubgraph(false);
            break;
          case 'getAll':
            result = options.onGetAll ? await options.onGetAll(ctrl.signal) : defaultSubgraph(true);
            break;
          case 'getMedia':
            result = options.onGetMedia
              ? await options.onGetMedia(msg.params, ctrl.signal)
              : { mimeType: 'image/png', data: new ArrayBuffer(0) };
            break;
          case 'openPersonLink':
            result = options.onOpenPersonLink
              ? await options.onOpenPersonLink(msg.params)
              : { opened: true };
            break;
          default: {
            const rawReq = msg as { requestId: string; method?: unknown };
            activeAborts.delete(rawReq.requestId);
            post({
              kind: 'response',
              requestId: rawReq.requestId,
              payload: {
                ok: false,
                error: {
                  code: 'UNSUPPORTED_METHOD',
                  message: `Unknown RPC method: ${String(rawReq.method)}`,
                },
              },
            });
            return;
          }
        }
        activeAborts.delete(msg.requestId);
        if (ctrl.signal.aborted || closed) return;
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: { ok: true, result } as ShellToPluginMessage extends { payload: infer P }
            ? P
            : never,
        } as ShellToPluginMessage);
      } catch (err) {
        activeAborts.delete(msg.requestId);
        if (ctrl.signal.aborted || closed) return;
        const error: ProtocolError = isProtocolError(err)
          ? err
          : {
              code: 'INTERNAL_ERROR',
              message: err instanceof Error ? err.message : String(err),
            };
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: { ok: false, error },
        });
      }
    }
  };

  hostPort.start();

  const flush = async (ms = 20) => {
    assertOpen();
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  };

  return {
    port: pluginPort,
    queries,
    selectedPeople,
    rootRequests,
    pluginStates,
    settingsSchemas,
    fatalErrors,
    hostShortcuts,
    cancelledRequestIds,

    waitForBooted,
    waitForSettingsSchema(predicate = () => true, timeoutMs = 2000) {
      return new Promise<SettingsSchema>((resolve, reject) => {
        assertOpen();
        let observed = 0;
        const cleanup = () => {
          clearTimeout(timer);
          schemaWaiters.delete(waiter);
        };
        const waiter = {
          receive(schema: SettingsSchema) {
            observed++;
            try {
              if (!predicate(schema)) return;
              cleanup();
              resolve(schema);
            } catch (error) {
              waiter.reject(error);
            }
          },
          reject(error: unknown) {
            cleanup();
            reject(error);
          },
        };
        const timer = setTimeout(
          () =>
            waiter.reject(
              new Error(
                `Timed out after ${timeoutMs}ms waiting for matching updateSettingsSchema (${observed} received)`,
              ),
            ),
          timeoutMs,
        );
        schemaWaiters.add(waiter);
      });
    },

    async init(overrides: Partial<InitPayload> = {}) {
      assertOpen();
      if (initializing) throw new Error('Mock host init already pending');
      initializing = true;
      try {
        await waitForBooted();
        assertOpen();
        const payload: InitPayload = {
          protocolVersion: OAKS_PROTOCOL_VERSION,
          paneId: 'test-pane',
          activeFormat: dataFormat,
          locale: 'en',
          theme: 'light',
          rootPersonId: null,
          selectedPersonId: null,
          settings: {},
          pluginState: null,
          sourceInfo: {
            id: 'test-source',
            label: 'Test Tree',
            nativeFormat: dataFormat,
            isEager: true,
            ...options.sourceInfo,
          },
          ...overrides,
        };
        const promise = new Promise<ReadyPayload>((resolve, reject) => {
          readyWaiter = { resolve, reject };
        });
        post({ kind: 'notification', method: 'init', params: payload });
        return await promise;
      } finally {
        initializing = false;
        readyWaiter = null;
      }
    },

    async setRootPerson(personId) {
      post({ kind: 'notification', method: 'setRootPerson', params: { personId } });
      await flush();
    },

    async setSelectedPerson(personId) {
      post({ kind: 'notification', method: 'setSelectedPerson', params: { personId } });
      await flush();
    },

    async setSettings(settings) {
      post({ kind: 'notification', method: 'setSettings', params: { settings } });
      await flush();
    },

    async setLocale(locale) {
      post({ kind: 'notification', method: 'setLocale', params: { locale } });
      await flush();
    },

    async setTheme(theme) {
      post({ kind: 'notification', method: 'setTheme', params: { theme } });
      await flush();
    },

    async exportChart(format, opts) {
      assertOpen();
      const requestId = `exp_${++exportSeq}`;
      return new Promise<ExportResult>((resolve, reject) => {
        pendingExports.set(requestId, { resolve, reject });
        post({
          kind: 'request',
          requestId,
          method: 'export',
          params: { format, options: opts },
        });
      });
    },

    flush,

    close() {
      if (closed) return;
      closed = true;
      // Wake boot subscribers to check closed without rejecting an unobserved promise.
      resolveBooted?.();
      const error = new Error('Mock host closed');
      readyWaiter?.reject(error);
      readyWaiter = null;
      for (const waiter of schemaWaiters) waiter.reject(error);
      for (const ctrl of activeAborts.values()) ctrl.abort();
      activeAborts.clear();
      for (const waiter of pendingExports.values()) {
        waiter.reject(new Error('Mock host closed'));
      }
      pendingExports.clear();
      try {
        hostPort.close();
      } catch {
        // ignore
      }
      try {
        pluginPort.close();
      } catch {
        // ignore
      }
    },
  };
}
