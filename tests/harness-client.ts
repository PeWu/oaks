import type {
  ExportFormat,
  PluginManifest,
  SettingsSchema,
  SettingsValues,
} from '@oaksjs/plugin/types';
import { PaneSession, PluginBundleLoader, printIsolatedHtml, type DataSource } from '@oaksjs/shell';
import { GedcomDataSource } from '@oaksjs/datasource';
import TREE_A_GEDCOM from './fixtures/tree-a.ged?raw';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const TREE_B_GEDCOM = `0 HEAD
1 CHAR UTF-8
0 @I99@ INDI
1 NAME Zofia /Wiśniewska/
1 SEX F
1 BIRT
2 DATE 1980
0 TRLR`;

function makeSourceA(): GedcomDataSource {
  const mediaFiles = new Map([
    ['media/lukasz.png', { mimeType: 'image/png', bytes: base64ToUint8(TINY_PNG_BASE64) }],
  ]);
  return new GedcomDataSource({
    id: 'tree-a',
    label: 'Tree A',
    gedcomText: TREE_A_GEDCOM,
    mediaFiles,
  });
}

function makeSourceB(): GedcomDataSource {
  return new GedcomDataSource({
    id: 'tree-b',
    label: 'Tree B',
    gedcomText: TREE_B_GEDCOM,
  });
}

function makePartialLazySource(): DataSource<'gedcom'> {
  const base = makeSourceA();
  return {
    id: 'lazy-demo',
    label: 'Lazy Demo',
    nativeFormat: 'gedcom',
    isEager: false,
    getSourceInfo: () => ({ ...base.getSourceInfo(), id: 'lazy-demo', isEager: false }),
    getDefaultRootPersonId: () => base.getDefaultRootPersonId(),
    getPeople: (p, o) => base.getPeople(p, o),
    getAncestors: (p, o) => base.getAncestors(p, o),
    getDescendants: (p, o) => base.getDescendants(p, o),
    async getAll(o) {
      const r = await base.getAll(o);
      return { ...r, complete: false, scope: { truncated: true } };
    },
    getMedia: (id, o) => base.getMedia(id, o),
    getPersonUrl: (id) => base.getPersonUrl(id),
    getPersonWebLinks: (id) => base.getPersonWebLinks(id),
    dispose: () => base.dispose(),
  };
}

interface HarnessApi {
  mount(opts: {
    manifest: PluginManifest;
    source?: 'tree-a' | 'tree-b' | 'lazy';
    settings?: SettingsValues;
    bootTimeoutMs?: number;
    simulatePopupBlocked?: boolean;
    allowLocalHttpNetworkAccess?: boolean;
  }): Promise<{ ok: boolean; error?: string; ready?: unknown; state?: string }>;
  switchToTreeB(): Promise<void>;
  setLocale(locale: string): void;
  exportFormat(format: ExportFormat): Promise<{ mimeType: string; size: number; text?: string }>;
  printMaliciousExport(): Promise<{ sandbox: string | null; parentXss: boolean }>;
  printRawHtml(html: string): Promise<{ sandbox: string | null }>;
  getEvents(): {
    selected: (string | null)[];
    roots: string[];
    pluginStates: unknown[];
    schemas: SettingsSchema[];
    popupBlocked: Array<{ personId: string; url: string }>;
    fatalErrors: unknown[];
  };
}

let activeSession: PaneSession | null = null;
const events = {
  selected: [] as (string | null)[],
  roots: [] as string[],
  pluginStates: [] as unknown[],
  schemas: [] as SettingsSchema[],
  popupBlocked: [] as Array<{ personId: string; url: string }>,
  fatalErrors: [] as unknown[],
};

const api: HarnessApi = {
  async mount(opts) {
    events.selected = [];
    events.roots = [];
    events.pluginStates = [];
    events.schemas = [];
    events.popupBlocked = [];
    events.fatalErrors = [];

    if (activeSession) {
      activeSession.destroy();
      activeSession = null;
    }

    const loader = new PluginBundleLoader({
      allowLocalHttpNetworkAccess: opts.allowLocalHttpNetworkAccess,
    });
    const container = document.getElementById('pane-container')!;
    const ds =
      opts.source === 'tree-b'
        ? makeSourceB()
        : opts.source === 'lazy'
          ? makePartialLazySource()
          : makeSourceA();
    const rootId = await ds.getDefaultRootPersonId();

    try {
      const verified = await loader.loadVerifiedBundle(opts.manifest, window.location.href);
      activeSession = new PaneSession({
        paneId: 'test-pane',
        container,
        dataSource: ds,
        locale: 'en',
        theme: 'light',
        rootPersonId: rootId,
        selectedPersonId: rootId,
        settings: opts.settings ?? {},
        bootTimeoutMs: opts.bootTimeoutMs ?? 8000,
        allowLocalHttpNetworkAccess: opts.allowLocalHttpNetworkAccess,
        windowOpener: opts.simulatePopupBlocked ? () => null : () => ({ closed: false }),
        callbacks: {
          onSelectPerson: (id) => events.selected.push(id),
          onRequestRootPerson: (id) => events.roots.push(id),
          onUpdatePluginState: (st) => events.pluginStates.push(st),
          onUpdateSettingsSchema: (sc) => events.schemas.push(sc),
          onPopupBlocked: (info) => events.popupBlocked.push(info),
          onFatalError: (err) => events.fatalErrors.push(err),
        },
      });
      const ready = await activeSession.mountBundle(verified);
      return { ok: true, ready, state: activeSession.currentState };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        state: activeSession?.currentState ?? 'error',
      };
    }
  },

  async switchToTreeB() {
    if (!activeSession) throw new Error('No session');
    const dsB = makeSourceB();
    const rootB = await dsB.getDefaultRootPersonId();
    await activeSession.switchDataSource(dsB, { rootPersonId: rootB, selectedPersonId: rootB });
  },

  setLocale(locale) {
    activeSession?.setLocale(locale);
  },

  async exportFormat(format) {
    if (!activeSession) throw new Error('No session');
    const res = await activeSession.export(format);
    if (typeof res.data === 'string') {
      return { mimeType: res.mimeType, size: res.data.length, text: res.data };
    }
    return { mimeType: res.mimeType, size: res.data.byteLength };
  },

  async printMaliciousExport() {
    if (!activeSession) throw new Error('No session');
    const res = await activeSession.export('print-html');
    const html = typeof res.data === 'string' ? res.data : new TextDecoder().decode(res.data);
    const { iframe } = await printIsolatedHtml(html, {
      keepMountedForTest: true,
      skipPrintCall: true,
    });
    await new Promise((r) => setTimeout(r, 300));
    const parentXss = Boolean((window as unknown as Record<string, unknown>).__PRINT_XSS);
    return { sandbox: iframe.getAttribute('sandbox'), parentXss };
  },

  async printRawHtml(html: string) {
    const { iframe } = await printIsolatedHtml(html, {
      keepMountedForTest: true,
      skipPrintCall: true,
    });
    await new Promise((r) => setTimeout(r, 300));
    return { sandbox: iframe.getAttribute('sandbox') };
  },

  getEvents() {
    return events;
  },
};

(window as unknown as { __OAKS_HARNESS__: HarnessApi }).__OAKS_HARNESS__ = api;
