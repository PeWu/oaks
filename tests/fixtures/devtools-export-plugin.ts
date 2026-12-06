import { createPlugin } from '__PLUGIN_PKG_ENTRY__';
import { createMediaCache, serializeSvg, svgToPngArrayBuffer } from '__PLUGIN_HELPERS_ENTRY__';

const app = document.getElementById('app')!;
let svgEl: SVGSVGElement | null = null;

createPlugin<'simple'>({
  async onInit(init, ctx) {
    const cache = createMediaCache(ctx);
    const { data } = await ctx.getPeople({ ids: [init.rootPersonId!], depth: 0 });
    const person = data.individuals[0]!;
    const blobUrl = person.primaryMediaId ? await cache.get(person.primaryMediaId) : null;

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 200 120');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('width', '200');
    bg.setAttribute('height', '120');
    bg.setAttribute('fill', '#eef2ff');
    svg.appendChild(bg);
    if (blobUrl) {
      const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
      img.setAttribute('href', blobUrl);
      img.setAttribute('x', '10');
      img.setAttribute('y', '10');
      img.setAttribute('width', '80');
      img.setAttribute('height', '80');
      svg.appendChild(img);
    }
    svgEl = svg;
    app.replaceChildren(svg);
    return { settingsSchema: { sections: [] }, supportedExports: ['svg', 'png'] };
  },
  async onExport(format) {
    if (!svgEl) throw new Error('No SVG');
    if (format === 'svg') {
      const text = await serializeSvg(svgEl, { css: 'rect { stroke: #1e40af; }' });
      return { mimeType: 'image/svg+xml', data: text, filename: 'portrait.svg' };
    }
    const png = await svgToPngArrayBuffer(svgEl, { scale: 1, backgroundColor: '#ffffff' });
    return { mimeType: 'image/png', data: png, filename: 'portrait.png' };
  },
});
