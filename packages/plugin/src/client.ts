import {
  OAKS_PROTOCOL_VERSION,
  type DataFormat,
  type ExportFormat,
  type ExportOptions,
  type ExportResult,
  type FormatPayload,
  type GetAncestorsParams,
  type GetDescendantsParams,
  type GetMediaParams,
  type GetPeopleParams,
  type InitPayload,
  type MediaResponse,
  type OaksBootstrapMessage,
  type OpenPersonLinkResult,
  type PluginState,
  type PluginToShellMessage,
  type PluginToShellNotification,
  type ProtocolError,
  type ReadyPayload,
  type RpcResult,
  type SettingsSchema,
  type SettingsValues,
  type ShellToPluginMessage,
  type ShellToPluginNotification,
  type SubgraphResponse,
  type ThemeMode,
} from './types.js';

/** Error thrown by plugin RPC calls when the shell responds with a `ProtocolError`. */
export class OaksProtocolError extends Error {
  readonly code: ProtocolError['code'];
  readonly retryable: boolean;

  constructor(err: ProtocolError) {
    super(err.message);
    this.name = 'OaksProtocolError';
    this.code = err.code;
    this.retryable = Boolean(err.retryable);
  }
}

/** Optional per-call controls (such as cancellation) for plugin RPC queries. */
export interface QueryCallOptions {
  signal?: AbortSignal;
}

/** Runtime API passed to plugin callbacks for querying data, loading media, and notifying the shell. */
export interface OaksPluginContext<F extends DataFormat = DataFormat> {
  readonly init: InitPayload;
  getPeople(
    params: GetPeopleParams,
    options?: QueryCallOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;
  getAncestors(
    params: GetAncestorsParams,
    options?: QueryCallOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;
  getDescendants(
    params: GetDescendantsParams,
    options?: QueryCallOptions,
  ): Promise<SubgraphResponse<FormatPayload<F>>>;
  getAll(options?: QueryCallOptions): Promise<SubgraphResponse<FormatPayload<F>>>;
  getMedia(params: GetMediaParams, options?: QueryCallOptions): Promise<MediaResponse>;
  /**
   * Fetches media bytes through the shell, wraps them in a local `blob:` URL,
   * and tracks the URL for automatic `URL.revokeObjectURL` cleanup on destroy.
   */
  getMediaObjectUrl(
    mediaId: string,
    options?: { maxWidth?: number; maxHeight?: number; signal?: AbortSignal },
  ): Promise<string>;
  revokeMediaObjectUrl(url: string): void;
  openPersonLink(
    personId: string,
    url: string,
    options?: QueryCallOptions,
  ): Promise<OpenPersonLinkResult>;
  selectPerson(personId: string | null): void;
  setRootPerson(personId: string): void;
  setPluginState(state: PluginState): void;
  setSettingsSchema(schema: SettingsSchema): void;
  reportFatalError(message: string, stack?: string): void;
}

/** Lifecycle and event callbacks registered by a plugin via `createPlugin`. */
export interface OaksPluginCallbacks<F extends DataFormat = DataFormat> {
  /** Return initial localized settingsSchema & supportedExports (can be async). */
  onInit: (init: InitPayload, ctx: OaksPluginContext<F>) => ReadyPayload | Promise<ReadyPayload>;
  onRootPersonChange?: (personId: string | null, ctx: OaksPluginContext<F>) => void | Promise<void>;
  onSelectedPersonChange?: (
    personId: string | null,
    ctx: OaksPluginContext<F>,
  ) => void | Promise<void>;
  onSettingsChange?: (settings: SettingsValues, ctx: OaksPluginContext<F>) => void | Promise<void>;
  onLocaleChange?: (locale: string, ctx: OaksPluginContext<F>) => void | Promise<void>;
  onThemeChange?: (theme: ThemeMode, ctx: OaksPluginContext<F>) => void | Promise<void>;
  onExport?: (
    format: ExportFormat,
    options: ExportOptions | undefined,
    ctx: OaksPluginContext<F>,
    signal?: AbortSignal,
  ) => ExportResult | Promise<ExportResult>;
  onDestroy?: () => void;
}

/** Handle returned by `createPlugin` to tear down the plugin session and release tracked resources. */
export interface OaksPluginHandle {
  destroy(): void;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanupAbort?: () => void;
}

declare global {
  interface Window {
    __OAKS_PORT__?: MessagePort;
    __OAKS_PORT_CALLBACKS__?: Array<(port: MessagePort) => void>;
  }
}

const trackedMediaBlobs = new Map<string, Blob>();

/**
 * Looks up the original `Blob` for an active `blob:` URL created by
 * `ctx.getMediaObjectUrl()`. Used by `@oaksjs/plugin/helpers` to inline portraits
 * into standalone SVG/PNG exports without calling `fetch('blob:...')` (which is
 * blocked by OAKS's zero-egress `default-src 'none'` CSP).
 */
export function getTrackedMediaBlob(url: string): Blob | undefined {
  return trackedMediaBlobs.get(url);
}

/**
 * Bootstraps an OAKS v1 plugin inside either:
 * 1. Host-sandboxed `srcdoc` iframe (receives `MessagePort` via shell bootstrap hook), or
 * 2. Developer Mode `http://localhost:<port>` iframe (receives `MessagePort` directly via `window` message event).
 */
export function createPlugin<F extends DataFormat = DataFormat>(
  callbacks: OaksPluginCallbacks<F>,
  options?: {
    port?: MessagePort;
    syncDocumentLanguage?: boolean;
    /** Forward default host keyboard shortcuts (`Escape`, `/`, `Cmd/Ctrl+K`, `Alt+1-3`). Defaults to `true`. */
    forwardHostShortcuts?: boolean;
  },
): OaksPluginHandle {
  let port: MessagePort | null = null;
  const syncLanguage = (locale: string) => {
    if (
      options?.syncDocumentLanguage !== false &&
      typeof document !== 'undefined' &&
      document.documentElement
    ) {
      document.documentElement.lang = locale;
    }
  };
  let destroyed = false;
  let seq = 0;
  let currentInit: InitPayload | null = null;
  const pending = new Map<string, PendingRpc>();
  const activeExports = new Map<string, AbortController>();
  const trackedObjectUrls = new Set<string>();
  let windowMessageListener: ((ev: MessageEvent) => void) | null = null;
  let windowKeydownListener: ((ev: KeyboardEvent) => void) | null = null;

  const post = (msg: PluginToShellMessage, transfer?: Transferable[]) => {
    if (!port || destroyed) return;
    if (transfer && transfer.length > 0) {
      port.postMessage(msg, transfer);
    } else {
      port.postMessage(msg);
    }
  };

  const notify = (msg: PluginToShellNotification) => post(msg);

  const sendRequest = <T>(
    method:
      'getPeople' | 'getAncestors' | 'getDescendants' | 'getAll' | 'getMedia' | 'openPersonLink',
    params: unknown,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (destroyed || !port) {
      return Promise.reject(
        new OaksProtocolError({
          code: 'CANCELLED',
          message: 'Plugin session is not active',
        }),
      );
    }
    if (signal?.aborted) {
      return Promise.reject(
        new OaksProtocolError({ code: 'CANCELLED', message: 'Request aborted' }),
      );
    }
    const requestId = `p_${++seq}`;
    return new Promise<T>((resolve, reject) => {
      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = () => {
          const entry = pending.get(requestId);
          if (!entry) return;
          pending.delete(requestId);
          notify({ kind: 'notification', method: 'cancelRequest', params: { requestId } });
          reject(new OaksProtocolError({ code: 'CANCELLED', message: 'Request cancelled' }));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      pending.set(requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        cleanupAbort,
      });

      post({
        kind: 'request',
        requestId,
        method,
        params,
      } as PluginToShellMessage);
    });
  };

  const makeContext = (init: InitPayload): OaksPluginContext<F> => ({
    get init() {
      return currentInit ?? init;
    },
    getPeople: (params, opts) => sendRequest('getPeople', params, opts?.signal),
    getAncestors: (params, opts) => sendRequest('getAncestors', params, opts?.signal),
    getDescendants: (params, opts) => sendRequest('getDescendants', params, opts?.signal),
    getAll: (opts) => sendRequest('getAll', {}, opts?.signal),
    getMedia: (params, opts) => sendRequest('getMedia', params, opts?.signal),
    async getMediaObjectUrl(mediaId, opts) {
      const media = await sendRequest<MediaResponse>(
        'getMedia',
        { mediaId, maxWidth: opts?.maxWidth, maxHeight: opts?.maxHeight },
        opts?.signal,
      );
      const blob = new Blob([media.data], { type: media.mimeType || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      trackedObjectUrls.add(url);
      trackedMediaBlobs.set(url, blob);
      return url;
    },
    revokeMediaObjectUrl(url) {
      if (trackedObjectUrls.delete(url)) {
        trackedMediaBlobs.delete(url);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    },
    openPersonLink: (personId, url, opts) =>
      sendRequest('openPersonLink', { personId, url }, opts?.signal),
    selectPerson: (personId) =>
      notify({ kind: 'notification', method: 'selectPerson', params: { personId } }),
    setRootPerson: (personId) =>
      notify({ kind: 'notification', method: 'requestRootPerson', params: { personId } }),
    setPluginState: (pluginState) =>
      notify({ kind: 'notification', method: 'updatePluginState', params: { pluginState } }),
    setSettingsSchema: (settingsSchema) =>
      notify({ kind: 'notification', method: 'updateSettingsSchema', params: { settingsSchema } }),
    reportFatalError: (message, stack) =>
      notify({ kind: 'notification', method: 'fatalError', params: { message, stack } }),
  });

  let ctx: OaksPluginContext<F> | null = null;
  let initStarted = false;
  let initCompleted = false;
  const queuedNotifications: ShellToPluginNotification[] = [];
  let notificationChain: Promise<void> = Promise.resolve();

  const dispatchStateNotification = async (msg: ShellToPluginNotification) => {
    if (destroyed) return;
    try {
      switch (msg.method) {
        case 'setRootPerson': {
          if (currentInit) currentInit = { ...currentInit, rootPersonId: msg.params.personId };
          if (ctx && callbacks.onRootPersonChange) {
            await callbacks.onRootPersonChange(msg.params.personId, ctx);
          }
          break;
        }
        case 'setSelectedPerson': {
          if (currentInit) {
            currentInit = { ...currentInit, selectedPersonId: msg.params.personId };
          }
          if (ctx && callbacks.onSelectedPersonChange) {
            await callbacks.onSelectedPersonChange(msg.params.personId, ctx);
          }
          break;
        }
        case 'setSettings': {
          if (currentInit) currentInit = { ...currentInit, settings: msg.params.settings };
          if (ctx && callbacks.onSettingsChange) {
            await callbacks.onSettingsChange(msg.params.settings, ctx);
          }
          break;
        }
        case 'setLocale': {
          syncLanguage(msg.params.locale);
          if (currentInit) currentInit = { ...currentInit, locale: msg.params.locale };
          if (ctx && callbacks.onLocaleChange) {
            await callbacks.onLocaleChange(msg.params.locale, ctx);
          }
          break;
        }
        case 'setTheme': {
          if (currentInit) currentInit = { ...currentInit, theme: msg.params.theme };
          if (ctx && callbacks.onThemeChange) {
            await callbacks.onThemeChange(msg.params.theme, ctx);
          }
          break;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      notify({ kind: 'notification', method: 'fatalError', params: { message, stack } });
    }
  };

  const enqueueStateNotification = (msg: ShellToPluginNotification) => {
    notificationChain = notificationChain.then(() => dispatchStateNotification(msg));
  };

  const handleMessage = async (ev: MessageEvent<ShellToPluginMessage>) => {
    if (destroyed) return;
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.kind === 'response') {
      const entry = pending.get(msg.requestId);
      if (!entry) return;
      pending.delete(msg.requestId);
      entry.cleanupAbort?.();
      const payload = msg.payload as RpcResult<unknown>;
      if (payload.ok) {
        entry.resolve(payload.result);
      } else {
        entry.reject(new OaksProtocolError(payload.error));
      }
      return;
    }

    if (msg.kind === 'request') {
      if (msg.method !== 'export') {
        const rawReq = msg as { requestId?: unknown; method?: unknown };
        if (typeof rawReq.requestId === 'string') {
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
        }
        return;
      }
      if (!initCompleted || !ctx) {
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: {
            ok: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Plugin is not initialized yet',
            },
          },
        });
        return;
      }
      if (!callbacks.onExport) {
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: {
            ok: false,
            error: {
              code: 'UNSUPPORTED_FORMAT',
              message: `Export format "${msg.params.format}" is not implemented`,
            },
          },
        });
        return;
      }
      const exportAbort = new AbortController();
      activeExports.set(msg.requestId, exportAbort);
      try {
        // Snapshot the FIFO tail without blocking RPC responses, cancellation or later state.
        const signal = exportAbort.signal;
        await new Promise<void>((resolve) => {
          const resume = () => {
            signal.removeEventListener('abort', resume);
            resolve();
          };
          signal.addEventListener('abort', resume, { once: true });
          void notificationChain.then(resume);
        });
        if (signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
        const result = await callbacks.onExport(
          msg.params.format,
          msg.params.options,
          ctx,
          exportAbort.signal,
        );
        if (exportAbort.signal.aborted) {
          post({
            kind: 'response',
            requestId: msg.requestId,
            payload: {
              ok: false,
              error: { code: 'CANCELLED', message: 'Export cancelled' },
            },
          });
          return;
        }
        const transfer: Transferable[] = result.data instanceof ArrayBuffer ? [result.data] : [];
        post(
          {
            kind: 'response',
            requestId: msg.requestId,
            payload: { ok: true, result },
          },
          transfer,
        );
      } catch (err) {
        if (
          exportAbort.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          post({
            kind: 'response',
            requestId: msg.requestId,
            payload: {
              ok: false,
              error: { code: 'CANCELLED', message: 'Export cancelled' },
            },
          });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        const error: ProtocolError =
          err instanceof OaksProtocolError
            ? {
                code: err.code,
                message: err.message,
                ...(err.retryable ? { retryable: true } : {}),
              }
            : { code: 'INTERNAL_ERROR', message };
        post({
          kind: 'response',
          requestId: msg.requestId,
          payload: {
            ok: false,
            error,
          },
        });
      } finally {
        if (activeExports.get(msg.requestId) === exportAbort) {
          activeExports.delete(msg.requestId);
        }
      }
      return;
    }

    if (msg.kind === 'notification') {
      if (msg.method === 'cancelRequest') {
        const exportAbort = activeExports.get(msg.params.requestId);
        if (exportAbort) {
          exportAbort.abort();
          activeExports.delete(msg.params.requestId);
        }
        return;
      }

      if (msg.method === 'init') {
        if (initStarted) return;
        initStarted = true;
        try {
          syncLanguage(msg.params.locale);
          currentInit = msg.params;
          ctx = makeContext(msg.params);
          const ready = await callbacks.onInit(msg.params, ctx);
          if (destroyed) return;
          initCompleted = true;
          notify({ kind: 'notification', method: 'ready', params: ready });
          const queued = queuedNotifications.splice(0);
          for (const queuedMsg of queued) {
            enqueueStateNotification(queuedMsg);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          notify({ kind: 'notification', method: 'fatalError', params: { message, stack } });
        }
        return;
      }

      if (!initCompleted) {
        queuedNotifications.push(msg);
      } else {
        enqueueStateNotification(msg);
      }
    }
  };

  const attachPort = (incomingPort: MessagePort) => {
    if (port || destroyed) return;
    port = incomingPort;
    port.onmessage = (ev) => {
      void handleMessage(ev as MessageEvent<ShellToPluginMessage>);
    };
    port.start();
    notify({ kind: 'notification', method: 'booted' });
  };

  if (options?.port) {
    attachPort(options.port);
  } else if (typeof window !== 'undefined') {
    if (window.__OAKS_PORT__) {
      attachPort(window.__OAKS_PORT__);
    } else {
      window.__OAKS_PORT_CALLBACKS__ = window.__OAKS_PORT_CALLBACKS__ ?? [];
      window.__OAKS_PORT_CALLBACKS__.push(attachPort);

      // Developer Mode (`http://localhost:<port>`): listen for direct parent bootstrap transfer
      windowMessageListener = (ev: MessageEvent) => {
        if (ev.source !== window.parent) return;
        const data = ev.data as OaksBootstrapMessage | undefined;
        if (
          !data ||
          data.type !== 'oaks:bootstrap' ||
          data.protocolVersion !== OAKS_PROTOCOL_VERSION ||
          !ev.ports?.[0]
        ) {
          return;
        }
        if (windowMessageListener) {
          window.removeEventListener('message', windowMessageListener);
          windowMessageListener = null;
        }
        attachPort(ev.ports[0]);
      };
      window.addEventListener('message', windowMessageListener);

      // Signal Dev Mode parent (safe no-op in srcdoc mode where parent uses iframe onload)
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(
            { type: 'oaks:dev-ready', protocolVersion: OAKS_PROTOCOL_VERSION },
            '*',
          );
        }
      } catch {
        // ignore
      }
    }
  }

  if (
    options?.forwardHostShortcuts !== false &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    windowKeydownListener = (e: KeyboardEvent) => {
      if (destroyed || !port || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName?.toUpperCase();
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable ||
          target.closest?.('[contenteditable=""], [contenteditable="true"]')
        ) {
          return;
        }
      }

      const isEscape = e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey;
      const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
      const isCmdOrCtrlK =
        (e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.altKey;
      const isAltPane =
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key === '1' ||
          e.key === '2' ||
          e.key === '3' ||
          e.code === 'Digit1' ||
          e.code === 'Digit2' ||
          e.code === 'Digit3');

      if (!isEscape && !isSlash && !isCmdOrCtrlK && !isAltPane) return;

      e.preventDefault();
      notify({
        kind: 'notification',
        method: 'hostShortcut',
        params: {
          key: e.key,
          ...(e.code ? { code: e.code } : {}),
          ...(e.ctrlKey ? { ctrlKey: true } : {}),
          ...(e.metaKey ? { metaKey: true } : {}),
          ...(e.altKey ? { altKey: true } : {}),
          ...(e.shiftKey ? { shiftKey: true } : {}),
        },
      });
    };
    window.addEventListener('keydown', windowKeydownListener);
  }

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      queuedNotifications.length = 0;
      if (typeof window !== 'undefined') {
        if (windowMessageListener) {
          window.removeEventListener('message', windowMessageListener);
          windowMessageListener = null;
        }
        if (windowKeydownListener) {
          window.removeEventListener('keydown', windowKeydownListener);
          windowKeydownListener = null;
        }
        if (Array.isArray(window.__OAKS_PORT_CALLBACKS__)) {
          const idx = window.__OAKS_PORT_CALLBACKS__.indexOf(attachPort);
          if (idx !== -1) {
            window.__OAKS_PORT_CALLBACKS__.splice(idx, 1);
          }
        }
      }
      for (const [, exportAbort] of activeExports) {
        exportAbort.abort();
      }
      activeExports.clear();
      for (const [, entry] of pending) {
        entry.cleanupAbort?.();
        entry.reject(new OaksProtocolError({ code: 'CANCELLED', message: 'Plugin destroyed' }));
      }
      pending.clear();
      for (const url of trackedObjectUrls) {
        trackedMediaBlobs.delete(url);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      trackedObjectUrls.clear();
      if (port) {
        try {
          port.close();
        } catch {
          // ignore
        }
        port = null;
      }
      callbacks.onDestroy?.();
    },
  };
}
