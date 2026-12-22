import { describe, expect, it } from 'vitest';
import { createPlugin, OaksProtocolError } from '@oaksjs/plugin';
import { createMockPluginHost } from './test-harness.js';

describe('createMockPluginHost', () => {
  it('drives init, queries, notifications, locale/theme/settings, and exports over MessageChannel', async () => {
    const host = createMockPluginHost<'simple'>({
      defaultData: {
        individuals: [
          { id: 'I1', name: { full: 'Jan Kowalski' }, sex: 'M', famc: [], fams: [], mediaIds: [] },
        ],
        families: [],
      },
    });

    const events: string[] = [];
    const handle = createPlugin<'simple'>(
      {
        async onInit(init, ctx) {
          events.push(`init:${init.rootPersonId}:${init.locale}:${init.theme}`);
          const res = await ctx.getPeople({ ids: ['I1'], depth: 0 });
          events.push(`people:${res.data.individuals.length}`);
          return { settingsSchema: { sections: [] }, supportedExports: ['svg'] };
        },
        onRootPersonChange(id) {
          events.push(`root:${id}`);
        },
        onSelectedPersonChange(id, ctx) {
          events.push(`select:${id}`);
          if (id) ctx.setPluginState({ last: id });
        },
        onSettingsChange(settings) {
          events.push(`settings:${String(settings.showDates)}`);
        },
        onLocaleChange(locale, ctx) {
          events.push(`locale:${locale}`);
          ctx.setSettingsSchema({ sections: [{ id: 's', title: locale, fields: [] }] });
        },
        onThemeChange(theme) {
          events.push(`theme:${theme}`);
        },
        onExport(format, options) {
          return {
            mimeType: 'image/svg+xml',
            data: `<svg data-scale="${options?.scale ?? 1}"/>`,
            filename: `out.${format}`,
          };
        },
      },
      { port: host.port },
    );

    const ready = await host.init({ rootPersonId: 'I1', locale: 'en', theme: 'light' });
    expect(ready.supportedExports).toEqual(['svg']);
    expect(host.queries).toHaveLength(1);
    expect(host.queries[0]?.method).toBe('getPeople');

    await host.setRootPerson('I2');
    await host.setSelectedPerson('I3');
    await host.setSettings({ showDates: false });
    await host.setLocale('pl');
    await host.setTheme('dark');

    const exported = await host.exportChart('svg', { scale: 3 });
    expect(exported.data).toBe('<svg data-scale="3"/>');

    expect(events).toEqual([
      'init:I1:en:light',
      'people:1',
      'root:I2',
      'select:I3',
      'settings:false',
      'locale:pl',
      'theme:dark',
    ]);
    expect(host.pluginStates).toEqual([{ last: 'I3' }]);
    expect(host.settingsSchemas).toHaveLength(1);
    expect(host.fatalErrors).toEqual([]);

    handle.destroy();
    host.close();
  });

  it('forwards cancelRequest and aborts in-flight query handlers', async () => {
    let abortedInHost = false;
    const host = createMockPluginHost<'simple'>({
      onGetAncestors: (_params, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            abortedInHost = true;
            reject(new Error('aborted'));
          });
        }),
    });

    const ac = new AbortController();
    let caughtCancelled = false;
    const handle = createPlugin<'simple'>(
      {
        onInit(_init, ctx) {
          void ctx
            .getAncestors({ personId: 'I1', generations: 3 }, { signal: ac.signal })
            .catch((e) => {
              if (e instanceof OaksProtocolError && e.code === 'CANCELLED') {
                caughtCancelled = true;
              }
            });
          return { settingsSchema: { sections: [] }, supportedExports: [] };
        },
      },
      { port: host.port },
    );

    await host.init({ rootPersonId: 'I1' });
    await host.flush(10);
    ac.abort();
    await host.flush(20);

    expect(caughtCancelled).toBe(true);
    expect(host.cancelledRequestIds.length).toBe(1);
    expect(abortedInHost).toBe(true);
    expect(host.fatalErrors).toEqual([]);

    handle.destroy();
    host.close();
  });

  it('defaults pluginState to null and provides empty payloads for gedcom and wikitree formats', async () => {
    const gedHost = createMockPluginHost<'gedcom'>({ dataFormat: 'gedcom' });
    let seenPluginState: unknown = 'unset';
    let seenRecords: unknown;
    const gedHandle = createPlugin<'gedcom'>(
      {
        async onInit(init, ctx) {
          seenPluginState = init.pluginState;
          const res = await ctx.getAll();
          seenRecords = res.data.records;
          return { settingsSchema: { sections: [] }, supportedExports: [] };
        },
      },
      { port: gedHost.port },
    );
    await gedHost.init();
    expect(seenPluginState).toBeNull();
    expect(seenRecords).toEqual([]);
    gedHandle.destroy();
    gedHost.close();

    const wtHost = createMockPluginHost<'wikitree'>({ dataFormat: 'wikitree' });
    let seenPeople: unknown;
    const wtHandle = createPlugin<'wikitree'>(
      {
        async onInit(_init, ctx) {
          const res = await ctx.getAll();
          seenPeople = res.data.people;
          return { settingsSchema: { sections: [] }, supportedExports: [] };
        },
      },
      { port: wtHost.port },
    );
    await wtHost.init();
    expect(seenPeople).toEqual([]);
    wtHandle.destroy();
    wtHost.close();
  });

  it('enforces allowedQueries in createMockPluginHost by rejecting undeclared queries with FORBIDDEN', async () => {
    const host = createMockPluginHost<'simple'>({
      allowedQueries: ['getPeople'],
    });

    let caughtCode: string | null = null;
    const handle = createPlugin<'simple'>(
      {
        async onInit(_init, ctx) {
          const ok = await ctx.getPeople({ ids: ['I1'], depth: 0 });
          expect(ok.format).toBe('simple');
          try {
            await ctx.getAll();
          } catch (err) {
            if (err instanceof OaksProtocolError) caughtCode = err.code;
          }
          return { settingsSchema: { sections: [] }, supportedExports: [] };
        },
      },
      { port: host.port },
    );

    await host.init();
    expect(caughtCode).toBe('FORBIDDEN');

    handle.destroy();
    host.close();
  });
});

describe('mock host lifecycle and schema acknowledgements', () => {
  it('settles boot, init, schema and export waits on close and rejects new operations', async () => {
    const host = createMockPluginHost();
    const pending = [
      host.waitForBooted(),
      host.init(),
      host.waitForSettingsSchema(),
      host.exportChart('svg'),
    ];
    await expect(host.init()).rejects.toThrow(/already pending/);
    host.close();
    host.close();
    await Promise.all(
      [
        ...pending,
        host.waitForBooted(),
        host.init(),
        host.waitForSettingsSchema(),
        host.exportChart('svg'),
        host.setLocale('pl'),
        host.flush(),
      ].map((p) => expect(p).rejects.toThrow(/closed/)),
    );
    createMockPluginHost().close();
  });

  it('rejects init after boot but before ready', async () => {
    const host = createMockPluginHost();
    const received = new Promise<void>((resolve) => {
      host.port.onmessage = () => resolve();
    });
    host.port.postMessage({ kind: 'notification', method: 'booted', params: {} });
    const pending = host.init();
    await received;
    host.close();
    await expect(pending).rejects.toThrow(/closed/);
  });

  it('waits for the matching future schema even when locale handling is deferred', async () => {
    const host = createMockPluginHost();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const plugin = createPlugin(
      {
        onInit: () => ({ settingsSchema: { sections: [] }, supportedExports: [] }),
        async onLocaleChange(_locale, ctx) {
          ctx.setSettingsSchema({ sections: [] });
          await gate;
          ctx.setSettingsSchema({ sections: [{ id: 'view', title: 'Widok', fields: [] }] });
        },
      },
      { port: host.port },
    );
    try {
      await host.init();
      const first = host.waitForSettingsSchema();
      const translated = host.waitForSettingsSchema(
        (schema) => schema.sections[0]?.title === 'Widok',
      );
      await Promise.all([host.setLocale('pl'), first]);
      expect(host.settingsSchemas).toHaveLength(1);
      release();
      expect((await translated).sections[0]?.title).toBe('Widok');
      await expect(host.waitForSettingsSchema(undefined, 5)).rejects.toThrow(
        /updateSettingsSchema \(0 received\)/,
      );
    } finally {
      release();
      plugin.destroy();
      host.close();
    }
  });
});
