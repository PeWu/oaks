import { describe, expect, it } from 'vitest';
import {
  isValidNetworkOrigin,
  resolveLocalizedManifestMetadata,
  validatePluginManifest,
} from './manifest-validator.js';
import { createPlugin, OaksProtocolError } from './client.js';
import type { InitPayload, PluginToShellMessage, ShellToPluginMessage } from './types.js';

const validManifest = {
  id: 'example-tree-plugin',
  title: 'Example Tree Chart',
  description: 'Classic interactive family tree visualization.',
  author: 'Example Team',
  repositoryUrl: 'https://github.com/example/tree-plugin',
  protocolVersion: '1',
  bundleUrl: 'https://cdn.jsdelivr.net/gh/example/tree-plugin@abc123/dist/plugin.js',
  sha256: 'a'.repeat(64),
  networkAccess: [],
  supportedFormats: ['simple', 'gedcom'],
  capabilities: {
    queries: ['getAncestors', 'getDescendants', 'getAll'],
    requiresCompleteDataset: false,
  },
};

describe('manifest validation', () => {
  it('accepts a valid offline manifest', () => {
    const res = validatePluginManifest(validManifest);
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.manifest?.id).toBe('example-tree-plugin');
  });

  it('accepts strict https networkAccess origins', () => {
    expect(isValidNetworkOrigin('https://tile.openstreetmap.org')).toBe(true);
    expect(isValidNetworkOrigin('https://maps.example.com:8443')).toBe(true);
    const res = validatePluginManifest({
      ...validManifest,
      networkAccess: ['https://tile.openstreetmap.org'],
    });
    expect(res.valid).toBe(true);
  });

  it('rejects wildcards, http, paths, and queries in networkAccess', () => {
    for (const bad of [
      'https://*.example.com',
      'http://example.com',
      'https://example.com/tiles',
      'https://example.com/',
      'https://example.com?x=1',
      '*',
    ]) {
      expect(isValidNetworkOrigin(bad)).toBe(false);
      const res = validatePluginManifest({
        ...validManifest,
        networkAccess: [bad],
      });
      expect(res.valid).toBe(false);
    }
  });

  it('rejects invalid sha256, unknown protocolVersion, or unknown fields', () => {
    expect(validatePluginManifest({ ...validManifest, sha256: 'short' }).valid).toBe(false);
    expect(validatePluginManifest({ ...validManifest, protocolVersion: '2' }).valid).toBe(false);
    expect(validatePluginManifest({ ...validManifest, extra: true }).valid).toBe(false);
  });

  it('rejects unsafe bundleUrl schemes', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/javascript,alert(1)', '//evil.com/a.js']) {
      expect(validatePluginManifest({ ...validManifest, bundleUrl: bad }).valid).toBe(false);
    }
    for (const ok of [
      'https://cdn.example.com/p.js',
      'http://localhost:8080/p.js',
      './dist/p.js',
    ]) {
      expect(validatePluginManifest({ ...validManifest, bundleUrl: ok }).valid).toBe(true);
    }
  });

  it('supports lenient runtime validation (strict: false) for forward compatibility', () => {
    const extended = {
      ...validManifest,
      futureField: { enabled: true },
      supportedFormats: ['gedcomx', 'simple'],
      capabilities: {
        queries: ['getAncestors', 'searchPeople'],
        futureCap: true,
      },
      locales: { pl: { title: 'Test', futureLocaleField: 'x' } },
      screenshots: [{ url: './shot.png', futureShotField: 1 }],
      changelog: [{ version: '1.0.0', changes: ['init'], futureLogField: true }],
    };
    expect(validatePluginManifest(extended).valid).toBe(false);
    expect(validatePluginManifest(extended, { strict: false }).valid).toBe(true);

    // Must still contain at least one recognized format
    expect(
      validatePluginManifest({ ...validManifest, supportedFormats: ['gedcomx'] }, { strict: false })
        .valid,
    ).toBe(false);

    // Security-critical fields stay strictly validated
    expect(
      validatePluginManifest({ ...validManifest, protocolVersion: '2' }, { strict: false }).valid,
    ).toBe(false);
    expect(
      validatePluginManifest({ ...validManifest, sha256: 'bad' }, { strict: false }).valid,
    ).toBe(false);
  });

  it('accepts optional README metadata (version, releaseDate, license, readme, preview variants, screenshots, changelog)', () => {
    const res = validatePluginManifest({
      ...validManifest,
      version: '4.2.0',
      releaseDate: '2026-11-26',
      license: 'Apache-2.0',
      homepageUrl: 'https://example.org/tree-plugin/',
      previewImage: './assets/preview.png',
      previewImageDark: './assets/preview-dark.png',
      previewIcon: './assets/preview-icon.png',
      previewIconDark: 'https://example.com/preview-icon-dark.png',
      readme:
        'Interactive **Example** family tree visualization.\n\n- Supports hourglass and ancestor views.',
      screenshots: [
        { url: 'https://example.com/shot.png', caption: 'Hourglass view' },
        { url: './screenshots/vertical.svg', caption: 'Vertical view' },
        { url: 'data:image/svg+xml;utf8,%3Csvg%2F%3E' },
      ],
      changelog: [
        {
          version: '4.2.0',
          date: '2026-11-26',
          changes: ['Simplified orientation toggle', 'Added neighborhood portrait loading'],
        },
      ],
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it('rejects unsafe preview variant URLs', () => {
    for (const field of [
      'previewImage',
      'previewImageDark',
      'previewIcon',
      'previewIconDark',
    ] as const) {
      expect(
        validatePluginManifest({
          ...validManifest,
          [field]: 'javascript:alert(1)',
        }).valid,
      ).toBe(false);
    }
  });

  it('rejects unsafe screenshot URLs and malformed releaseDate or changelog entries', () => {
    expect(
      validatePluginManifest({
        ...validManifest,
        screenshots: [{ url: 'javascript:alert(1)' }],
      }).valid,
    ).toBe(false);
    expect(
      validatePluginManifest({
        ...validManifest,
        releaseDate: 'Nov 26, 2026',
      }).valid,
    ).toBe(false);
    expect(
      validatePluginManifest({
        ...validManifest,
        homepageUrl: 'http://insecure.example.com',
      }).valid,
    ).toBe(false);
    expect(
      validatePluginManifest({
        ...validManifest,
        changelog: [{ version: '1.0.0', changes: [] }],
      }).valid,
    ).toBe(false);
  });

  it('accepts optional locales overrides and rejects malformed locale entries', () => {
    const validWithLocales = validatePluginManifest({
      ...validManifest,
      readme: 'Default English README.',
      locales: {
        pl: {
          title: 'Przykładowy wykres drzewa',
          description: 'Klasyczna interaktywna wizualizacja drzewa genealogicznego.',
          readme: 'Polski opis wtyczki.',
        },
        'pt-BR': {
          description: 'Visualização clássica interativa de árvore genealógica.',
        },
      },
    });
    expect(validWithLocales.valid).toBe(true);
    expect(validWithLocales.errors).toEqual([]);

    // Invalid BCP-47 key
    expect(
      validatePluginManifest({
        ...validManifest,
        locales: { 'not a locale!': { description: 'Bad key' } },
      }).valid,
    ).toBe(false);

    // Unknown nested property
    expect(
      validatePluginManifest({
        ...validManifest,
        locales: { pl: { author: 'Not allowed' } },
      }).valid,
    ).toBe(false);

    // Blank description
    expect(
      validatePluginManifest({
        ...validManifest,
        locales: { pl: { description: '   ' } },
      }).valid,
    ).toBe(false);

    // Non-object locales
    expect(
      validatePluginManifest({
        ...validManifest,
        locales: ['pl'],
      }).valid,
    ).toBe(false);
  });

  it('resolves localized manifest metadata with BCP-47 fallback and field merging', () => {
    const manifest = {
      title: 'Example Tree Chart',
      description: 'Classic interactive family tree visualization.',
      readme: 'Default English README.',
      locales: {
        pl: {
          description: 'Interaktywne drzewo genealogiczne.',
        },
        'pt-BR': {
          title: 'Árvore Genealógica Exemplo',
          description: 'Visualização interativa de árvore genealógica.',
        },
        pt: {
          readme: 'README em português.',
        },
      },
    };

    // Exact match with partial override inherits base title & readme
    expect(resolveLocalizedManifestMetadata(manifest, 'pl')).toEqual({
      title: 'Example Tree Chart',
      description: 'Interaktywne drzewo genealogiczne.',
      readme: 'Default English README.',
    });

    // Regional tag falls back to base language ("pl-PL" -> "pl")
    expect(resolveLocalizedManifestMetadata(manifest, 'pl-PL')).toEqual({
      title: 'Example Tree Chart',
      description: 'Interaktywne drzewo genealogiczne.',
      readme: 'Default English README.',
    });

    // Regional match merges field-by-field with less specific language tag ("pt_br" -> "pt-BR" + "pt")
    expect(resolveLocalizedManifestMetadata(manifest, 'pt_br')).toEqual({
      title: 'Árvore Genealógica Exemplo',
      description: 'Visualização interativa de árvore genealógica.',
      readme: 'README em português.',
    });

    // Unknown or omitted locale returns base metadata
    expect(resolveLocalizedManifestMetadata(manifest, 'fr')).toEqual({
      title: 'Example Tree Chart',
      description: 'Classic interactive family tree visualization.',
      readme: 'Default English README.',
    });
    expect(resolveLocalizedManifestMetadata(manifest)).toEqual({
      title: 'Example Tree Chart',
      description: 'Classic interactive family tree visualization.',
      readme: 'Default English README.',
    });
  });
});

describe('@oaksjs/plugin runtime client', () => {
  it('completes booted -> init -> ready handshake and RPC queries with cancellation', async () => {
    const channel = new MessageChannel();
    const receivedFromPlugin: PluginToShellMessage[] = [];
    let resolvedQuery = false;

    channel.port1.onmessage = (ev: MessageEvent<PluginToShellMessage>) => {
      const msg = ev.data;
      receivedFromPlugin.push(msg);
      if (msg.kind === 'notification' && msg.method === 'booted') {
        const init: InitPayload = {
          protocolVersion: '1',
          paneId: 'pane-1',
          activeFormat: 'simple',
          locale: 'en',
          theme: 'light',
          rootPersonId: 'I1',
          selectedPersonId: 'I1',
          settings: { showDates: true },
          pluginState: null,
          sourceInfo: {
            id: 'demo',
            label: 'Demo Tree',
            nativeFormat: 'gedcom',
            isEager: true,
          },
        };
        channel.port1.postMessage({
          kind: 'notification',
          method: 'init',
          params: init,
        } satisfies ShellToPluginMessage);
      } else if (msg.kind === 'request' && msg.method === 'getAncestors') {
        if (msg.params.generations === 1) {
          channel.port1.postMessage({
            kind: 'response',
            requestId: msg.requestId,
            payload: {
              ok: true,
              result: {
                format: 'simple',
                complete: false,
                data: { individuals: [], families: [] },
              },
            },
          } satisfies ShellToPluginMessage);
        }
      }
    };
    channel.port1.start();

    let readyDone: (() => void) | undefined;
    const readyPromise = new Promise<void>((r) => {
      readyDone = r;
    });

    const handle = createPlugin<'simple'>(
      {
        async onInit(_init, ctx) {
          const res = await ctx.getAncestors({ personId: 'I1', generations: 1 });
          expect(res.format).toBe('simple');
          resolvedQuery = true;

          // Test AbortSignal cancellation
          const ac = new AbortController();
          const cancelledPromise = ctx.getAncestors(
            { personId: 'I1', generations: 99 },
            { signal: ac.signal },
          );
          ac.abort();
          await expect(cancelledPromise).rejects.toMatchObject({ code: 'CANCELLED' });

          readyDone?.();
          return {
            settingsSchema: { sections: [] },
            supportedExports: ['svg'],
          };
        },
      },
      { port: channel.port2 },
    );

    await readyPromise;
    // Allow ready notification to flush
    await new Promise((r) => setTimeout(r, 20));

    expect(resolvedQuery).toBe(true);
    expect(receivedFromPlugin.some((m) => m.kind === 'notification' && m.method === 'booted')).toBe(
      true,
    );
    expect(receivedFromPlugin.some((m) => m.kind === 'notification' && m.method === 'ready')).toBe(
      true,
    );
    expect(
      receivedFromPlugin.some((m) => m.kind === 'notification' && m.method === 'cancelRequest'),
    ).toBe(true);

    handle.destroy();
    channel.port1.close();
  });

  it('preserves OaksProtocolError.code in onExport and aborts pending exports on cancelRequest', async () => {
    const channel = new MessageChannel();
    const responses: Array<{ requestId: string; payload: unknown }> = [];
    let exportSignalAborted = false;

    channel.port1.onmessage = (ev: MessageEvent<PluginToShellMessage>) => {
      const msg = ev.data;
      if (msg.kind === 'notification' && msg.method === 'booted') {
        const init: InitPayload = {
          protocolVersion: '1',
          paneId: 'pane-exp',
          activeFormat: 'simple',
          locale: 'en',
          theme: 'light',
          rootPersonId: 'I1',
          selectedPersonId: 'I1',
          settings: {},
          pluginState: null,
          sourceInfo: { id: 'demo', label: 'Demo', nativeFormat: 'gedcom', isEager: true },
        };
        channel.port1.postMessage({
          kind: 'notification',
          method: 'init',
          params: init,
        } satisfies ShellToPluginMessage);
      } else if (msg.kind === 'response') {
        responses.push({ requestId: msg.requestId, payload: msg.payload });
      }
    };
    channel.port1.start();

    const handle = createPlugin<'simple'>(
      {
        onInit() {
          return { settingsSchema: { sections: [] }, supportedExports: ['svg', 'pdf'] };
        },
        onExport(format, _options, _ctx, signal) {
          if (format === 'pdf') {
            throw new OaksProtocolError({
              code: 'UNSUPPORTED_FORMAT',
              message: 'PDF disabled in test',
            });
          }
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              exportSignalAborted = true;
              reject(new DOMException('aborted', 'AbortError'));
            });
          });
        },
      },
      { port: channel.port2 },
    );

    await new Promise((r) => setTimeout(r, 20));
    channel.port1.postMessage({
      kind: 'request',
      requestId: 'exp_err',
      method: 'export',
      params: { format: 'pdf' },
    } satisfies ShellToPluginMessage);
    channel.port1.postMessage({
      kind: 'request',
      requestId: 'exp_cancel',
      method: 'export',
      params: { format: 'svg' },
    } satisfies ShellToPluginMessage);
    await new Promise((r) => setTimeout(r, 20));
    channel.port1.postMessage({
      kind: 'notification',
      method: 'cancelRequest',
      params: { requestId: 'exp_cancel' },
    } satisfies ShellToPluginMessage);
    await new Promise((r) => setTimeout(r, 20));

    expect(exportSignalAborted).toBe(true);
    expect(responses.find((r) => r.requestId === 'exp_err')?.payload).toEqual({
      ok: false,
      error: { code: 'UNSUPPORTED_FORMAT', message: 'PDF disabled in test' },
    });
    expect(responses.find((r) => r.requestId === 'exp_cancel')?.payload).toEqual({
      ok: false,
      error: { code: 'CANCELLED', message: 'Export cancelled' },
    });

    handle.destroy();
    channel.port1.close();
  });

  it('queues state notifications arriving while async onInit is pending and runs them in order after onInit', async () => {
    const channel = new MessageChannel();
    const order: string[] = [];
    let resolveInitGate: (() => void) | undefined;
    const initGate = new Promise<void>((r) => {
      resolveInitGate = r;
    });

    channel.port1.onmessage = (ev: MessageEvent<PluginToShellMessage>) => {
      const msg = ev.data;
      if (msg.kind === 'notification' && msg.method === 'booted') {
        const init: InitPayload = {
          protocolVersion: '1',
          paneId: 'pane-queue',
          activeFormat: 'simple',
          locale: 'en',
          theme: 'light',
          rootPersonId: 'I1',
          selectedPersonId: null,
          settings: {},
          pluginState: null,
          sourceInfo: { id: 'demo', label: 'Demo', nativeFormat: 'gedcom', isEager: true },
        };
        channel.port1.postMessage({
          kind: 'notification',
          method: 'init',
          params: init,
        } satisfies ShellToPluginMessage);
        // Send state updates immediately before async onInit finishes
        channel.port1.postMessage({
          kind: 'notification',
          method: 'setTheme',
          params: { theme: 'dark' },
        } satisfies ShellToPluginMessage);
        channel.port1.postMessage({
          kind: 'notification',
          method: 'setLocale',
          params: { locale: 'pl' },
        } satisfies ShellToPluginMessage);
        channel.port1.postMessage({
          kind: 'notification',
          method: 'setSelectedPerson',
          params: { personId: 'I2' },
        } satisfies ShellToPluginMessage);
      }
    };
    channel.port1.start();

    const handle = createPlugin<'simple'>(
      {
        async onInit() {
          order.push('onInit:start');
          await initGate;
          order.push('onInit:end');
          return { settingsSchema: { sections: [] }, supportedExports: [] };
        },
        onThemeChange(theme) {
          order.push(`theme:${theme}`);
        },
        onLocaleChange(locale) {
          order.push(`locale:${locale}`);
        },
        onSelectedPersonChange(personId) {
          order.push(`select:${personId}`);
        },
      },
      { port: channel.port2 },
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(['onInit:start']);
    resolveInitGate?.();
    await new Promise((r) => setTimeout(r, 30));

    expect(order).toEqual(['onInit:start', 'onInit:end', 'theme:dark', 'locale:pl', 'select:I2']);

    handle.destroy();
    channel.port1.close();
  });
});
