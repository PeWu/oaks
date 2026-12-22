import {
  createPlugin,
  OaksProtocolError,
  type OaksPluginContext,
  type SimpleIndividual,
} from '@oaksjs/plugin';

const app = document.getElementById('app')!;
app.style.padding = '24px';

// Monotonic render counter used to discard stale async `getPeople` responses
// if a newer `render()` starts before an earlier fetch resolves.
let renderSeq = 0;

async function render(personId: string | null, ctx: OaksPluginContext<'simple'>) {
  const seq = ++renderSeq;
  if (!personId) {
    app.textContent = 'No person selected.';
    return;
  }

  let response;
  try {
    response = await ctx.getPeople({
      ids: [personId],
      depth: 1,
      includeParents: true,
      includeChildren: true,
    });
  } catch (error) {
    if (!(error instanceof OaksProtocolError)) throw error;
    if (seq !== renderSeq || error.code === 'CANCELLED') return;
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = () => void render(personId, ctx);
    app.replaceChildren('Could not load this person. ', retry);
    return;
  }
  const { data } = response;
  if (seq !== renderSeq) return;

  const peopleById = new Map(data.individuals.map((p) => [p.id, p]));
  const familiesById = new Map(data.families.map((f) => [f.id, f]));
  const person = peopleById.get(personId);
  if (!person) {
    app.textContent = 'Person not found.';
    return;
  }

  const resolve = (ids: (string | undefined)[]) =>
    [...new Set(ids)]
      .map((id) => (id ? peopleById.get(id) : undefined))
      .filter((p): p is SimpleIndividual => Boolean(p));

  const parents = resolve(
    person.famc.flatMap((fid) => [familiesById.get(fid)?.husb, familiesById.get(fid)?.wife]),
  );
  const children = resolve(person.fams.flatMap((fid) => familiesById.get(fid)?.children ?? []));

  const list = (heading: string, items: SimpleIndividual[]) => {
    const section = document.createElement('section');
    const h2 = document.createElement('h2');
    h2.textContent = heading;
    section.append(h2);
    for (const p of items) {
      const link = document.createElement('a');
      link.href = '#';
      link.textContent = p.name.full;
      link.style.display = 'block';
      link.onclick = (e) => {
        e.preventDefault();
        ctx.setRootPerson(p.id);
      };
      section.append(link);
    }
    return items.length > 0 ? [section] : [];
  };

  const h1 = document.createElement('h1');
  h1.textContent = person.name.full;
  app.replaceChildren(h1, ...list('Parents', parents), ...list('Children', children));
}

// `'simple'` is a TypeScript type parameter matching `supportedFormats` in
// manifest.json so `ctx.getPeople()` and other queries are typed as `SimpleData`.
createPlugin<'simple'>({
  async onInit(init, ctx) {
    await render(init.rootPersonId, ctx);
    return { settingsSchema: { sections: [] }, supportedExports: [] };
  },
  onRootPersonChange: render,
});
