import {
  createPlugin,
  type ExportFormat,
  type InitPayload,
  type OaksPluginContext,
  type SettingsSchema,
  type SettingsValues,
  type SimpleData,
  type SimpleIndividual,
} from '@oaksjs/plugin';

const STRINGS = {
  en: {
    sectionDisplay: 'Display Options',
    generationsLabel: 'Ancestor Generations',
    showDatesLabel: 'Show Birth/Death Years',
    accentLabel: 'Accent Color',
    partialBanner: 'Showing partial dataset (lazy remote source).',
    workerOk: 'Worker OK',
    selectBtn: 'Select',
    rootBtn: 'Set Root',
    linkBtn: 'Open Profile',
    testCancelBtn: 'Test Cancel',
    testWorkerBtn: 'Test Worker',
    noData: 'No people loaded.',
  },
  pl: {
    sectionDisplay: 'Opcje wyświetlania',
    generationsLabel: 'Pokolenia przodków',
    showDatesLabel: 'Pokaż lata urodzenia/śmierci',
    accentLabel: 'Kolor akcentu',
    partialBanner: 'Wyświetlanie częściowego zbioru danych (źródło zdalne).',
    workerOk: 'Worker OK',
    selectBtn: 'Wybierz',
    rootBtn: 'Pokaż drzewo dla tej osoby',
    linkBtn: 'Otwórz profil',
    testCancelBtn: 'Test anulowania',
    testWorkerBtn: 'Test Workera',
    noData: 'Brak wczytanych osób.',
  },
} as const;

function t(locale: string) {
  return locale.startsWith('pl') ? STRINGS.pl : STRINGS.en;
}

function buildSchema(locale: string): SettingsSchema {
  const s = t(locale);
  return {
    sections: [
      {
        id: 'display',
        title: s.sectionDisplay,
        fields: [
          {
            key: 'generations',
            type: 'number',
            label: s.generationsLabel,
            min: 1,
            max: 6,
            step: 1,
            default: 2,
          },
          {
            key: 'showDates',
            type: 'boolean',
            label: s.showDatesLabel,
            default: true,
          },
          {
            key: 'accentColor',
            type: 'color',
            label: s.accentLabel,
            default: '#2563eb',
          },
        ],
      },
    ],
  };
}

let currentLocale = 'en';
let currentSettings: SettingsValues = { generations: 2, showDates: true, accentColor: '#2563eb' };
let currentRoot: string | null = null;
let currentSelected: string | null = null;
let lastData: SimpleData = { individuals: [], families: [] };
let lastComplete = true;
let workerStatus = 'untested';
let cancelStatus = 'untested';
let mediaUrls = new Map<string, string>();
let activeCtx: OaksPluginContext<'simple'> | null = null;
let renderCount = 0;

function formatYears(ind: SimpleIndividual): string {
  const b = ind.birth?.date?.year ?? '?';
  const d = ind.death?.date?.year ?? '';
  return d ? `${b}–${d}` : `${b}`;
}

async function runBlobWorkerCheck(): Promise<string> {
  return new Promise((resolve) => {
    try {
      const code = `self.onmessage = function(e) { self.postMessage({ pong: e.data * 2 }); };`;
      const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const worker = new Worker(blobUrl);
      const timer = setTimeout(() => {
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        resolve('timeout');
      }, 3000);
      worker.onmessage = (ev) => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        resolve(ev.data?.pong === 42 ? 'ok:42' : `unexpected:${JSON.stringify(ev.data)}`);
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
        resolve(`error:${err.message}`);
      };
      worker.postMessage(21);
    } catch (err) {
      resolve(`throw:${err instanceof Error ? err.message : String(err)}`);
    }
  });
}

async function loadData(ctx: OaksPluginContext<'simple'>) {
  const gens = Number(currentSettings.generations ?? 2);
  if (currentRoot) {
    const [anc, desc, allRes] = await Promise.all([
      ctx.getAncestors({ personId: currentRoot, generations: gens }),
      ctx.getDescendants({ personId: currentRoot, generations: 1 }),
      ctx.getAll(),
    ]);
    const indMap = new Map<string, SimpleIndividual>();
    for (const i of [...anc.data.individuals, ...desc.data.individuals]) {
      indMap.set(i.id, i);
    }
    const famMap = new Map([...anc.data.families, ...desc.data.families].map((f) => [f.id, f]));
    lastData = {
      individuals: Array.from(indMap.values()),
      families: Array.from(famMap.values()),
    };
    lastComplete = allRes.complete;
  } else {
    const allRes = await ctx.getAll();
    lastData = allRes.data;
    lastComplete = allRes.complete;
  }

  // Exercise getMedia for any person with primaryMediaId
  for (const ind of lastData.individuals) {
    if (ind.primaryMediaId && !mediaUrls.has(ind.primaryMediaId)) {
      try {
        const url = await ctx.getMediaObjectUrl(ind.primaryMediaId, { maxWidth: 128 });
        mediaUrls.set(ind.primaryMediaId, url);
      } catch {
        // media may be unavailable
      }
    }
  }
}

function render() {
  renderCount++;
  const rootEl = document.getElementById('app');
  if (!rootEl) return;
  const s = t(currentLocale);
  const accent = String(currentSettings.accentColor ?? '#2563eb');
  const showDates = Boolean(currentSettings.showDates ?? true);

  rootEl.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.id = 'ref-plugin-root';
  wrap.dataset.locale = currentLocale;
  wrap.dataset.rootPerson = currentRoot ?? '';
  wrap.dataset.selectedPerson = currentSelected ?? '';
  wrap.dataset.workerStatus = workerStatus;
  wrap.dataset.cancelStatus = cancelStatus;
  wrap.dataset.renderCount = String(renderCount);
  wrap.style.cssText = 'padding:16px;font-family:system-ui,sans-serif;color:#111827;';

  if (!lastComplete) {
    const banner = document.createElement('div');
    banner.id = 'partial-banner';
    banner.textContent = s.partialBanner;
    banner.style.cssText =
      'background:#fef3c7;border:1px solid #f59e0b;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-size:13px;';
    wrap.appendChild(banner);
  }

  const controls = document.createElement('div');
  controls.style.cssText = 'display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;';

  const workerBtn = document.createElement('button');
  workerBtn.id = 'btn-test-worker';
  workerBtn.textContent = `${s.testWorkerBtn} (${workerStatus})`;
  workerBtn.onclick = async () => {
    workerStatus = await runBlobWorkerCheck();
    render();
  };
  controls.appendChild(workerBtn);

  const cancelBtn = document.createElement('button');
  cancelBtn.id = 'btn-test-cancel';
  cancelBtn.textContent = `${s.testCancelBtn} (${cancelStatus})`;
  cancelBtn.onclick = async () => {
    if (!activeCtx || !currentRoot) return;
    const ac = new AbortController();
    const p = activeCtx.getPeople({ ids: [currentRoot], depth: 1 }, { signal: ac.signal });
    ac.abort();
    try {
      await p;
      cancelStatus = 'not-cancelled';
    } catch (e) {
      cancelStatus = (e as { code?: string })?.code === 'CANCELLED' ? 'cancelled' : 'other-err';
    }
    render();
  };
  controls.appendChild(cancelBtn);
  wrap.appendChild(controls);

  const list = document.createElement('div');
  list.id = 'people-list';
  list.style.cssText =
    'display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;';

  for (const ind of lastData.individuals) {
    const card = document.createElement('div');
    card.className = 'person-card';
    card.dataset.personId = ind.id;
    const isSel = ind.id === currentSelected;
    card.style.cssText = `border:2px solid ${isSel ? accent : '#e5e7eb'};border-radius:8px;padding:10px;background:#fff;`;

    if (ind.primaryMediaId && mediaUrls.has(ind.primaryMediaId)) {
      const img = document.createElement('img');
      img.src = mediaUrls.get(ind.primaryMediaId)!;
      img.alt = ind.name.full;
      img.className = 'person-photo';
      img.style.cssText =
        'width:40px;height:40px;object-fit:cover;border-radius:50%;margin-bottom:6px;';
      card.appendChild(img);
    }

    const title = document.createElement('div');
    title.style.fontWeight = '600';
    title.textContent = ind.name.full;
    card.appendChild(title);

    if (showDates) {
      const dates = document.createElement('div');
      dates.style.cssText = 'font-size:12px;color:#6b7280;';
      dates.textContent = formatYears(ind);
      card.appendChild(dates);
    }

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;';

    const selBtn = document.createElement('button');
    selBtn.textContent = s.selectBtn;
    selBtn.onclick = () => {
      activeCtx?.selectPerson(ind.id);
      activeCtx?.setPluginState({ lastClicked: ind.id });
    };
    actions.appendChild(selBtn);

    const rootBtn = document.createElement('button');
    rootBtn.textContent = s.rootBtn;
    rootBtn.onclick = () => activeCtx?.setRootPerson(ind.id);
    actions.appendChild(rootBtn);

    if (ind.externalLinks?.[0]) {
      const linkUrl = ind.externalLinks[0].url;
      const linkBtn = document.createElement('button');
      linkBtn.className = 'btn-open-link';
      linkBtn.textContent = s.linkBtn;
      linkBtn.onclick = async () => {
        const res = await activeCtx?.openPersonLink(ind.id, linkUrl);
        wrap.dataset.lastLinkResult = JSON.stringify(res);
      };
      actions.appendChild(linkBtn);
    }

    card.appendChild(actions);
    list.appendChild(card);
  }

  wrap.appendChild(list);
  rootEl.appendChild(wrap);
}

createPlugin<'simple'>({
  async onInit(init: InitPayload, ctx) {
    activeCtx = ctx;
    currentLocale = init.locale;
    currentSettings = { ...currentSettings, ...init.settings };
    currentRoot = init.rootPersonId;
    currentSelected = init.selectedPersonId;
    workerStatus = await runBlobWorkerCheck();
    await loadData(ctx);
    render();
    return {
      settingsSchema: buildSchema(currentLocale),
      supportedExports: ['svg', 'png', 'print-html'] satisfies ExportFormat[],
    };
  },
  async onRootPersonChange(personId, ctx) {
    currentRoot = personId;
    await loadData(ctx);
    render();
  },
  onSelectedPersonChange(personId) {
    currentSelected = personId;
    render();
  },
  async onSettingsChange(settings, ctx) {
    currentSettings = { ...currentSettings, ...settings };
    await loadData(ctx);
    render();
  },
  onLocaleChange(locale, ctx) {
    currentLocale = locale;
    ctx.setSettingsSchema(buildSchema(locale));
    render();
  },
  async onExport(format) {
    if (format === 'svg') {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#ffffff"/><text x="16" y="40" font-family="sans-serif" font-size="16">Reference Plugin (${lastData.individuals.length} people)</text></svg>`;
      return { mimeType: 'image/svg+xml', data: svg, filename: 'reference-tree.svg' };
    }
    if (format === 'png') {
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 80;
      const g = canvas.getContext('2d');
      if (g) {
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 200, 80);
        g.fillStyle = '#111827';
        g.fillText(`People: ${lastData.individuals.length}`, 12, 42);
      }
      const blob = await new Promise<Blob>((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob failed'))), 'image/png'),
      );
      return {
        mimeType: 'image/png',
        data: await blob.arrayBuffer(),
        filename: 'reference-tree.png',
      };
    }
    const items = lastData.individuals.map((i) => `<li>${i.name.full}</li>`).join('');
    return {
      mimeType: 'text/html',
      data: `<!DOCTYPE html><html><head><title>Reference Print</title></head><body><h1>People</h1><ul>${items}</ul></body></html>`,
      filename: 'reference-tree.html',
    };
  },
});
