import { extractGedcomOrGedzip, GedcomDataSource } from '@oaksjs/datasource';
import type {
  DataFormat,
  ExportFormat,
  PluginManifest,
  PluginState,
  ReadyPayload,
  SettingsSchema,
  SettingsValues,
  ThemeMode,
} from '@oaksjs/plugin/types';
import {
  exportResultToBlob,
  PaneSession,
  PluginBundleLoader,
  printIsolatedHtml,
  QueryCache,
  triggerBlobDownload,
  type DataSource,
  type ProtocolTraceEvent,
} from '@oaksjs/shell';
import { createBuiltInDataSources, type FaultMode } from '../mock-datasources.js';

interface DevServerConfig {
  mode: 'sandbox' | 'dev';
  devUrl: string | null;
  manifestUrl: string | null;
  entry: string | null;
  watching: boolean;
  allowLocalHttp: boolean;
  devToken: string;
  lastBuild: {
    ok: boolean;
    timestamp: number;
    bytes?: number;
    sha256?: string;
    warnings?: string[];
    error?: string;
  } | null;
}

interface LoggedFrame {
  id: number;
  direction: ProtocolTraceEvent['direction'];
  timestamp: number;
  label: string;
  isError: boolean;
  durationMs?: number;
  transferByteLength?: number;
  detailJson: string;
  searchText: string;
}

const MAX_LOG_FRAMES = 500;
const MAX_JSON_PREVIEW_CHARS = 32_000;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const modeSelect = $<HTMLSelectElement>('mode-select');
const targetUrlInput = $<HTMLInputElement>('target-url');
const formatSelect = $<HTMLSelectElement>('format-select');
const mountBtn = $<HTMLButtonElement>('mount-btn');
const reloadBtn = $<HTMLButtonElement>('reload-btn');
const rebuildBtn = $<HTMLButtonElement>('rebuild-btn');
const autoReloadWrap = $<HTMLLabelElement>('autoreload-wrap');
const autoReloadCheck = $<HTMLInputElement>('autoreload-check');
const statusPill = $<HTMLSpanElement>('status-pill');

const datasetSelect = $<HTMLSelectElement>('dataset-select');
const gedcomFileInput = $<HTMLInputElement>('gedcom-file');
const lazyControls = $<HTMLDivElement>('lazy-controls');
const lazyDelaySelect = $<HTMLSelectElement>('lazy-delay');
const lazyFaultSelect = $<HTMLSelectElement>('lazy-fault');
const rootSelect = $<HTMLSelectElement>('root-select');
const selectedSelect = $<HTMLSelectElement>('selected-select');
const nullRootBtn = $<HTMLButtonElement>('null-root-btn');
const cancelTestBtn = $<HTMLButtonElement>('cancel-test-btn');
const switchSourceBtn = $<HTMLButtonElement>('switch-source-btn');
const themeSelect = $<HTMLSelectElement>('theme-select');
const localeSelect = $<HTMLSelectElement>('locale-select');
const viewportWidthSelect = $<HTMLSelectElement>('viewport-width-select');
const exportButtons = $<HTMLDivElement>('export-buttons');

const metaFormat = $<HTMLSpanElement>('meta-format');
const metaNetwork = $<HTMLSpanElement>('meta-network');
const metaBundle = $<HTMLSpanElement>('meta-bundle');
const metaBuild = $<HTMLSpanElement>('meta-build');
const warnBanner = $<HTMLDivElement>('warn-banner');
const errorBanner = $<HTMLDivElement>('error-banner');
const paneContainer = $<HTMLDivElement>('pane');

const protocolCount = $<HTMLSpanElement>('protocol-count');
const protocolFilter = $<HTMLInputElement>('protocol-filter');
const clearProtocolBtn = $<HTMLButtonElement>('clear-protocol-btn');
const protocolList = $<HTMLDivElement>('protocol-list');
const protocolDetail = $<HTMLPreElement>('protocol-detail');

const resetSettingsBtn = $<HTMLButtonElement>('reset-settings-btn');
const settingsForm = $<HTMLDivElement>('settings-form');
const settingsJson = $<HTMLPreElement>('settings-json');
const stateJson = $<HTMLPreElement>('state-json');
const manifestJson = $<HTMLPreElement>('manifest-json');
const exportPreview = $<HTMLDivElement>('export-preview');

const builtIns = createBuiltInDataSources();
let customDataSource: DataSource | null = null;
let activeDataSource: DataSource = builtIns.rich;
let activeQueryCache = new QueryCache();

let serverConfig: DevServerConfig | null = null;
let lastSandboxUrl = '/__oaks_dev/manifest.json';
let lastDevUrl = 'http://localhost:5174';
let lastMountedPluginKey: string | null = null;
let lastMountedBuildTs = 0;

let session: PaneSession | null = null;
let currentManifest: PluginManifest | null = null;
let currentRootId: string | null = null;
let currentSelectedId: string | null = null;
let currentSettings: SettingsValues = {};
let currentSchema: SettingsSchema = { sections: [] };
let currentPluginState: PluginState = null;
let currentExports: ExportFormat[] = [];
let popupEvents: Array<{ personId: string; url: string; time: string }> = [];

let frameSeq = 0;
let frames: LoggedFrame[] = [];
let selectedFrameId: number | null = null;
const requestStartTimes = new Map<string, number>();
const requestMethodById = new Map<string, string>();
let lastExportObjectUrl: string | null = null;
let eventSource: EventSource | null = null;
let cancelTestTimers: Array<ReturnType<typeof setTimeout>> = [];
let mountEpoch = 0;
let datasetEpoch = 0;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeJson(value: unknown): string {
  const raw = JSON.stringify(
    value,
    (_key, val) => {
      if (val instanceof ArrayBuffer) {
        return `[ArrayBuffer ${val.byteLength} bytes]`;
      }
      if (ArrayBuffer.isView(val)) {
        return `[TypedArray ${val.byteLength} bytes]`;
      }
      return val;
    },
    2,
  );
  if (raw.length > MAX_JSON_PREVIEW_CHARS) {
    return `${raw.slice(0, MAX_JSON_PREVIEW_CHARS)}\n... [truncated ${raw.length - MAX_JSON_PREVIEW_CHARS} chars]`;
  }
  return raw;
}

function showError(msg: string | null): void {
  if (!msg) {
    errorBanner.hidden = true;
    errorBanner.textContent = '';
    return;
  }
  errorBanner.hidden = false;
  errorBanner.textContent = msg;
}

function showWarnings(warnings: string[] | undefined): void {
  if (!warnings || warnings.length === 0) {
    warnBanner.hidden = true;
    warnBanner.textContent = '';
    return;
  }
  warnBanner.hidden = false;
  warnBanner.textContent = warnings.map((w) => `WARN: ${w}`).join('\n');
}

function setStatus(state: string): void {
  statusPill.textContent = state;
  statusPill.className = `status-pill status-${state}`;
}

function revokeLastExportUrl(): void {
  if (lastExportObjectUrl) {
    URL.revokeObjectURL(lastExportObjectUrl);
    lastExportObjectUrl = null;
  }
}

function clearCancelTestTimers(): void {
  for (const t of cancelTestTimers) clearTimeout(t);
  cancelTestTimers = [];
}

function updateNetworkMeta(mode: 'sandbox' | 'dev', manifest: PluginManifest | null): void {
  if (mode === 'dev') {
    metaNetwork.textContent = 'Sandbox: Off (HMR)';
    metaNetwork.className = 'meta-badge meta-badge-warn';
    return;
  }
  if (!manifest) {
    metaNetwork.textContent = 'Sandbox: —';
    metaNetwork.className = 'meta-badge';
    return;
  }
  if (manifest.networkAccess.length === 0) {
    metaNetwork.textContent = 'Sandbox: Offline-enforced';
    metaNetwork.className = 'meta-badge meta-badge-ok';
  } else {
    const localNote = serverConfig?.allowLocalHttp ? ' [allow-local-http]' : '';
    metaNetwork.textContent = `Sandbox: Network (${manifest.networkAccess.join(', ')}${localNote})`;
    metaNetwork.className = 'meta-badge meta-badge-warn';
  }
}

function updateStatePanel(): void {
  stateJson.textContent = safeJson({
    rootPersonId: currentRootId,
    selectedPersonId: currentSelectedId,
    activeFormat: session?.negotiatedFormat ?? null,
    theme: themeSelect.value,
    locale: localeSelect.value,
    supportedExports: currentExports,
    pluginState: currentPluginState,
    sourceInfo: activeDataSource.getSourceInfo(),
    popupBlockedEvents: popupEvents,
  });
  settingsJson.textContent = safeJson(currentSettings);
  manifestJson.textContent = safeJson(
    currentManifest ?? { mode: modeSelect.value, targetUrl: targetUrlInput.value },
  );
}

function describeFrame(ev: ProtocolTraceEvent): {
  label: string;
  isError: boolean;
  durationMs?: number;
} {
  const m = ev.message;
  if (m.kind === 'notification') {
    return {
      label: `notify:${m.method}`,
      isError: m.method === 'fatalError',
    };
  }
  if (m.kind === 'request') {
    requestStartTimes.set(m.requestId, ev.timestamp);
    requestMethodById.set(m.requestId, m.method);
    return {
      label: `req:${m.method} (${m.requestId})`,
      isError: false,
    };
  }
  const started = requestStartTimes.get(m.requestId);
  const method = requestMethodById.get(m.requestId);
  let durationMs: number | undefined;
  if (started !== undefined) {
    durationMs = Math.max(0, ev.timestamp - started);
    requestStartTimes.delete(m.requestId);
  }
  requestMethodById.delete(m.requestId);
  const methodPrefix = method ? `${method} ` : '';
  if (m.payload.ok) {
    return {
      label: `res:ok ${methodPrefix}(${m.requestId})`,
      isError: false,
      durationMs,
    };
  }
  return {
    label: `res:${m.payload.error.code} ${methodPrefix}(${m.requestId})`,
    isError: true,
    durationMs,
  };
}

function matchesFilter(frame: LoggedFrame, filter: string): boolean {
  if (!filter) return true;
  return frame.searchText.includes(filter);
}

function buildProtocolRow(frame: LoggedFrame): HTMLDivElement {
  const row = document.createElement('div');
  row.className = `proto-row${frame.id === selectedFrameId ? ' selected' : ''}${frame.isError ? ' proto-err' : ''}`;
  row.dataset.frameId = String(frame.id);

  const dir = document.createElement('span');
  dir.className = `dir-badge ${frame.direction === 'shell->plugin' ? 'dir-out' : 'dir-in'}`;
  dir.textContent = frame.direction === 'shell->plugin' ? 'S→P' : 'P→S';

  const label = document.createElement('span');
  label.className = 'proto-label';
  label.textContent = frame.label;

  const meta = document.createElement('span');
  meta.className = 'proto-meta';
  const metaParts: string[] = [];
  if (frame.durationMs !== undefined) metaParts.push(`${frame.durationMs}ms`);
  if (frame.transferByteLength !== undefined) {
    metaParts.push(formatBytes(frame.transferByteLength));
  }
  metaParts.push(new Date(frame.timestamp).toLocaleTimeString());
  meta.textContent = metaParts.join(' · ');

  row.append(dir, label, meta);
  row.onclick = () => {
    selectedFrameId = frame.id;
    protocolDetail.textContent = frame.detailJson;
    protocolList
      .querySelectorAll('.proto-row.selected')
      .forEach((el) => el.classList.remove('selected'));
    row.classList.add('selected');
  };
  return row;
}

function renderProtocolList(): void {
  const filter = protocolFilter.value.trim().toLowerCase();
  protocolCount.textContent = String(frames.length);
  const frag = document.createDocumentFragment();
  for (const frame of frames) {
    if (matchesFilter(frame, filter)) {
      frag.append(buildProtocolRow(frame));
    }
  }
  protocolList.replaceChildren(frag);
}

function recordTrace(event: ProtocolTraceEvent): void {
  const info = describeFrame(event);
  // Serialize synchronously BEFORE postMessage detaches transferred ArrayBuffers
  const detailJson = safeJson({
    direction: event.direction,
    timestamp: new Date(event.timestamp).toISOString(),
    ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
    ...(event.transferByteLength !== undefined
      ? { transferByteLength: event.transferByteLength }
      : {}),
    message: event.message,
  });

  const frame: LoggedFrame = {
    id: ++frameSeq,
    direction: event.direction,
    timestamp: event.timestamp,
    label: info.label,
    isError: info.isError,
    durationMs: info.durationMs,
    transferByteLength: event.transferByteLength,
    detailJson,
    searchText: `${event.direction} ${info.label} ${detailJson.slice(0, 1024)}`.toLowerCase(),
  };

  frames.push(frame);
  let removedFrame: LoggedFrame | undefined;
  if (frames.length > MAX_LOG_FRAMES) {
    removedFrame = frames.shift();
  }

  protocolCount.textContent = String(frames.length);
  const filter = protocolFilter.value.trim().toLowerCase();
  if (removedFrame) {
    protocolList.querySelector(`[data-frame-id="${removedFrame.id}"]`)?.remove();
  }
  if (matchesFilter(frame, filter)) {
    const wasAtBottom =
      protocolList.scrollHeight - protocolList.scrollTop - protocolList.clientHeight < 28;
    protocolList.append(buildProtocolRow(frame));
    if (wasAtBottom) {
      protocolList.scrollTop = protocolList.scrollHeight;
    }
  }
}

function isCompatibleFieldValue(
  type: SettingsSchema['sections'][number]['fields'][number]['type'],
  val: unknown,
): boolean {
  if (type === 'boolean') return typeof val === 'boolean';
  if (type === 'number') return typeof val === 'number' && Number.isFinite(val);
  return typeof val === 'string';
}

function renderSettingsForm(schema: SettingsSchema | undefined): void {
  const sections = Array.isArray(schema?.sections) ? schema.sections : [];
  currentSchema = { sections };

  if (sections.length === 0) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'This plugin declares no settings fields.';
    settingsForm.replaceChildren(p);
    updateStatePanel();
    return;
  }

  const nextDefaults: SettingsValues = {};
  for (const sec of sections) {
    for (const field of sec.fields ?? []) {
      const existing = Object.prototype.hasOwnProperty.call(currentSettings, field.key)
        ? currentSettings[field.key]
        : undefined;
      nextDefaults[field.key] =
        existing !== undefined && isCompatibleFieldValue(field.type, existing)
          ? existing
          : field.default;
    }
  }
  currentSettings = nextDefaults;

  const frag = document.createDocumentFragment();
  let rowIndex = 0;
  for (const sec of sections) {
    const box = document.createElement('div');
    box.className = 'settings-section';
    const h = document.createElement('h5');
    h.textContent = sec.title;
    box.append(h);
    if (sec.description) {
      const p = document.createElement('p');
      p.className = 'section-desc';
      p.textContent = sec.description;
      box.append(p);
    }

    for (const field of sec.fields ?? []) {
      const row = document.createElement('div');
      row.className = 'setting-row';

      const labelWrap = document.createElement('div');
      labelWrap.className = 'setting-label';
      const lbl = document.createElement('label');
      lbl.htmlFor = `setting-control-${rowIndex++}`;
      lbl.textContent = field.label;
      labelWrap.append(lbl);
      if (field.description) {
        const desc = document.createElement('span');
        desc.className = 'setting-desc';
        desc.id = `${lbl.htmlFor}-description`;
        desc.textContent = field.description;
        labelWrap.append(desc);
      }

      const pushValue = (val: boolean | number | string) => {
        currentSettings = { ...currentSettings, [field.key]: val };
        session?.setSettings(currentSettings);
        updateStatePanel();
      };

      let control: HTMLElement;
      const curVal = Object.prototype.hasOwnProperty.call(currentSettings, field.key)
        ? currentSettings[field.key]
        : field.default;

      if (field.type === 'boolean') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = Boolean(curVal);
        input.onchange = () => pushValue(input.checked);
        control = input;
      } else if (field.type === 'select') {
        const sel = document.createElement('select');
        for (const opt of field.options) {
          const o = document.createElement('option');
          o.value = opt.value;
          o.textContent = opt.label;
          if (String(curVal) === opt.value) o.selected = true;
          sel.append(o);
        }
        sel.onchange = () => pushValue(sel.value);
        control = sel;
      } else if (field.type === 'number') {
        const input = document.createElement('input');
        input.type = 'number';
        input.value = String(curVal);
        if (field.min !== undefined) input.min = String(field.min);
        if (field.max !== undefined) input.max = String(field.max);
        if (field.step !== undefined) input.step = String(field.step);
        input.style.width = '84px';
        input.onchange = () => {
          const num = Number(input.value);
          if (Number.isFinite(num)) pushValue(num);
        };
        control = input;
      } else if (field.type === 'color') {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = String(curVal);
        input.oninput = () => pushValue(input.value);
        control = input;
      } else {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = String(curVal);
        if (field.placeholder) input.placeholder = field.placeholder;
        input.onchange = () => pushValue(input.value);
        control = input;
      }

      control.id = lbl.htmlFor;
      if (field.description) control.setAttribute('aria-describedby', `${control.id}-description`);
      row.append(labelWrap, control);
      box.append(row);
    }
    frag.append(box);
  }
  settingsForm.replaceChildren(frag);
  updateStatePanel();
}

function resetSettingsToDefaults(): void {
  const defaults: SettingsValues = {};
  for (const sec of currentSchema.sections) {
    for (const field of sec.fields ?? []) {
      defaults[field.key] = field.default;
    }
  }
  currentSettings = defaults;
  renderSettingsForm(currentSchema);
  session?.setSettings(currentSettings);
}

function renderExportButtons(formats: ExportFormat[]): void {
  currentExports = formats;
  const frag = document.createDocumentFragment();
  for (const fmt of formats) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = fmt === 'print-html' ? 'Print HTML' : `Export ${fmt.toUpperCase()}`;
    btn.onclick = () => void runExport(fmt);
    frag.append(btn);
  }
  exportButtons.replaceChildren(frag);
}

function switchTab(tabName: string): void {
  document.querySelectorAll<HTMLElement>('.tab').forEach((el) => {
    const isActive = el.getAttribute('data-tab') === tabName;
    el.classList.toggle('active', isActive);
    el.setAttribute('aria-selected', String(isActive));
    el.setAttribute('tabindex', isActive ? '0' : '-1');
  });
  document.querySelectorAll<HTMLElement>('.tab-panel').forEach((el) => {
    const isActive = el.id === `tab-${tabName}`;
    el.classList.toggle('active', isActive);
    el.hidden = !isActive;
  });
}

async function runExport(format: ExportFormat): Promise<void> {
  if (!session || session.currentState !== 'ready') return;
  switchTab('exports');
  revokeLastExportUrl();
  exportPreview.textContent = `Exporting ${format}…`;
  try {
    const result = await session.export(format, {
      scale: 2,
      backgroundColor: themeSelect.value === 'dark' ? '#0f172a' : '#ffffff',
    });

    const { blob, filename, mimeType } = exportResultToBlob(format, result);

    const header = document.createElement('div');
    header.className = 'panel-toolbar';
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = `${format.toUpperCase()} · ${mimeType} · ${formatBytes(blob.size)}`;

    // Security: never keep a persistent <a href="blob:..."> with HTML/SVG MIME type in DOM
    // (opening it in a new tab would execute script in the Dev Shell origin).
    const dlBtn = document.createElement('button');
    dlBtn.className = 'btn primary';
    dlBtn.textContent = 'Download';
    dlBtn.onclick = () => {
      const safeBlob = new Blob([blob], { type: 'application/octet-stream' });
      triggerBlobDownload(safeBlob, filename);
    };
    header.append(info, dlBtn);

    const nodes: HTMLElement[] = [header];

    if (format === 'svg' || format === 'png') {
      const safePreviewMime = format === 'svg' ? 'image/svg+xml' : 'image/png';
      const previewBlob = new Blob([blob], { type: safePreviewMime });
      const url = URL.createObjectURL(previewBlob);
      lastExportObjectUrl = url;
      const img = document.createElement('img');
      img.className = 'export-img';
      img.src = url;
      img.alt = `${format} export preview`;
      nodes.push(img);
    }

    if (format === 'print-html' && typeof result.data === 'string') {
      const printBtn = document.createElement('button');
      printBtn.className = 'btn';
      printBtn.textContent = 'Test isolated print';
      printBtn.title = 'Calls printIsolatedHtml()';
      printBtn.onclick = () => {
        void printIsolatedHtml(result.data as string);
      };
      header.append(printBtn);
    }

    if (typeof result.data === 'string') {
      const pre = document.createElement('pre');
      pre.className = 'json-viewer';
      pre.textContent = result.data.slice(0, 8000);
      nodes.push(pre);
    }

    exportPreview.replaceChildren(...nodes);
  } catch (err) {
    revokeLastExportUrl();
    const p = document.createElement('p');
    p.className = 'proto-err';
    p.textContent = `Export failed: ${err instanceof Error ? err.message : String(err)}`;
    exportPreview.replaceChildren(p);
  }
}

async function populateRootSelect(ds: DataSource): Promise<string | null> {
  const defaultRoot = await ds.getDefaultRootPersonId();
  const people = ds.getSearchablePeople ? await ds.getSearchablePeople() : [];

  const buildOptions = () => {
    const frag = document.createDocumentFragment();
    const nullOpt = document.createElement('option');
    nullOpt.value = '';
    nullOpt.textContent = '(null)';
    frag.append(nullOpt);

    for (const p of people) {
      const opt = document.createElement('option');
      opt.value = p.id;
      const yrs = p.birthYear || p.deathYear ? ` (${p.birthYear ?? '?'}–${p.deathYear ?? ''})` : '';
      opt.textContent = `${p.name}${yrs} [${p.id}]`;
      if (p.id === defaultRoot) opt.selected = true;
      frag.append(opt);
    }
    return frag;
  };

  rootSelect.replaceChildren(buildOptions());
  rootSelect.value = defaultRoot ?? '';
  selectedSelect.replaceChildren(buildOptions());
  selectedSelect.value = defaultRoot ?? '';
  return defaultRoot;
}

function getSelectedDataSource(): DataSource {
  const key = datasetSelect.value;
  if (key === 'wikitree') return builtIns.wikitree;
  if (key === 'lazy') return builtIns.lazy;
  if (key === 'single') return builtIns.single;
  if (key === 'empty') return builtIns.empty;
  if (key === 'custom' && customDataSource) return customDataSource;
  return builtIns.rich;
}

async function resolveDevSupportedFormats(): Promise<DataFormat[]> {
  const override = formatSelect.value;
  if (override !== 'auto') {
    return [override as DataFormat];
  }
  // Read supportedFormats from local manifest.json when available so HMR plugins
  // declaring ['hub'], ['wikitree'], or ['gedcom'] receive their declared format!
  if (serverConfig?.manifestUrl) {
    try {
      const resp = await fetch(serverConfig.manifestUrl);
      if (resp.ok) {
        const json = (await resp.json()) as { supportedFormats?: unknown };
        if (Array.isArray(json.supportedFormats) && json.supportedFormats.length > 0) {
          return json.supportedFormats as DataFormat[];
        }
      }
    } catch {
      // fallback below
    }
  }
  return ['simple', 'hub', 'gedcom', 'wikitree'];
}

async function mountCurrentTarget(): Promise<void> {
  const myEpoch = ++mountEpoch;
  clearCancelTestTimers();
  revokeLastExportUrl();
  showError(null);
  currentManifest = null;
  popupEvents = [];
  requestStartTimes.clear();
  requestMethodById.clear();

  if (session) {
    session.destroy();
    session = null;
  }

  const mode = modeSelect.value as 'sandbox' | 'dev';
  const rawUrl = targetUrlInput.value.trim();
  if (!rawUrl) {
    showError(
      'Enter a manifest.json URL (Sandbox mode) or http://localhost:<port> URL (Vite HMR mode).',
    );
    return;
  }

  if (mode === 'sandbox') lastSandboxUrl = rawUrl;
  else lastDevUrl = rawUrl;

  const pluginKey = `${mode}:${rawUrl}`;
  if (lastMountedPluginKey !== null && lastMountedPluginKey !== pluginKey) {
    currentSettings = {};
    currentPluginState = null;
    renderExportButtons([]);
    renderSettingsForm({ sections: [] });
  }
  lastMountedPluginKey = pluginKey;

  activeDataSource = getSelectedDataSource();
  if (currentRootId === null && rootSelect.options.length === 0) {
    currentRootId = await populateRootSelect(activeDataSource);
    if (myEpoch !== mountEpoch) return;
  }

  activeQueryCache = new QueryCache();
  const allowLocalHttp = Boolean(serverConfig?.allowLocalHttp);

  const newSession = new PaneSession({
    paneId: 'devtools-pane',
    container: paneContainer,
    dataSource: activeDataSource,
    locale: localeSelect.value,
    theme: themeSelect.value as ThemeMode,
    rootPersonId: currentRootId,
    selectedPersonId: currentSelectedId,
    settings: currentSettings,
    pluginState: currentPluginState,
    queryCache: activeQueryCache,
    allowLocalHttpNetworkAccess: allowLocalHttp,
    callbacks: {
      onStateChange: (state, err) => {
        if (myEpoch !== mountEpoch) return;
        setStatus(state);
        if (err) showError(err);
      },
      onReady: (ready: ReadyPayload, activeFormat: DataFormat) => {
        if (myEpoch !== mountEpoch) return;
        metaFormat.textContent = `Format: ${activeFormat}`;
        renderSettingsForm(ready.settingsSchema);
        renderExportButtons(ready.supportedExports);
        updateStatePanel();
      },
      onSelectPerson: (personId) => {
        if (myEpoch !== mountEpoch) return;
        currentSelectedId = personId;
        selectedSelect.value = personId ?? '';
        updateStatePanel();
      },
      onRequestRootPerson: (personId) => {
        if (myEpoch !== mountEpoch) return;
        currentRootId = personId;
        currentSelectedId = personId;
        rootSelect.value = personId;
        selectedSelect.value = personId;
        newSession.setRootPerson(personId);
        newSession.setSelectedPerson(personId);
        updateStatePanel();
      },
      onUpdatePluginState: (ps) => {
        if (myEpoch !== mountEpoch) return;
        currentPluginState = ps;
        updateStatePanel();
      },
      onUpdateSettingsSchema: (sc) => {
        if (myEpoch !== mountEpoch) return;
        renderSettingsForm(sc);
      },
      onPopupBlocked: (info) => {
        if (myEpoch !== mountEpoch) return;
        popupEvents.push({ ...info, time: new Date().toLocaleTimeString() });
        updateStatePanel();
      },
      onFatalError: (err) => {
        if (myEpoch !== mountEpoch) return;
        showError(`Fatal plugin error: ${err.message}${err.stack ? `\n${err.stack}` : ''}`);
      },
      onProtocolMessage: (ev) => {
        if (myEpoch !== mountEpoch) return;
        recordTrace(ev);
      },
    },
  });

  session = newSession;

  try {
    if (mode === 'dev') {
      const supportedFormats = await resolveDevSupportedFormats();
      if (myEpoch !== mountEpoch) return;
      updateNetworkMeta('dev', null);
      metaBundle.textContent = `HMR: ${rawUrl}`;
      await newSession.mountDevMode({
        url: rawUrl,
        supportedFormats,
      });
    } else {
      const loader = new PluginBundleLoader({ allowLocalHttpNetworkAccess: allowLocalHttp });
      const manifestUrl = new URL(rawUrl, window.location.href).href;
      const manifest = await loader.fetchManifest(manifestUrl);
      if (myEpoch !== mountEpoch) return;

      const formatOverride = formatSelect.value;
      const effectiveManifest: PluginManifest =
        formatOverride !== 'auto'
          ? { ...manifest, supportedFormats: [formatOverride as DataFormat] }
          : manifest;

      currentManifest = manifest;
      updateNetworkMeta('sandbox', manifest);
      const verified = await loader.loadVerifiedBundle(effectiveManifest, manifestUrl);
      if (myEpoch !== mountEpoch) return;

      const bundleBytes = new TextEncoder().encode(verified.bundleText).byteLength;
      metaBundle.textContent = `Bundle: ${formatBytes(bundleBytes)} · sha256=${manifest.sha256.slice(0, 12)}…`;
      await newSession.mountBundle(verified);
    }
    if (myEpoch !== mountEpoch) return;
    updateStatePanel();
  } catch (err) {
    if (myEpoch !== mountEpoch) return;
    setStatus('error');
    showError(err instanceof Error ? err.message : String(err));
    updateStatePanel();
  }
}

async function applyDatasetChange(): Promise<void> {
  const myDsEpoch = ++datasetEpoch;
  clearCancelTestTimers();
  activeDataSource = getSelectedDataSource();
  lazyControls.hidden = datasetSelect.value !== 'lazy';
  const nextRoot = await populateRootSelect(activeDataSource);
  if (myDsEpoch !== datasetEpoch) return;

  currentRootId = nextRoot;
  currentSelectedId = nextRoot;
  currentPluginState = null;
  activeQueryCache = new QueryCache();

  if (session) {
    showError(null);
    try {
      await session.switchDataSource(activeDataSource, {
        rootPersonId: currentRootId,
        selectedPersonId: currentSelectedId,
        queryCache: activeQueryCache,
      });
    } catch (err) {
      if (myDsEpoch !== datasetEpoch) return;
      showError(err instanceof Error ? err.message : String(err));
    }
  }
  if (myDsEpoch !== datasetEpoch) return;
  updateStatePanel();
}

// Wire tabs
const tabElements = Array.from(document.querySelectorAll<HTMLElement>('.tab'));
tabElements.forEach((tabEl, idx) => {
  tabEl.addEventListener('click', () => {
    const name = tabEl.getAttribute('data-tab');
    if (name) switchTab(name);
  });
  tabEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const nextIdx =
      e.key === 'ArrowRight'
        ? (idx + 1) % tabElements.length
        : (idx - 1 + tabElements.length) % tabElements.length;
    const nextTab = tabElements[nextIdx];
    const name = nextTab?.getAttribute('data-tab');
    if (nextTab && name) {
      switchTab(name);
      nextTab.focus();
    }
  });
});

viewportWidthSelect.onchange = () => {
  const width = viewportWidthSelect.value;
  const isConstrained = width !== '100%';
  paneContainer.style.width = width;
  paneContainer.classList.toggle('pane-constrained', isConstrained);
};

modeSelect.onchange = () => {
  const nextMode = modeSelect.value as 'sandbox' | 'dev';
  // Navigate with ?mode=dev vs ?mode=sandbox so the server serves the matching strict
  // frame-src CSP (`frame-src 'none'` in Sandbox Mode vs localhost in Vite HMR mode).
  const url = new URL(window.location.href);
  url.searchParams.set('mode', nextMode);
  if (nextMode === 'dev') {
    url.searchParams.set('dev', lastDevUrl);
    url.searchParams.delete('plugin');
  } else {
    url.searchParams.set('plugin', lastSandboxUrl);
    url.searchParams.delete('dev');
  }
  window.location.assign(url.toString());
};

formatSelect.onchange = () => {
  if (targetUrlInput.value.trim()) {
    void mountCurrentTarget();
  }
};

mountBtn.onclick = () => void mountCurrentTarget();
reloadBtn.onclick = () => {
  if (session) {
    showError(null);
    void session.reload().catch((err) => {
      showError(err instanceof Error ? err.message : String(err));
    });
  } else {
    void mountCurrentTarget();
  }
};

rebuildBtn.onclick = async () => {
  metaBuild.textContent = 'Build: running…';
  try {
    const res = await fetch('/__oaks_dev/rebuild', {
      method: 'POST',
      headers: serverConfig?.devToken ? { 'X-Oaks-Dev-Token': serverConfig.devToken } : {},
    });
    const status = (await res.json()) as {
      ok: boolean;
      timestamp?: number;
      bytes?: number;
      warnings?: string[];
      error?: string;
    };
    if (status.ok) {
      metaBuild.textContent = `Build: ok (${formatBytes(status.bytes ?? 0)})`;
      showWarnings(status.warnings);
      showError(null);
      if (modeSelect.value === 'sandbox') {
        if (targetUrlInput.value.trim().startsWith('/__plugin/')) {
          targetUrlInput.value = '/__oaks_dev/manifest.json';
        }
        if (!autoReloadCheck.checked || (status.timestamp ?? 0) > lastMountedBuildTs) {
          lastMountedBuildTs = status.timestamp ?? Date.now();
          await mountCurrentTarget();
        }
      }
    } else {
      metaBuild.textContent = 'Build: failed';
      showError(`Build failed:\n${status.error ?? 'Unknown error'}`);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
};

datasetSelect.onchange = () => void applyDatasetChange();

lazyDelaySelect.onchange = () => {
  builtIns.lazy.delayMs = Number(lazyDelaySelect.value);
  activeQueryCache.clear();
};

lazyFaultSelect.onchange = () => {
  builtIns.lazy.faultMode = lazyFaultSelect.value as FaultMode;
  activeQueryCache.clear();
};

gedcomFileInput.onchange = async () => {
  const file = gedcomFileInput.files?.[0];
  gedcomFileInput.value = '';
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extracted = extractGedcomOrGedzip(bytes);
    const nextDs = new GedcomDataSource({
      id: `custom-${Date.now()}`,
      label: file.name,
      gedcomText: extracted.gedcomText,
      mediaFiles: extracted.mediaFiles,
    });
    customDataSource?.dispose();
    customDataSource = nextDs;

    let opt = datasetSelect.querySelector<HTMLOptionElement>('option[value="custom"]');
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'custom';
      datasetSelect.append(opt);
    }
    opt.textContent = `Custom: ${file.name}`;
    datasetSelect.value = 'custom';
    await applyDatasetChange();
  } catch (err) {
    showError(`Failed to load "${file.name}": ${err instanceof Error ? err.message : String(err)}`);
  }
};

rootSelect.onchange = () => {
  const next = rootSelect.value || null;
  currentRootId = next;
  currentSelectedId = next;
  selectedSelect.value = next ?? '';
  session?.setRootPerson(next);
  session?.setSelectedPerson(next);
  updateStatePanel();
};

selectedSelect.onchange = () => {
  const next = selectedSelect.value || null;
  currentSelectedId = next;
  session?.setSelectedPerson(next);
  updateStatePanel();
};

nullRootBtn.onclick = () => {
  currentRootId = null;
  currentSelectedId = null;
  rootSelect.value = '';
  selectedSelect.value = '';
  session?.setRootPerson(null);
  session?.setSelectedPerson(null);
  updateStatePanel();
};

cancelTestBtn.onclick = () => {
  if (!session) return;
  clearCancelTestTimers();
  const opts = Array.from(rootSelect.options)
    .map((o) => o.value)
    .filter(Boolean);
  if (opts.length < 2) return;
  // Fire 4 rapid root switches alternating distinct people to exercise AbortController cancellation
  const sequence =
    opts.length >= 3
      ? [opts[1]!, opts[2]!, opts[0]!, opts[1]!]
      : [opts[1]!, opts[0]!, opts[1]!, opts[0]!];
  sequence.forEach((id, idx) => {
    const timer = setTimeout(() => {
      currentRootId = id;
      currentSelectedId = id;
      rootSelect.value = id;
      session?.setRootPerson(id);
      session?.setSelectedPerson(id);
      updateStatePanel();
    }, idx * 25);
    cancelTestTimers.push(timer);
  });
};

switchSourceBtn.onclick = async () => {
  if (!session) return;
  const current = datasetSelect.value;
  datasetSelect.value = current === 'rich' ? 'single' : 'rich';
  await applyDatasetChange();
};

themeSelect.onchange = () => {
  const theme = themeSelect.value as ThemeMode;
  paneContainer.classList.toggle('theme-dark', theme === 'dark');
  session?.setTheme(theme);
  updateStatePanel();
};

localeSelect.onchange = () => {
  session?.setLocale(localeSelect.value);
  updateStatePanel();
};

resetSettingsBtn.onclick = () => resetSettingsToDefaults();

protocolFilter.oninput = () => renderProtocolList();
clearProtocolBtn.onclick = () => {
  frames = [];
  selectedFrameId = null;
  requestStartTimes.clear();
  requestMethodById.clear();
  protocolDetail.textContent = 'Protocol log cleared.';
  renderProtocolList();
};

function connectEvents(): void {
  if (typeof EventSource === 'undefined') return;
  eventSource?.close();
  const es = new EventSource('/__oaks_dev/events');
  eventSource = es;

  es.addEventListener('rebuilt', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as {
        timestamp?: number;
        bytes?: number;
        warnings?: string[];
      };
      metaBuild.textContent = `Watch: rebuilt (${formatBytes(data.bytes ?? 0)}) at ${new Date().toLocaleTimeString()}`;
      showWarnings(data.warnings);
      showError(null);
      if (
        autoReloadCheck.checked &&
        modeSelect.value === 'sandbox' &&
        (data.timestamp ?? Date.now()) > lastMountedBuildTs
      ) {
        lastMountedBuildTs = data.timestamp ?? Date.now();
        void mountCurrentTarget();
      }
    } catch {
      // ignore malformed SSE frame
    }
  });

  es.addEventListener('build-error', (ev) => {
    try {
      const data = JSON.parse((ev as MessageEvent).data) as { error?: string };
      metaBuild.textContent = 'Watch: build error';
      showError(`Build error:\n${data.error ?? 'Unknown error'}`);
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    metaBuild.textContent = 'Watch: disconnected (reconnecting…)';
  };
}

window.addEventListener('pagehide', () => {
  clearCancelTestTimers();
  revokeLastExportUrl();
  eventSource?.close();
  eventSource = null;
});

async function bootstrap(): Promise<void> {
  currentRootId = await populateRootSelect(activeDataSource);
  currentSelectedId = currentRootId;
  updateStatePanel();

  const params = new URLSearchParams(window.location.search);
  const queryMode = params.get('mode');
  const queryPlugin = params.get('plugin');
  const queryDev = params.get('dev');

  try {
    const res = await fetch('/__oaks_dev/config.json');
    if (res.ok) {
      const cfg = (await res.json()) as DevServerConfig;
      serverConfig = cfg;
      if (cfg.manifestUrl) lastSandboxUrl = cfg.manifestUrl;
      if (cfg.devUrl) lastDevUrl = cfg.devUrl;

      if (cfg.entry) {
        rebuildBtn.hidden = false;
        autoReloadWrap.hidden = false;
      }
      if (cfg.watching) {
        metaBuild.textContent = cfg.lastBuild?.ok
          ? `Watch: on (${formatBytes(cfg.lastBuild.bytes ?? 0)})`
          : 'Watch: on (build error)';
      }
      if (cfg.lastBuild) {
        lastMountedBuildTs = cfg.lastBuild.timestamp;
        showWarnings(cfg.lastBuild.warnings);
        if (!cfg.lastBuild.ok && cfg.lastBuild.error) {
          showError(`Initial build failed:\n${cfg.lastBuild.error}`);
        }
      }
      if (queryDev || queryMode === 'dev') {
        modeSelect.value = 'dev';
        targetUrlInput.value = queryDev ?? lastDevUrl;
      } else if (queryPlugin || queryMode === 'sandbox') {
        modeSelect.value = 'sandbox';
        targetUrlInput.value = queryPlugin ?? lastSandboxUrl;
      } else if (cfg.devUrl) {
        modeSelect.value = 'dev';
        targetUrlInput.value = cfg.devUrl;
      } else if (cfg.manifestUrl) {
        modeSelect.value = 'sandbox';
        targetUrlInput.value = cfg.manifestUrl;
      }
      connectEvents();
    }
  } catch {
    if (queryDev) {
      modeSelect.value = 'dev';
      targetUrlInput.value = queryDev;
    } else if (queryPlugin) {
      modeSelect.value = 'sandbox';
      targetUrlInput.value = queryPlugin;
    }
  }

  if (targetUrlInput.value.trim()) {
    await mountCurrentTarget();
  }
}

void bootstrap();
