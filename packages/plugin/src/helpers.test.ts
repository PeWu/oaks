import { describe, expect, it, vi } from 'vitest';
import { OaksProtocolError } from './client.js';
import {
  OAKS_THEME_CSS,
  autoMountPlugin,
  blobUrlToDataUrl,
  createMediaCache,
  createRenderController,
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
  sanitizeCssColor,
  sanitizeSex,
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
    expect(OAKS_THEME_CSS).toContain('@media (max-width: 420px)');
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
    expect(isPartialSubgraph({ complete: true }, { isEager: false })).toBe(false);
  });
});
