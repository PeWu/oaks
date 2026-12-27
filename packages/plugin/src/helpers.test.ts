import { describe, expect, it, vi } from 'vitest';
import { OaksProtocolError } from './client.js';
import {
  OAKS_THEME_CSS,
  autoMountPlugin,
  blobUrlToDataUrl,
  createMediaCache,
  createRenderController,
  createSvgViewport,
  escapeHtml,
  escapeXml,
  formatLifespan,
  formatPersonDisplayName,
  formatSimpleDate,
  formatYear,
  indexSimpleData,
  isCancelledError,
  isColorDark,
  isPartialSubgraph,
  mergeSettings,
  mergeSimpleData,
  resolveOaksCssVariables,
  sanitizeCssColor,
  sanitizeSex,
  validateSettingsSchema,
  wrapPrintHtml,
  wrapSvgPrintHtml,
} from './helpers.js';
import type { SimpleData } from './types.js';

describe('@oaksjs/plugin/helpers', () => {
  it('escapes HTML and XML special characters safely and strips XML control chars', () => {
    expect(escapeHtml(`<script>alert("x" & 'y')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
    expect(escapeXml(`O'Brien & <Co>\x00\x07`)).toBe('O&apos;Brien &amp; &lt;Co&gt;');
  });

  it('formats SimpleDate, years, qualifiers, ranges, historical years (<100), and lifespans across locales', () => {
    expect(formatYear({ year: 1892, qualifier: 'exact' })).toBe('1892');
    expect(formatYear({ year: 1850, qualifier: 'about' })).toBe('c. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'pl' })).toBe('ok. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'de' })).toBe('ca. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'fr' })).toBe('v. 1850');
    expect(formatYear({ year: 1820, qualifier: 'between', end: { year: 1825 } })).toBe(
      'bet. 1820–1825',
    );
    expect(formatYear({ raw: 'Spring 1790' })).toBe('Spring 1790');

    // Years 0..99 must NOT shift to 1900..1999
    expect(formatSimpleDate({ year: 50, month: 5, day: 14, qualifier: 'exact' })).toContain('50');
    expect(formatSimpleDate({ year: 50, month: 5, day: 14, qualifier: 'exact' })).not.toContain(
      '1950',
    );

    expect(
      formatSimpleDate(
        { year: 1926, month: 4, day: 21, qualifier: 'exact' },
        { monthStyle: 'numeric' },
      ),
    ).toBe('1926-04-21');
    expect(
      formatSimpleDate(
        { year: 1926, month: 4, qualifier: 'before' },
        { locale: 'pl', monthStyle: 'numeric' },
      ),
    ).toBe('przed 1926-04');
    expect(formatSimpleDate({ raw: 'Unknown era' })).toBe('Unknown era');

    expect(formatLifespan({ date: { year: 1890 } }, { date: { year: 1962 } })).toBe('1890–1962');
    expect(formatLifespan({ date: { year: 1995 } }, undefined)).toBe('b. 1995');
    expect(formatLifespan({ date: { year: 1995 } }, undefined, { locale: 'pl' })).toBe('ur. 1995');
    expect(formatLifespan({ date: { year: 1995 } }, undefined, { locale: 'de' })).toBe('* 1995');
    expect(formatLifespan(undefined, { date: { year: 1945 } }, { locale: 'fr' })).toBe('d. 1945');
    expect(formatLifespan(undefined, undefined)).toBe('');

    // Suffix qualifiers (Finnish / Hungarian) and additional locales
    expect(formatYear({ year: 1900, qualifier: 'before' }, { locale: 'fi' })).toBe('ennen 1900');
    expect(formatYear({ year: 1900, qualifier: 'after' }, { locale: 'fi' })).toBe('1900 jälkeen');
    expect(
      formatYear({ year: 1900, qualifier: 'between', end: { year: 1910 } }, { locale: 'fi' }),
    ).toBe('1900–1910 välillä');
    expect(formatYear({ year: 1900, qualifier: 'before' }, { locale: 'hu' })).toBe('1900 előtt');
    expect(formatYear({ year: 1900, qualifier: 'after' }, { locale: 'hu' })).toBe('1900 után');
    expect(
      formatYear({ year: 1900, qualifier: 'between', end: { year: 1910 } }, { locale: 'hu' }),
    ).toBe('1900 és 1910 között');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'bg' })).toBe('ок. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'cs' })).toBe('okolo 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'es-ES' })).toBe('aprox. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'it' })).toBe('circa 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'nl_NL' })).toBe('ca. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'pt-BR' })).toBe('aprox. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'ru' })).toBe('ок. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'sv' })).toBe('ung. 1850');
    expect(formatYear({ year: 1850, qualifier: 'about' }, { locale: 'uk' })).toBe('бл. 1850');
    expect(formatLifespan({ date: { year: 1920 } }, undefined, { locale: 'uk' })).toBe('нар. 1920');
    expect(formatLifespan(undefined, { date: { year: 1990 } }, { locale: 'nl' })).toBe(
      'overl. 1990',
    );
  });

  it('indexes and merges SimpleData relationships and detects unfetched frontiers', () => {
    const base: SimpleData = {
      individuals: [
        { id: 'I1', name: { full: 'Child 1' }, sex: 'M', famc: ['F1'], fams: ['F2'], mediaIds: [] },
        {
          id: 'I3',
          name: { full: 'Father' },
          sex: 'M',
          famc: ['F_UNFETCHED'],
          fams: ['F1'],
          mediaIds: [],
        },
      ],
      families: [{ id: 'F1', husb: 'I3', children: ['I1'] }],
    };
    const incoming: SimpleData = {
      individuals: [
        { id: 'I2', name: { full: 'Child 2' }, sex: 'F', famc: ['F1'], fams: [], mediaIds: [] },
        { id: 'I4', name: { full: 'Mother' }, sex: 'F', famc: [], fams: ['F1'], mediaIds: [] },
        { id: 'I5', name: { full: 'Spouse' }, sex: 'F', famc: [], fams: ['F2'], mediaIds: [] },
      ],
      families: [
        { id: 'F1', wife: 'I4', children: ['I2'] },
        { id: 'F2', husb: 'I1', wife: 'I5', children: ['I_MISSING_CHILD'] },
      ],
    };

    const merged = mergeSimpleData(base, incoming);
    const idx = indexSimpleData(merged);
    expect(idx.getParents('I1').map((p) => p.id)).toEqual(['I3', 'I4']);
    expect(idx.getSiblings('I1').map((p) => p.id)).toEqual(['I2']);
    expect(idx.getSpouses('I1').map((p) => p.id)).toEqual(['I5']);
    expect(idx.getChildren('I3').map((p) => p.id)).toEqual(['I1', 'I2']);
    expect(idx.hasUnfetchedParents('I1')).toBe(false);
    expect(idx.hasUnfetchedParents('I3')).toBe(true);
    expect(idx.hasUnfetchedSpouseFamilies('I1')).toBe(true);
    expect(idx.hasUnfetchedSpouseFamilies('I3')).toBe(false);
  });

  it('deduplicates media requests and revokes URLs cleanly in createMediaCache', async () => {
    const getMediaObjectUrl = vi.fn(async (id: string) => `blob:mock/${id}`);
    const revokeMediaObjectUrl = vi.fn();
    const cache = createMediaCache({ getMediaObjectUrl, revokeMediaObjectUrl }, { maxWidth: 120 });

    const [u1, u2] = await Promise.all([cache.get('m1'), cache.get('m1')]);
    expect(u1).toBe('blob:mock/m1');
    expect(u2).toBe('blob:mock/m1');
    expect(getMediaObjectUrl).toHaveBeenCalledTimes(1);
    expect(cache.peek('m1')).toBe('blob:mock/m1');

    cache.clear();
    expect(revokeMediaObjectUrl).toHaveBeenCalledWith('blob:mock/m1');
    expect(cache.peek('m1')).toBeUndefined();
  });

  it('rejects non-blob URLs in blobUrlToDataUrl', async () => {
    await expect(blobUrlToDataUrl('https://evil.example/a.png')).rejects.toThrow(/blob:/);
  });

  it('aborts superseded renders and swallows CANCELLED errors while propagating real errors', async () => {
    const ctrl = createRenderController();
    const signals: AbortSignal[] = [];

    const first = ctrl.run(async (token) => {
      signals.push(token.signal);
      await new Promise<void>((resolve, reject) => {
        token.signal.addEventListener('abort', () =>
          reject(new OaksProtocolError({ code: 'CANCELLED', message: 'aborted' })),
        );
        setTimeout(resolve, 100);
      });
      return 'first';
    });

    const second = ctrl.run(async (token) => {
      signals.push(token.signal);
      return 'second';
    });

    expect(await first).toBeUndefined();
    expect(await second).toBe('second');
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    expect(isCancelledError(new OaksProtocolError({ code: 'CANCELLED', message: 'x' }))).toBe(true);
    expect(isCancelledError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isCancelledError(new Error('boom'))).toBe(false);

    await expect(
      ctrl.run(async () => {
        throw new Error('real failure');
      }),
    ).rejects.toThrow('real failure');
  });

  it('defines light and dark --oaks-* theme tokens and chrome primitives', () => {
    expect(OAKS_THEME_CSS).toContain('--oaks-bg:');
    expect(OAKS_THEME_CSS).toContain('--oaks-canvas:');
    expect(OAKS_THEME_CSS).toContain('--oaks-surface-solid:');
    expect(OAKS_THEME_CSS).toContain('--oaks-accent:');
    expect(OAKS_THEME_CSS).toContain('[data-theme="dark"]');
    expect(OAKS_THEME_CSS).toContain('color-scheme: dark');
    expect(OAKS_THEME_CSS).toContain('.oaks-toolbar');
    expect(OAKS_THEME_CSS).toContain('.oaks-selection-pill');
    expect(OAKS_THEME_CSS).toContain('[data-theme="dark"] .oaks-pill-btn:hover');
    expect(OAKS_THEME_CSS).toContain('@media (max-width: 600px)');
    expect(OAKS_THEME_CSS).toContain('bottom: 76px');
    expect(OAKS_THEME_CSS).toContain('calc(100% - 240px)');
    expect(OAKS_THEME_CSS).toContain('--oaks-text-secondary:');
    expect(OAKS_THEME_CSS).toContain('--oaks-text-muted: #475569;');
    expect(OAKS_THEME_CSS).toContain('--oaks-error-bg:');
    expect(OAKS_THEME_CSS).toContain('@media (pointer: coarse)');
    expect(OAKS_THEME_CSS).toContain('flex-wrap: wrap');
    expect(OAKS_THEME_CSS).toContain('.oaks-notice-inline');
  });

  it('skips autoMountPlugin under Vitest and sanitizes display names, sex, CSS colors, luminance, and print HTML', () => {
    const factory = vi.fn(() => ({
      onInit: () => ({ settingsSchema: { sections: [] }, supportedExports: [] }),
    }));
    expect(autoMountPlugin(factory)).toBeNull();
    expect(factory).not.toHaveBeenCalled();

    expect(formatPersonDisplayName({ name: { full: 'Ada Lovelace' } })).toBe('Ada Lovelace');
    expect(formatPersonDisplayName({ name: { full: '', given: 'Ada', surname: 'Byron' } })).toBe(
      'Ada Byron',
    );
    expect(formatPersonDisplayName({ name: { full: '  ' } }, 'Unknown')).toBe('Unknown');
    expect(formatPersonDisplayName(null)).toBe('N.N.');

    expect(sanitizeSex('M')).toBe('M');
    expect(sanitizeSex('f')).toBe('F');
    expect(sanitizeSex('X')).toBe('X');
    expect(sanitizeSex('invalid')).toBe('U');
    expect(sanitizeSex(123)).toBe('U');

    expect(sanitizeCssColor('#1e293b', '#fff')).toBe('#1e293b');
    expect(sanitizeCssColor('rgb(15, 23, 42)', '#fff')).toBe('rgb(15, 23, 42)');
    expect(sanitizeCssColor('var(--oaks-bg)', '#fff')).toBe('var(--oaks-bg)');
    expect(sanitizeCssColor('red; background: url(https://evil.test)', '#fff')).toBe('#fff');
    expect(sanitizeCssColor(undefined, '#fff')).toBe('#fff');

    expect(isColorDark('#0f172a')).toBe(true);
    expect(isColorDark('#ffffff')).toBe(false);
    expect(isColorDark('rgb(10, 10, 10)')).toBe(true);
    expect(isColorDark('rgb(240, 240, 240)')).toBe(false);

    const html = wrapSvgPrintHtml('<svg><text>Hi</text></svg>', {
      title: 'Tree <A & B>',
      locale: 'pl',
      orientation: 'portrait',
    });
    expect(html).toContain('lang="pl"');
    expect(html).toContain('<title>Tree &lt;A &amp; B&gt;</title>');
    expect(html).toContain('size: portrait');
    expect(html).toContain('<svg><text>Hi</text></svg>');
  });

  it('merges incoming settings onto defaults so omitted keys reset cleanly', () => {
    const defaults = { generations: 4, showDates: true, theme: 'auto' };
    expect(mergeSettings(defaults, { showDates: false })).toEqual({
      generations: 4,
      showDates: false,
      theme: 'auto',
    });
    expect(mergeSettings(defaults, {})).toEqual(defaults);
    expect(mergeSettings(defaults, undefined)).toEqual(defaults);
  });

  it('detects partial subgraphs without false positives on eager local sources', () => {
    expect(isPartialSubgraph({ complete: false }, { isEager: true })).toBe(false);
    expect(
      isPartialSubgraph({ complete: false, scope: { truncated: false } }, { isEager: true }),
    ).toBe(false);
    expect(
      isPartialSubgraph({ complete: false, scope: { truncated: true } }, { isEager: true }),
    ).toBe(true);
    expect(isPartialSubgraph({ complete: false }, { isEager: false })).toBe(true);
    expect(
      isPartialSubgraph({ complete: false, scope: { truncated: false } }, { isEager: false }),
    ).toBe(false);
    expect(isPartialSubgraph({ complete: true }, { isEager: false })).toBe(false);
  });

  it('prevents invalid calendar day rollover, supports compact dates, ignores undefined in mergeSettings, and enhances isColorDark', () => {
    // 31 FEB must not roll over into March
    const febInvalid = formatSimpleDate({ year: 1900, month: 2, day: 31, qualifier: 'exact' });
    expect(febInvalid).toContain('1900');
    expect(febInvalid).not.toMatch(/mar/i);
    expect(
      formatSimpleDate(
        { year: 1900, month: 2, day: 31, qualifier: 'exact' },
        { monthStyle: 'numeric' },
      ),
    ).toBe('1900-02');

    // compact date formatting
    expect(
      formatSimpleDate({ year: 1982, month: 5, day: 14, qualifier: 'about' }, { compact: true }),
    ).toBe('~1982-05-14');
    expect(formatSimpleDate({ year: 1900, qualifier: 'before' }, { compact: true })).toBe('<1900');

    // mergeSettings ignores explicit undefined
    expect(
      mergeSettings(
        { generations: 4, showDates: true },
        { generations: undefined as unknown as number, showDates: false },
      ),
    ).toEqual({ generations: 4, showDates: false });

    // Enhanced isColorDark: named colors, alpha, percentage rgb, hsl, fallbackDark
    expect(isColorDark('navy')).toBe(true);
    expect(isColorDark('white')).toBe(false);
    expect(isColorDark('transparent', true)).toBe(true);
    expect(isColorDark('rgba(0, 0, 0, 0.1)', false)).toBe(false);
    expect(isColorDark('rgba(255, 255, 255, 0.1)', true)).toBe(true);
    expect(isColorDark('rgb(10%, 10%, 10%)')).toBe(true);
    expect(isColorDark('rgb(90%, 90%, 90%)')).toBe(false);
    expect(isColorDark('hsl(220, 50%, 15%)')).toBe(true);
    expect(isColorDark('hsl(60, 80%, 85%)')).toBe(false);
    expect(isColorDark('var(--oaks-bg)', true)).toBe(true);
  });

  it('exports resolveOaksCssVariables, wrapPrintHtml, and validateSettingsSchema', () => {
    const darkCss = resolveOaksCssVariables('dark');
    expect(darkCss).toContain('--oaks-bg: #0f172a;');
    expect(darkCss).toContain('--oaks-error-bg: #450a0a;');

    const printHtml = wrapPrintHtml('<h1>Family Report</h1>', {
      title: 'Report <1>',
      locale: 'en',
      orientation: 'landscape',
      css: 'h1 { font-size: 18px; }',
    });
    expect(printHtml).toContain('lang="en"');
    expect(printHtml).toContain('<title>Report &lt;1&gt;</title>');
    expect(printHtml).toContain('size: landscape');
    expect(printHtml).toContain('<h1>Family Report</h1>');
    expect(printHtml).toContain('h1 { font-size: 18px; }');

    expect(
      validateSettingsSchema({
        sections: [
          {
            id: 'layout',
            title: 'Layout',
            fields: [
              { key: 'gens', type: 'number', label: 'Generations', min: 1, max: 10, default: 4 },
              {
                key: 'dir',
                type: 'select',
                label: 'Direction',
                options: [
                  { value: 'lr', label: 'Left to right' },
                  { value: 'tb', label: 'Top to bottom' },
                ],
                default: 'lr',
              },
            ],
          },
        ],
      }),
    ).toEqual({ valid: true, errors: [] });

    const invalid = validateSettingsSchema({
      sections: [
        {
          id: 'dup',
          title: 'A',
          fields: [
            { key: 'k', type: 'number', label: 'Bad', min: 10, max: 2, step: 0, default: 20 },
            {
              key: 'k',
              type: 'select',
              label: 'Bad select',
              options: [{ value: 'a', label: 'A' }],
              default: 'missing',
            },
          ],
        },
        { id: 'dup', title: '', fields: [] },
      ],
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThanOrEqual(5);
  });

  it('defers setPointerCapture until drag threshold is crossed so clicks are not retargeted', () => {
    const captureSpy = vi.fn();
    const createdElements: Array<Record<string, unknown>> = [];
    const makeEl = (tag: string) => {
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        tabIndex: 0,
        textContent: '',
        dataset: {},
        style: {},
        clientWidth: 800,
        clientHeight: 600,
        classList: {
          add: vi.fn(),
          remove: vi.fn(),
          toggle: vi.fn(),
        },
        setAttribute: vi.fn(),
        appendChild: vi.fn((c: unknown) => c),
        append: vi.fn(),
        replaceChildren: vi.fn(),
        remove: vi.fn(),
        closest: () => null,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
        setPointerCapture: captureSpy,
        hasPointerCapture: () => false,
        releasePointerCapture: vi.fn(),
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          const arr = listeners.get(type) ?? [];
          arr.push(fn);
          listeners.set(type, arr);
        },
        removeEventListener: vi.fn(),
        dispatch: (type: string, event: unknown) => {
          for (const fn of listeners.get(type) ?? []) fn(event);
        },
      };
      createdElements.push(el);
      return el;
    };

    const windowListeners = new Map<string, Array<(e: unknown) => void>>();
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const head = makeEl('head');
    const docEl = makeEl('html');
    (globalThis as Record<string, unknown>).document = {
      head,
      documentElement: docEl,
      getElementById: () => null,
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    };
    (globalThis as Record<string, unknown>).window = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const arr = windowListeners.get(type) ?? [];
        arr.push(fn);
        windowListeners.set(type, arr);
      },
      removeEventListener: vi.fn(),
    };
    const dispatchWin = (type: string, event: unknown) => {
      for (const fn of windowListeners.get(type) ?? []) fn(event);
    };

    try {
      const container = makeEl('div') as unknown as HTMLElement;
      const vp = createSvgViewport({
        container,
        svgId: 'test-svg',
        styleId: 'test-style',
        defaultToolbarLabels: { zoomOut: '-', zoomFit: 'Fit', zoomIn: '+' },
        dragThresholdPx: 4,
      });
      vp.ensureMounted();

      const viewportEl = createdElements.find((el) => el.className === 'oaks-svg-viewport')!;
      const dispatchVp = viewportEl.dispatch as (type: string, event: unknown) => void;

      // Simple click (pointerdown -> tiny move < threshold -> pointerup) must NOT capture pointer
      dispatchVp('pointerdown', {
        pointerId: 1,
        button: 0,
        pointerType: 'mouse',
        clientX: 100,
        clientY: 100,
        target: viewportEl,
      });
      expect(captureSpy).not.toHaveBeenCalled();

      dispatchWin('pointermove', { pointerId: 1, clientX: 101, clientY: 101 });
      expect(captureSpy).not.toHaveBeenCalled();

      dispatchWin('pointerup', { pointerId: 1, clientX: 101, clientY: 101 });
      expect(captureSpy).not.toHaveBeenCalled();

      // Actual drag (>= threshold) MUST capture pointer
      dispatchVp('pointerdown', {
        pointerId: 2,
        button: 0,
        pointerType: 'mouse',
        clientX: 100,
        clientY: 100,
        target: viewportEl,
      });
      expect(captureSpy).not.toHaveBeenCalled();

      dispatchWin('pointermove', { pointerId: 2, clientX: 112, clientY: 100 });
      expect(captureSpy).toHaveBeenCalledWith(2);

      dispatchWin('pointerup', { pointerId: 2, clientX: 112, clientY: 100 });
      vp.destroy();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });
});

it.each(['en', 'pl'])('uses compact year and lifespan labels in %s', (locale) => {
  const options = { locale, compact: true };
  const date = { year: 1900, qualifier: 'before' as const };
  expect(formatYear(date, options)).toBe('<1900');
  expect(formatYear(date, { ...options, includeQualifier: false })).toBe('1900');
  expect(formatYear({ year: 1900, qualifier: 'between', end: { year: 1902 } }, options)).toBe(
    '1900–1902',
  );
  expect(formatLifespan(date, undefined, options)).toBe('*<1900');
  expect(formatLifespan(undefined, date, options)).toBe('†<1900');
});

it.each(['first', 'second', 'both', 'clear'])(
  'isolates media subscribers when cancelling %s',
  async (which) => {
    let release!: (url: string) => void;
    const getMediaObjectUrl = vi.fn(
      (_id: string, _opts?: { signal?: AbortSignal }) =>
        new Promise<string>((r) => {
          release = r;
        }),
    );
    const revokeMediaObjectUrl = vi.fn();
    const cache = createMediaCache({ getMediaObjectUrl, revokeMediaObjectUrl });
    const a = new AbortController(),
      b = new AbortController();
    const first = cache.get('M', { signal: a.signal });
    const second = cache.get('M', { signal: b.signal });
    if (which === 'first' || which === 'both') a.abort();
    if (which === 'second' || which === 'both') b.abort();
    if (which === 'clear') cache.clear();
    if (which !== 'second') expect(await first).toBeNull();
    if (which !== 'first') expect(await second).toBeNull();
    expect(getMediaObjectUrl).toHaveBeenCalledTimes(1);
    const stale = which === 'both' || which === 'clear';
    expect(getMediaObjectUrl.mock.calls[0]?.[1]?.signal?.aborted).toBe(stale);
    release('blob:m');
    if (which === 'first') expect(await second).toBe('blob:m');
    if (which === 'second') expect(await first).toBe('blob:m');
    await Promise.resolve();
    expect(cache.peek('M')).toBe(stale ? undefined : 'blob:m');
    cache.clear();
    expect(revokeMediaObjectUrl).toHaveBeenCalledExactlyOnceWith('blob:m');
  },
);
