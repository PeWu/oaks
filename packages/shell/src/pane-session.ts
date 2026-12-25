import { resolveLocalizedManifestMetadata } from '@oaksjs/plugin/manifest';
import {
  OAKS_PROTOCOL_VERSION,
  type DataFormat,
  type ExportFormat,
  type ExportOptions,
  type ExportResult,
  type HostCapabilities,
  type HostShortcutEvent,
  type InitPayload,
  type OaksBootstrapMessage,
  type OpenPersonLinkResult,
  type PluginManifest,
  type PluginState,
  type PluginToShellMessage,
  type PluginToShellRequest,
  type ProtocolError,
  type QueryCapability,
  type ReadyPayload,
  type SettingsSchema,
  type SettingsValues,
  type ShellToPluginMessage,
  type ThemeMode,
} from '@oaksjs/plugin/types';
import type { VerifiedPluginBundle } from './bundle-loader.js';
import { convertSubgraph, negotiateFormat } from './converters.js';
import { generateCryptoHex } from './crypto.js';
import { buildPluginCsp, buildSrcdocHtml } from './csp.js';
import type { DataSource } from './datasource-interface.js';
import { validateAndOpenPersonLink, type WindowOpener } from './link-validator.js';
import { MediaProxy } from './media-proxy.js';
import { QueryCache } from './rate-limiter.js';

/** Lifecycle state of a `PaneSession` instance. */
export type PaneSessionState = 'idle' | 'booting' | 'ready' | 'error' | 'destroyed';

/** Wire-level protocol frame emitted to `PaneSessionCallbacks.onProtocolMessage` for inspection/debugging. */
export interface ProtocolTraceEvent {
  timestamp: number;
  direction: 'shell->plugin' | 'plugin->shell';
  paneId: string;
  message: ShellToPluginMessage | PluginToShellMessage;
  /** Total byteLength of any transferred ArrayBuffers (captured before transfer). */
  transferByteLength?: number;
}

/** Host event callbacks notified by `PaneSession` on lifecycle changes, selections, navigation, and errors. */
export interface PaneSessionCallbacks {
  onStateChange?: (state: PaneSessionState, error?: string) => void;
  onReady?: (ready: ReadyPayload, activeFormat: DataFormat) => void;
  onSelectPerson?: (personId: string | null) => void;
  onRequestRootPerson?: (personId: string) => void;
  onUpdatePluginState?: (pluginState: PluginState) => void;
  onUpdateSettingsSchema?: (schema: SettingsSchema) => void;
  onPopupBlocked?: (info: { personId: string; url: string }) => void;
  onFatalError?: (err: { message: string; stack?: string; source?: string }) => void;
  /** Optional callback invoked when the plugin forwards an unhandled host keyboard shortcut. */
  onHostShortcut?: (shortcut: HostShortcutEvent) => void;
  onSubgraphLoaded?: (
    people: Array<{ id: string; name: string; birthYear?: number; deathYear?: number }>,
  ) => void;
  /** Optional debug/inspector hook invoked for every MessagePort frame sent or received. */
  onProtocolMessage?: (event: ProtocolTraceEvent) => void;
}

/** Configuration required to instantiate a `PaneSession`. */
export interface PaneSessionOptions {
  paneId: string;
  container: HTMLElement;
  dataSource: DataSource;
  locale: string;
  theme?: ThemeMode;
  rootPersonId: string | null;
  selectedPersonId: string | null;
  settings?: SettingsValues;
  pluginState?: PluginState;
  /** Boot handshake timeout in ms. Default 10,000 ms. */
  bootTimeoutMs?: number;
  /** Shared MediaProxy across panes / plugin switches. */
  mediaProxy?: MediaProxy;
  /** Shared QueryCache per DataSource. */
  queryCache?: QueryCache;
  /** Custom opener; return false for explicit refusal. Defaults to an isolated anchor. */
  windowOpener?: WindowOpener;
  /** Testing only: allow http://localhost[:port] in manifest.networkAccess. */
  allowLocalHttpNetworkAccess?: boolean;
  /** Optional host runtime capabilities advertised in `InitPayload.hostCapabilities`. */
  hostCapabilities?: HostCapabilities;
  /** Maximum concurrent in-flight plugin → shell RPC requests per pane. Default 64. */
  maxConcurrentRequests?: number;
  callbacks?: PaneSessionCallbacks;
}

/** Localhost target descriptor passed to `PaneSession.mountDevMode` for unsandboxed HMR development. */
export interface DevModeTarget {
  /** Localhost URL, e.g. `http://localhost:5174` */
  url: string;
  supportedFormats: DataFormat[];
  title?: string;
}

/** Optional timeout and cancellation controls for `PaneSession.export()`. */
export interface ExportCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface PendingExport {
  resolve: (result: ExportResult) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

/**
 * Multi-pane-ready host controller for a single OAKS v1 visualization pane.
 * Owns its iframe, `MessageChannel`, negotiated `activeFormat`, settings,
 * `pluginState`, and per-request `AbortController` map.
 */
export class PaneSession {
  readonly paneId: string;
  private readonly container: HTMLElement;
  private dataSource: DataSource;
  private locale: string;
  private theme: ThemeMode;
  private rootPersonId: string | null;
  private selectedPersonId: string | null;
  private settings: SettingsValues;
  private pluginState: PluginState;
  private readonly bootTimeoutMs: number;
  private readonly mediaProxy: MediaProxy;
  private queryCache: QueryCache;
  private readonly windowOpener?: WindowOpener;
  private readonly allowLocalHttpNetworkAccess: boolean;
  private readonly hostCapabilities: HostCapabilities;
  private readonly maxConcurrentRequests: number;
  private readonly callbacks: PaneSessionCallbacks;

  private state: PaneSessionState = 'idle';
  private activeFormat: DataFormat | null = null;
  private allowedQueries: ReadonlySet<QueryCapability> | null = null;
  private readyPayload: ReadyPayload | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private port: MessagePort | null = null;
  private devCandidate: MessagePort | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  private windowListener: ((ev: MessageEvent) => void) | null = null;
  private readonly inflight = new Map<string, AbortController>();
  private readonly pendingExports = new Map<string, PendingExport>();
  private exportSeq = 0;
  private sessionEpoch = 0;
  private initSent = false;
  private pendingBootReject: ((err: Error) => void) | null = null;

  // Remember last mounted target so switching DataSource recreates the iframe cleanly
  private lastBundle: VerifiedPluginBundle | null = null;
  private lastDevTarget: DevModeTarget | null = null;

  constructor(options: PaneSessionOptions) {
    this.paneId = options.paneId;
    this.container = options.container;
    this.dataSource = options.dataSource;
    this.locale = options.locale;
    this.theme = options.theme ?? 'light';
    this.rootPersonId = options.rootPersonId;
    this.selectedPersonId = options.selectedPersonId;
    this.settings = { ...(options.settings ?? {}) };
    this.pluginState = options.pluginState ?? null;
    this.bootTimeoutMs = options.bootTimeoutMs ?? 10_000;
    this.mediaProxy = options.mediaProxy ?? new MediaProxy();
    this.queryCache = options.queryCache ?? new QueryCache();
    this.windowOpener = options.windowOpener;
    this.allowLocalHttpNetworkAccess = Boolean(options.allowLocalHttpNetworkAccess);
    this.hostCapabilities = mergeHostCapabilities(options.hostCapabilities);
    this.maxConcurrentRequests = Math.max(1, options.maxConcurrentRequests ?? 64);
    this.callbacks = options.callbacks ?? {};
  }

  get currentState(): PaneSessionState {
    return this.state;
  }

  get negotiatedFormat(): DataFormat | null {
    return this.activeFormat;
  }

  get readyInfo(): ReadyPayload | null {
    return this.readyPayload;
  }

  get iframeElement(): HTMLIFrameElement | null {
    return this.iframe;
  }

  private setState(next: PaneSessionState, error?: string) {
    this.state = next;
    this.callbacks.onStateChange?.(next, error);
  }

  /**
   * Mounts a verified single-file plugin bundle inside a host-sandboxed `srcdoc` iframe.
   */
  mountBundle(verified: VerifiedPluginBundle): Promise<ReadyPayload> {
    if (this.state === 'destroyed') {
      return Promise.reject(new Error('PaneSession has been destroyed'));
    }
    this.lastBundle = verified;
    this.lastDevTarget = null;

    const activeFormat = negotiateFormat(
      this.dataSource.nativeFormat,
      verified.manifest.supportedFormats,
    );
    if (!activeFormat) {
      const err = new Error(
        `Plugin "${verified.manifest.id}" does not support source format "${this.dataSource.nativeFormat}"`,
      );
      this.setState('error', err.message);
      return Promise.reject(err);
    }

    this.teardownIframeOnly();
    this.activeFormat = activeFormat;
    this.allowedQueries = new Set(verified.manifest.capabilities.queries);
    this.setState('booting');

    const nonce = generateCryptoHex(16);
    const bootstrapToken = generateCryptoHex(16);
    let csp: string;
    try {
      csp = buildPluginCsp({
        nonce,
        networkAccess: verified.manifest.networkAccess,
        allowLocalHttpNetworkAccess: this.allowLocalHttpNetworkAccess,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setState('error', msg);
      return Promise.reject(err);
    }

    const localizedTitle = resolveLocalizedManifestMetadata(verified.manifest, this.locale).title;
    const srcdoc = buildSrcdocHtml({
      nonce,
      bootstrapToken,
      csp,
      title: localizedTitle,
      theme: this.theme,
      locale: this.locale,
    });

    const iframe = document.createElement('iframe');
    // Strictly allow-scripts ONLY (no allow-same-origin, downloads, modals, popups, forms, top-navigation)
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('data-oaks-pane', this.paneId);
    iframe.setAttribute('data-oaks-plugin', verified.manifest.id);
    iframe.title = localizedTitle;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';

    return this.startIframeSession(iframe, {
      mode: 'srcdoc',
      srcdoc,
      bootstrapToken,
      bundleText: verified.bundleText,
      activeFormat,
    });
  }

  /**
   * Mounts a mutable Developer Mode plugin served from `http://localhost:<port>`
   * (or `http://127.0.0.1:<port>`). Explicitly bypasses `srcdoc` and SHA-256.
   */
  mountDevMode(target: DevModeTarget): Promise<ReadyPayload> {
    if (this.state === 'destroyed') {
      return Promise.reject(new Error('PaneSession has been destroyed'));
    }
    let parsed: URL;
    try {
      parsed = new URL(target.url);
    } catch {
      const err = new Error(`Invalid Developer Mode URL: ${target.url}`);
      this.setState('error', err.message);
      return Promise.reject(err);
    }
    if (
      parsed.protocol !== 'http:' ||
      (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1')
    ) {
      const err = new Error(
        'Developer Mode only permits http://localhost or http://127.0.0.1 URLs',
      );
      this.setState('error', err.message);
      return Promise.reject(err);
    }

    const activeFormat = negotiateFormat(this.dataSource.nativeFormat, target.supportedFormats);
    if (!activeFormat) {
      const err = new Error(
        `Dev plugin does not support source format "${this.dataSource.nativeFormat}"`,
      );
      this.setState('error', err.message);
      return Promise.reject(err);
    }

    this.lastBundle = null;
    this.lastDevTarget = target;
    this.teardownIframeOnly();
    this.activeFormat = activeFormat;
    this.allowedQueries = null;
    this.setState('booting');

    const bootstrapToken = generateCryptoHex(16);
    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-oaks-pane', this.paneId);
    iframe.setAttribute('data-oaks-dev-mode', 'true');
    iframe.title = target.title || 'OAKS Plugin';
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';

    return this.startIframeSession(iframe, {
      mode: 'dev',
      devUrl: parsed.href,
      devOrigin: parsed.origin,
      bootstrapToken,
      activeFormat,
    });
  }

  /**
   * Switches DataSource by destroying the iframe, aborting all pending queries,
   * closing channel ports, clearing the source query cache, and booting a fresh
   * iframe from the cached verified bundle (or Dev Mode target).
   */
  async switchDataSource(
    nextDataSource: DataSource,
    options?: {
      rootPersonId?: string | null;
      selectedPersonId?: string | null;
      pluginState?: PluginState;
      queryCache?: QueryCache;
    },
  ): Promise<ReadyPayload | null> {
    this.dataSource = nextDataSource;
    this.queryCache = options?.queryCache ?? new QueryCache();
    this.pluginState = options?.pluginState ?? null;
    if (options?.rootPersonId !== undefined) {
      this.rootPersonId = options.rootPersonId;
    }
    if (options?.selectedPersonId !== undefined) {
      this.selectedPersonId = options.selectedPersonId;
    }

    this.teardownIframeOnly();

    if (this.lastBundle) {
      return this.mountBundle(this.lastBundle);
    }
    if (this.lastDevTarget) {
      return this.mountDevMode(this.lastDevTarget);
    }
    return null;
  }

  /** Reloads the currently mounted plugin in a fresh iframe. */
  async reload(): Promise<ReadyPayload | null> {
    if (this.lastBundle) return this.mountBundle(this.lastBundle);
    if (this.lastDevTarget) return this.mountDevMode(this.lastDevTarget);
    return null;
  }

  // -------------------------------------------------------------------------
  // In-place state updates (no iframe recreation)
  // -------------------------------------------------------------------------

  setRootPerson(personId: string | null): void {
    this.rootPersonId = personId;
    if (this.initSent) {
      this.post({ kind: 'notification', method: 'setRootPerson', params: { personId } });
    }
  }

  setSelectedPerson(personId: string | null): void {
    this.selectedPersonId = personId;
    if (this.initSent) {
      this.post({ kind: 'notification', method: 'setSelectedPerson', params: { personId } });
    }
  }

  setSettings(settings: SettingsValues): void {
    this.settings = { ...settings };
    if (this.initSent) {
      this.post({
        kind: 'notification',
        method: 'setSettings',
        params: { settings: this.settings },
      });
    }
  }

  setLocale(locale: string): void {
    this.locale = locale;
    if (this.iframe && this.lastBundle) {
      this.iframe.title = resolveLocalizedManifestMetadata(
        this.lastBundle.manifest,
        this.locale,
      ).title;
    }
    if (this.initSent) {
      this.post({ kind: 'notification', method: 'setLocale', params: { locale } });
    }
  }

  setTheme(theme: ThemeMode): void {
    this.theme = theme;
    if (this.initSent) {
      this.post({ kind: 'notification', method: 'setTheme', params: { theme } });
    }
  }

  // -------------------------------------------------------------------------
  // Export RPC
  // -------------------------------------------------------------------------

  export(
    format: ExportFormat,
    options?: ExportOptions,
    callOptions?: ExportCallOptions,
  ): Promise<ExportResult> {
    if (!this.port || this.state !== 'ready') {
      return Promise.reject(new Error('Plugin is not ready for export'));
    }
    if (callOptions?.signal?.aborted) {
      return Promise.reject(new DOMException('Export cancelled', 'AbortError'));
    }
    const requestId = `s_exp_${++this.exportSeq}`;
    return new Promise<ExportResult>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const signal = callOptions?.signal;

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      const cancelAndReject = (err: Error) => {
        const entry = this.pendingExports.get(requestId);
        if (!entry) return;
        this.pendingExports.delete(requestId);
        cleanup();
        this.post({ kind: 'notification', method: 'cancelRequest', params: { requestId } });
        reject(err);
      };

      const onAbort = () => {
        cancelAndReject(new DOMException('Export cancelled', 'AbortError'));
      };

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (
        callOptions?.timeoutMs !== undefined &&
        Number.isFinite(callOptions.timeoutMs) &&
        callOptions.timeoutMs > 0
      ) {
        timer = setTimeout(() => {
          cancelAndReject(new Error(`Export timed out after ${callOptions.timeoutMs} ms`));
        }, callOptions.timeoutMs);
      }

      this.pendingExports.set(requestId, { resolve, reject, cleanup });
      this.post({
        kind: 'request',
        requestId,
        method: 'export',
        params: { format, options },
      });
    });
  }

  destroy(): void {
    this.teardownIframeOnly();
    this.lastBundle = null;
    this.lastDevTarget = null;
    this.setState('destroyed');
  }

  // -------------------------------------------------------------------------
  // Internal iframe & MessageChannel plumbing
  // -------------------------------------------------------------------------

  private startIframeSession(
    iframe: HTMLIFrameElement,
    cfg:
      | {
          mode: 'srcdoc';
          srcdoc: string;
          bootstrapToken: string;
          bundleText: string;
          activeFormat: DataFormat;
        }
      | {
          mode: 'dev';
          devUrl: string;
          devOrigin: string;
          bootstrapToken: string;
          activeFormat: DataFormat;
        },
  ): Promise<ReadyPayload> {
    return new Promise<ReadyPayload>((resolve, reject) => {
      let settled = false;
      let initSent = false;
      let portTransferred = false;
      const myEpoch = this.sessionEpoch;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        if (this.pendingBootReject === rejectBoot) {
          this.pendingBootReject = null;
        }
        if (this.sessionEpoch === myEpoch) {
          this.clearBootTimer();
          this.teardownIframeOnly();
          this.setState('error', err.message);
        }
        reject(err);
      };

      const rejectBoot = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      this.pendingBootReject = rejectBoot;

      let channel = new MessageChannel();
      this.port = channel.port1;
      this.iframe = iframe;

      const sendInit = () => {
        if (initSent || !this.port || this.sessionEpoch !== myEpoch) return;
        initSent = true;
        this.initSent = true;
        const init: InitPayload = {
          protocolVersion: OAKS_PROTOCOL_VERSION,
          paneId: this.paneId,
          activeFormat: cfg.activeFormat,
          locale: this.locale,
          theme: this.theme,
          rootPersonId: this.rootPersonId,
          selectedPersonId: this.selectedPersonId,
          settings: { ...this.settings },
          pluginState: this.pluginState,
          sourceInfo: this.dataSource.getSourceInfo(),
          hostCapabilities: this.hostCapabilities,
        };
        this.post({ kind: 'notification', method: 'init', params: init });
      };

      const attachPortListener = (targetPort: MessagePort) => {
        targetPort.onmessage = (ev: MessageEvent<PluginToShellMessage>) => {
          if (this.sessionEpoch !== myEpoch) return;
          const msg = ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (this.devCandidate && msg.kind === 'notification' && msg.method === 'booted') {
            // A late dev-ready can race the first port's booted notification.
            const spare = targetPort === this.port ? this.devCandidate : this.port;
            this.port = targetPort;
            this.devCandidate = null;
            spare?.close();
          }
          if (this.port !== targetPort) return;
          this.emitTrace('plugin->shell', msg);

          if (msg.kind === 'notification') {
            const params = (msg as { params?: unknown }).params;
            switch (msg.method) {
              case 'booted': {
                sendInit();
                break;
              }
              case 'ready': {
                if (
                  !settled &&
                  params &&
                  typeof params === 'object' &&
                  isValidSettingsSchema((params as { settingsSchema?: unknown }).settingsSchema) &&
                  Array.isArray((params as { supportedExports?: unknown }).supportedExports)
                ) {
                  settled = true;
                  if (this.pendingBootReject === rejectBoot) {
                    this.pendingBootReject = null;
                  }
                  this.clearBootTimer();
                  this.readyPayload = params as ReadyPayload;
                  this.setState('ready');
                  this.callbacks.onReady?.(params as ReadyPayload, cfg.activeFormat);
                  resolve(params as ReadyPayload);
                }
                break;
              }
              case 'selectPerson': {
                if (!params || typeof params !== 'object' || !('personId' in params)) break;
                const personId = (params as { personId: unknown }).personId;
                if (personId !== null && typeof personId !== 'string') break;
                this.selectedPersonId = personId;
                this.callbacks.onSelectPerson?.(personId);
                break;
              }
              case 'requestRootPerson': {
                if (
                  !params ||
                  typeof params !== 'object' ||
                  typeof (params as { personId?: unknown }).personId !== 'string'
                )
                  break;
                const personId = (params as { personId: string }).personId;
                this.callbacks.onRequestRootPerson?.(personId);
                break;
              }
              case 'updatePluginState': {
                if (!params || typeof params !== 'object' || !('pluginState' in params)) break;
                const ps = (params as { pluginState: PluginState }).pluginState;
                this.pluginState = ps;
                this.callbacks.onUpdatePluginState?.(ps);
                break;
              }
              case 'updateSettingsSchema': {
                if (
                  !params ||
                  typeof params !== 'object' ||
                  !isValidSettingsSchema((params as { settingsSchema?: unknown }).settingsSchema)
                )
                  break;
                const sc = (params as { settingsSchema: SettingsSchema }).settingsSchema;
                if (this.readyPayload) {
                  this.readyPayload = { ...this.readyPayload, settingsSchema: sc };
                }
                this.callbacks.onUpdateSettingsSchema?.(sc);
                break;
              }
              case 'cancelRequest': {
                if (
                  !params ||
                  typeof params !== 'object' ||
                  typeof (params as { requestId?: unknown }).requestId !== 'string'
                )
                  break;
                const reqId = (params as { requestId: string }).requestId;
                const ac = this.inflight.get(reqId);
                if (ac) {
                  ac.abort();
                  this.inflight.delete(reqId);
                }
                break;
              }
              case 'fatalError': {
                const errObj =
                  params && typeof params === 'object'
                    ? (params as { message?: unknown; stack?: unknown; source?: unknown })
                    : {};
                const fatal = {
                  message:
                    typeof errObj.message === 'string'
                      ? errObj.message
                      : 'Unknown plugin fatal error',
                  stack: typeof errObj.stack === 'string' ? errObj.stack : undefined,
                  source: typeof errObj.source === 'string' ? errObj.source : undefined,
                };
                this.callbacks.onFatalError?.(fatal);
                if (!settled) {
                  fail(new Error(`Plugin fatal error during boot: ${fatal.message}`));
                } else {
                  this.teardownIframeOnly();
                  this.setState('error', fatal.message);
                }
                break;
              }
              case 'hostShortcut': {
                if (
                  !params ||
                  typeof params !== 'object' ||
                  typeof (params as { key?: unknown }).key !== 'string'
                )
                  break;
                const s = params as HostShortcutEvent;
                this.callbacks.onHostShortcut?.({
                  key: s.key,
                  ...(typeof s.code === 'string' ? { code: s.code } : {}),
                  ...(s.ctrlKey ? { ctrlKey: true } : {}),
                  ...(s.metaKey ? { metaKey: true } : {}),
                  ...(s.altKey ? { altKey: true } : {}),
                  ...(s.shiftKey ? { shiftKey: true } : {}),
                });
                break;
              }
            }
            return;
          }

          if (msg.kind === 'response') {
            if (typeof msg.requestId !== 'string') return;
            const payload = msg.payload as unknown;
            if (!payload || typeof payload !== 'object') return;
            const ok = (payload as { ok?: unknown }).ok;
            if (typeof ok !== 'boolean') return;
            const pending = this.pendingExports.get(msg.requestId);
            if (!pending) return;
            this.pendingExports.delete(msg.requestId);
            pending.cleanup();
            if (ok) {
              pending.resolve((payload as { result: ExportResult }).result);
            } else {
              const err = (payload as { error?: unknown }).error;
              const errMsg =
                err &&
                typeof err === 'object' &&
                typeof (err as { message?: unknown }).message === 'string'
                  ? (err as { message: string }).message
                  : 'Export failed';
              pending.reject(new Error(errMsg));
            }
            return;
          }

          if (msg.kind === 'request') {
            if (typeof msg.requestId !== 'string' || msg.requestId.length === 0) return;
            void this.handlePluginRequest(msg, cfg.activeFormat, myEpoch, targetPort);
          }
        };
        targetPort.start();
      };

      attachPortListener(channel.port1);

      const transferPort = (recreateForLateDevReady = false) => {
        if (this.sessionEpoch !== myEpoch || !iframe.contentWindow) return;
        if (portTransferred) {
          // In Dev Mode, async framework mounts (e.g. React useEffect) may emit oaks:dev-ready
          // after iframe.onload already sent a port; issue a fresh MessageChannel if still booting.
          if (!recreateForLateDevReady || initSent || this.devCandidate) return;
          channel = new MessageChannel();
          this.devCandidate = channel.port1;
          attachPortListener(channel.port1);
        }
        portTransferred = true;
        if (cfg.mode === 'srcdoc') {
          const bootstrapMsg: OaksBootstrapMessage = {
            type: 'oaks:bootstrap',
            protocolVersion: OAKS_PROTOCOL_VERSION,
            bootstrapToken: cfg.bootstrapToken,
            bundleText: cfg.bundleText,
          };
          iframe.contentWindow.postMessage(bootstrapMsg, '*', [channel.port2]);
        } else {
          const bootstrapMsg: OaksBootstrapMessage = {
            type: 'oaks:bootstrap',
            protocolVersion: OAKS_PROTOCOL_VERSION,
            bootstrapToken: cfg.bootstrapToken,
          };
          iframe.contentWindow.postMessage(bootstrapMsg, cfg.devOrigin, [channel.port2]);
        }
      };

      this.windowListener = (ev: MessageEvent) => {
        if (this.sessionEpoch !== myEpoch || ev.source !== iframe.contentWindow) return;
        const data = ev.data as Record<string, unknown> | undefined;
        if (!data || typeof data !== 'object') return;
        if (data.type === 'oaks:boot-error' && data.bootstrapToken === cfg.bootstrapToken) {
          const errInfo = {
            message: String(data.message ?? 'Plugin boot error'),
            stack: typeof data.stack === 'string' ? data.stack : undefined,
            source: 'bootstrap',
          };
          this.callbacks.onFatalError?.(errInfo);
          fail(new Error(errInfo.message));
        } else if (
          cfg.mode === 'dev' &&
          data.type === 'oaks:dev-ready' &&
          (data.protocolVersion === undefined || data.protocolVersion === OAKS_PROTOCOL_VERSION)
        ) {
          transferPort(true);
        }
      };
      window.addEventListener('message', this.windowListener);

      iframe.onload = () => {
        transferPort();
      };

      this.bootTimer = setTimeout(() => {
        fail(new Error(`Plugin handshake timed out after ${this.bootTimeoutMs} ms`));
      }, this.bootTimeoutMs);

      if (cfg.mode === 'srcdoc') {
        iframe.srcdoc = cfg.srcdoc;
      } else {
        iframe.src = cfg.devUrl;
      }

      this.container.replaceChildren(iframe);
    });
  }

  private async handlePluginRequest(
    req: PluginToShellRequest,
    activeFormat: DataFormat,
    epoch: number,
    requestPort: MessagePort,
  ): Promise<void> {
    const isStale = () => this.sessionEpoch !== epoch || this.port !== requestPort;
    const ac = new AbortController();

    const cleanupInflight = () => {
      if (this.inflight.get(req.requestId) === ac) {
        this.inflight.delete(req.requestId);
      }
    };

    const respondOk = (result: unknown, transfer?: Transferable[]) => {
      cleanupInflight();
      if (isStale()) return;
      this.post(
        { kind: 'response', requestId: req.requestId, payload: { ok: true, result } },
        transfer,
      );
    };

    const respondErr = (error: ProtocolError) => {
      cleanupInflight();
      if (isStale()) return;
      this.post({ kind: 'response', requestId: req.requestId, payload: { ok: false, error } });
    };

    const existing = this.inflight.get(req.requestId);
    if (existing) {
      existing.abort();
      this.inflight.delete(req.requestId);
    }
    if (this.inflight.size >= this.maxConcurrentRequests) {
      respondErr({
        code: 'RATE_LIMITED',
        message: 'Too many concurrent requests',
        retryable: true,
      });
      return;
    }
    this.inflight.set(req.requestId, ac);

    try {
      const validationError = validatePluginRequestParams(req);
      if (validationError) {
        respondErr({ code: 'INVALID_PARAMS', message: validationError });
        return;
      }

      switch (req.method) {
        case 'getPeople':
        case 'getAncestors':
        case 'getDescendants':
        case 'getAll': {
          if (this.allowedQueries && !this.allowedQueries.has(req.method)) {
            respondErr({
              code: 'FORBIDDEN',
              message: `Query method "${req.method}" is not declared in manifest.capabilities.queries`,
            });
            return;
          }
          const cacheKey = QueryCache.normalizeKey(req.method, {
            params: req.params ?? {},
            root:
              req.method === 'getAll' &&
              !(this.dataSource.isEager && this.dataSource.getAllScope === 'dataset')
                ? this.rootPersonId
                : undefined,
            format: activeFormat,
          });
          const cached = this.queryCache.get(cacheKey);
          if (cached !== undefined) {
            respondOk(cached);
            return;
          }

          let rawResponse;
          if (req.method === 'getPeople') {
            rawResponse = await this.dataSource.getPeople(req.params, { signal: ac.signal });
          } else if (req.method === 'getAncestors') {
            rawResponse = await this.dataSource.getAncestors(req.params, { signal: ac.signal });
          } else if (req.method === 'getDescendants') {
            rawResponse = await this.dataSource.getDescendants(req.params, { signal: ac.signal });
          } else {
            rawResponse = await this.dataSource.getAll({
              signal: ac.signal,
              rootPersonId: this.rootPersonId ?? undefined,
            });
          }

          if (ac.signal.aborted) {
            respondErr({ code: 'CANCELLED', message: 'Request cancelled' });
            return;
          }

          const converted = convertSubgraph(rawResponse, activeFormat);
          this.queryCache.set(cacheKey, converted);
          this.notifyLoadedPeople(converted);
          respondOk(converted);
          break;
        }

        case 'getMedia': {
          const media = await this.mediaProxy.resolve(this.dataSource, req.params, ac.signal);
          if (ac.signal.aborted) {
            respondErr({ code: 'CANCELLED', message: 'Request cancelled' });
            return;
          }
          if (!media) {
            respondErr({ code: 'NOT_FOUND', message: `Media "${req.params.mediaId}" not found` });
            return;
          }
          respondOk(media, [media.data]);
          break;
        }

        case 'openPersonLink': {
          const outcome = await validateAndOpenPersonLink(
            this.dataSource,
            req.params.personId,
            req.params.url,
            this.windowOpener,
            ac.signal,
          );
          if (isStale() || ac.signal.aborted) {
            respondErr({ code: 'CANCELLED', message: 'Request cancelled' });
            return;
          }
          if (outcome.reason === 'popup_blocked' && outcome.normalizedUrl) {
            this.callbacks.onPopupBlocked?.({
              personId: req.params.personId,
              url: outcome.normalizedUrl,
            });
          }
          const result: OpenPersonLinkResult = {
            opened: outcome.opened,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          };
          respondOk(result);
          break;
        }

        default: {
          respondErr({
            code: 'UNSUPPORTED_METHOD',
            message: `Unknown RPC method: ${String((req as { method?: unknown }).method)}`,
          });
          break;
        }
      }
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        respondErr({ code: 'CANCELLED', message: 'Request cancelled' });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const code = classifyErrorCode(err);
      respondErr({
        code,
        message,
        retryable: code === 'RATE_LIMITED' || code === 'TIMEOUT' || code === 'NETWORK_ERROR',
      });
    }
  }

  private notifyLoadedPeople(converted: { format: DataFormat; data: unknown }) {
    if (!this.callbacks.onSubgraphLoaded) return;
    const people: Array<{ id: string; name: string; birthYear?: number; deathYear?: number }> = [];
    if (converted.format === 'simple') {
      const d = converted.data as {
        individuals?: Array<{
          id: string;
          name: { full: string };
          birth?: { date?: { year?: number } };
          death?: { date?: { year?: number } };
        }>;
      };
      for (const ind of d.individuals ?? []) {
        people.push({
          id: ind.id,
          name: ind.name.full,
          birthYear: ind.birth?.date?.year,
          deathYear: ind.death?.date?.year,
        });
      }
    } else if (converted.format === 'hub') {
      const d = converted.data as {
        people?: Array<{
          id: string;
          primaryName: { full: string };
          events?: Array<string | { type?: string; date?: { year?: number } }>;
        }>;
        events?: Array<{ id: string; type?: string; date?: { year?: number } }>;
      };
      const evById = new Map((d.events ?? []).map((e) => [e.id, e]));
      for (const p of d.people ?? []) {
        let birthYear: number | undefined;
        let deathYear: number | undefined;
        for (const evRef of p.events ?? []) {
          const ev = typeof evRef === 'string' ? evById.get(evRef) : evRef;
          if (!ev) continue;
          if (ev.type === 'BIRT' && birthYear === undefined) birthYear = ev.date?.year;
          else if (ev.type === 'DEAT' && deathYear === undefined) deathYear = ev.date?.year;
        }
        people.push({ id: p.id, name: p.primaryName.full, birthYear, deathYear });
      }
    } else if (converted.format === 'wikitree') {
      const d = converted.data as {
        people?: Array<{
          Name: string;
          LongName?: string;
          LongNamePrivate?: string;
          FirstName?: string;
          LastNameAtBirth?: string;
          BirthDate?: string;
          DeathDate?: string;
        }>;
      };
      const parseWtYear = (s?: string): number | undefined => {
        const m = /^(\d{4})/.exec(s ?? '');
        const y = m ? Number(m[1]) : 0;
        return y > 0 ? y : undefined;
      };
      for (const p of d.people ?? []) {
        const name =
          p.LongName ??
          p.LongNamePrivate ??
          ([p.FirstName, p.LastNameAtBirth].filter(Boolean).join(' ') || p.Name);
        people.push({
          id: p.Name,
          name,
          birthYear: parseWtYear(p.BirthDate),
          deathYear: parseWtYear(p.DeathDate),
        });
      }
    } else if (converted.format === 'gedcom') {
      const d = converted.data as {
        records?: Array<{
          tag: string;
          pointer: string;
          tree?: Array<{
            tag: string;
            data?: string;
            tree?: Array<{ tag: string; data?: string }>;
          }>;
        }>;
      };
      for (const rec of d.records ?? []) {
        if (rec.tag !== 'INDI') continue;
        const id = rec.pointer.replace(/^@|@$/g, '').trim();
        if (!id) continue;
        const nameTag = rec.tree?.find((t) => t.tag === 'NAME');
        const name = (nameTag?.data ?? '').replace(/\//g, '').replace(/\s+/g, ' ').trim();
        const extractYear = (evTag: string): number | undefined => {
          const ev = rec.tree?.find((t) => t.tag === evTag);
          const dateStr = ev?.tree?.find((t) => t.tag === 'DATE')?.data ?? '';
          const m = /\b(\d{4})\b/.exec(dateStr);
          return m ? Number(m[1]) : undefined;
        };
        people.push({
          id,
          name,
          birthYear: extractYear('BIRT'),
          deathYear: extractYear('DEAT'),
        });
      }
    }
    if (people.length > 0) {
      this.callbacks.onSubgraphLoaded(people);
    }
  }

  private emitTrace(
    direction: 'shell->plugin' | 'plugin->shell',
    message: ShellToPluginMessage | PluginToShellMessage,
    transfer?: Transferable[],
  ) {
    if (!this.callbacks.onProtocolMessage) return;
    let transferByteLength: number | undefined;
    if (transfer && transfer.length > 0) {
      let total = 0;
      for (const item of transfer) {
        if (item instanceof ArrayBuffer) total += item.byteLength;
      }
      if (total > 0) transferByteLength = total;
    } else if (
      direction === 'plugin->shell' &&
      message.kind === 'response' &&
      message.payload &&
      typeof message.payload === 'object' &&
      message.payload.ok &&
      message.payload.result &&
      typeof message.payload.result === 'object' &&
      'data' in message.payload.result &&
      (message.payload.result as { data: unknown }).data instanceof ArrayBuffer
    ) {
      transferByteLength = (message.payload.result as { data: ArrayBuffer }).data.byteLength;
    }
    try {
      this.callbacks.onProtocolMessage({
        timestamp: Date.now(),
        direction,
        paneId: this.paneId,
        message,
        ...(transferByteLength !== undefined ? { transferByteLength } : {}),
      });
    } catch {
      // Never let a debug observer break protocol delivery
    }
  }

  private post(msg: ShellToPluginMessage, transfer?: Transferable[]) {
    if (!this.port) return;
    this.emitTrace('shell->plugin', msg, transfer);
    try {
      if (transfer && transfer.length > 0) {
        this.port.postMessage(msg, transfer);
      } else {
        this.port.postMessage(msg);
      }
    } catch {
      // ignore if port already closed
    }
  }

  private clearBootTimer() {
    if (this.bootTimer !== null) {
      clearTimeout(this.bootTimer);
      this.bootTimer = null;
    }
  }

  private teardownIframeOnly() {
    this.sessionEpoch += 1;
    this.initSent = false;
    if (this.pendingBootReject) {
      const rej = this.pendingBootReject;
      this.pendingBootReject = null;
      rej(new Error('Pane session torn down during boot'));
    }
    this.clearBootTimer();
    if (this.windowListener && typeof window !== 'undefined') {
      window.removeEventListener('message', this.windowListener);
      this.windowListener = null;
    }
    for (const [, ac] of this.inflight) {
      ac.abort();
    }
    this.inflight.clear();
    for (const [, pending] of this.pendingExports) {
      pending.cleanup();
      pending.reject(new Error('Pane session torn down'));
    }
    this.pendingExports.clear();
    this.allowedQueries = null;
    this.devCandidate?.close();
    this.devCandidate = null;
    if (this.port) {
      try {
        this.port.close();
      } catch {
        // ignore
      }
      this.port = null;
    }
    if (this.iframe) {
      try {
        this.iframe.remove();
      } catch {
        // ignore
      }
      this.iframe = null;
    }
    this.readyPayload = null;
  }
}

function validatePluginRequestParams(req: PluginToShellRequest): string | null {
  const params = (req as { params?: unknown }).params;
  switch (req.method) {
    case 'getPeople': {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return 'getPeople params must be an object';
      }
      const p = params as Record<string, unknown>;
      if (!Array.isArray(p.ids) || !p.ids.every((id) => typeof id === 'string' && id.length > 0)) {
        return 'getPeople params.ids must be an array of non-empty strings';
      }
      if (
        p.depth !== undefined &&
        (typeof p.depth !== 'number' || !Number.isFinite(p.depth) || p.depth < 0)
      ) {
        return 'getPeople params.depth must be a non-negative finite number';
      }
      for (const flag of [
        'includeParents',
        'includeSpouses',
        'includeChildren',
        'includeSiblings',
      ]) {
        if (p[flag] !== undefined && typeof p[flag] !== 'boolean') {
          return `getPeople params.${flag} must be a boolean`;
        }
      }
      return null;
    }
    case 'getAncestors':
    case 'getDescendants': {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return `${req.method} params must be an object`;
      }
      const p = params as Record<string, unknown>;
      if (typeof p.personId !== 'string' || p.personId.length === 0) {
        return `${req.method} params.personId must be a non-empty string`;
      }
      if (
        typeof p.generations !== 'number' ||
        !Number.isFinite(p.generations) ||
        p.generations < 0
      ) {
        return `${req.method} params.generations must be a non-negative finite number`;
      }
      return null;
    }
    case 'getAll': {
      if (
        params !== undefined &&
        (typeof params !== 'object' || params === null || Array.isArray(params))
      ) {
        return 'getAll params must be an object if provided';
      }
      return null;
    }
    case 'getMedia': {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return 'getMedia params must be an object';
      }
      const p = params as Record<string, unknown>;
      if (typeof p.mediaId !== 'string' || p.mediaId.length === 0) {
        return 'getMedia params.mediaId must be a non-empty string';
      }
      if (
        p.maxWidth !== undefined &&
        (typeof p.maxWidth !== 'number' || !Number.isFinite(p.maxWidth) || p.maxWidth <= 0)
      ) {
        return 'getMedia params.maxWidth must be a positive finite number';
      }
      if (
        p.maxHeight !== undefined &&
        (typeof p.maxHeight !== 'number' || !Number.isFinite(p.maxHeight) || p.maxHeight <= 0)
      ) {
        return 'getMedia params.maxHeight must be a positive finite number';
      }
      return null;
    }
    case 'openPersonLink': {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return 'openPersonLink params must be an object';
      }
      const p = params as Record<string, unknown>;
      if (typeof p.personId !== 'string' || p.personId.length === 0) {
        return 'openPersonLink params.personId must be a non-empty string';
      }
      if (typeof p.url !== 'string' || p.url.length === 0) {
        return 'openPersonLink params.url must be a non-empty string';
      }
      return null;
    }
    default:
      return null;
  }
}

const DEFAULT_HOST_CAPABILITIES: HostCapabilities = {
  notifications: ['hostShortcut'],
  features: ['rpc.unsupportedMethod'],
};

function mergeHostCapabilities(custom?: HostCapabilities): HostCapabilities {
  if (!custom) {
    return {
      notifications: [...(DEFAULT_HOST_CAPABILITIES.notifications ?? [])],
      features: [...(DEFAULT_HOST_CAPABILITIES.features ?? [])],
    };
  }
  const mergeList = (a?: string[], b?: string[]): string[] | undefined => {
    const merged = Array.from(new Set([...(a ?? []), ...(b ?? [])]));
    return merged.length > 0 ? merged : undefined;
  };
  const rpcs = mergeList(DEFAULT_HOST_CAPABILITIES.rpcs, custom.rpcs);
  const notifications = mergeList(DEFAULT_HOST_CAPABILITIES.notifications, custom.notifications);
  const settingsFieldTypes = mergeList(
    DEFAULT_HOST_CAPABILITIES.settingsFieldTypes,
    custom.settingsFieldTypes,
  );
  const exportFormats = mergeList(DEFAULT_HOST_CAPABILITIES.exportFormats, custom.exportFormats);
  const features = mergeList(DEFAULT_HOST_CAPABILITIES.features, custom.features);
  return {
    ...(rpcs ? { rpcs } : {}),
    ...(notifications ? { notifications } : {}),
    ...(settingsFieldTypes ? { settingsFieldTypes } : {}),
    ...(exportFormats ? { exportFormats } : {}),
    ...(features ? { features } : {}),
  };
}

function isValidSettingsSchema(value: unknown): value is SettingsSchema {
  return Boolean(
    value && typeof value === 'object' && Array.isArray((value as { sections?: unknown }).sections),
  );
}

function classifyErrorCode(err: unknown): ProtocolError['code'] {
  if (err && typeof err === 'object' && 'code' in err) {
    const c = String((err as { code: unknown }).code);
    if (
      c === 'CANCELLED' ||
      c === 'NOT_FOUND' ||
      c === 'PRIVATE_PROFILE' ||
      c === 'RATE_LIMITED' ||
      c === 'TIMEOUT' ||
      c === 'INVALID_PARAMS' ||
      c === 'UNSUPPORTED_FORMAT' ||
      c === 'UNSUPPORTED_METHOD' ||
      c === 'NETWORK_ERROR' ||
      c === 'FORBIDDEN'
    ) {
      return c;
    }
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (msg.includes('429') || msg.includes('rate limit')) return 'RATE_LIMITED';
  if (msg.includes('not found') || msg.includes('404')) return 'NOT_FOUND';
  if (msg.includes('timeout')) return 'TIMEOUT';
  if (msg.includes('network') || msg.includes('fetch')) return 'NETWORK_ERROR';
  return 'INTERNAL_ERROR';
}

export type { PluginManifest };
