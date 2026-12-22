import { createRoot } from 'react-dom/client';
import {
  createPlugin,
  OaksProtocolError,
  type OaksPluginContext,
  type SimpleIndividual,
} from '@oaksjs/plugin';

type ViewState =
  | { status: 'empty' }
  | { status: 'not-found' }
  | {
      status: 'ready';
      person: SimpleIndividual;
      parents: SimpleIndividual[];
      children: SimpleIndividual[];
    };

function PersonList({
  heading,
  items,
  onSelect,
}: {
  heading: string;
  items: SimpleIndividual[];
  onSelect: (personId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section>
      <h2>{heading}</h2>
      {items.map((p) => (
        <a
          key={p.id}
          href="#"
          style={{ display: 'block' }}
          onClick={(e) => {
            e.preventDefault();
            onSelect(p.id);
          }}
        >
          {p.name.full}
        </a>
      ))}
    </section>
  );
}

function App({
  state,
  onSelectRoot,
}: {
  state: ViewState;
  onSelectRoot: (personId: string) => void;
}) {
  return (
    <div style={{ padding: 24 }}>
      {state.status === 'empty' && 'No person selected.'}
      {state.status === 'not-found' && 'Person not found.'}
      {state.status === 'ready' && (
        <>
          <h1>{state.person.name.full}</h1>
          <PersonList heading="Parents" items={state.parents} onSelect={onSelectRoot} />
          <PersonList heading="Children" items={state.children} onSelect={onSelectRoot} />
        </>
      )}
    </div>
  );
}

const root = createRoot(document.getElementById('app')!);

// Monotonic render counter used to discard stale async `getPeople` responses
// if a newer `render()` starts before an earlier fetch resolves.
let renderSeq = 0;

async function render(personId: string | null, ctx: OaksPluginContext<'simple'>) {
  const seq = ++renderSeq;
  const onSelectRoot = (id: string) => ctx.setRootPerson(id);

  if (!personId) {
    root.render(<App state={{ status: 'empty' }} onSelectRoot={onSelectRoot} />);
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
    root.render(
      <div role="alert">
        Could not load this person.{' '}
        <button onClick={() => void render(personId, ctx)}>Retry</button>
      </div>,
    );
    return;
  }
  const { data } = response;
  if (seq !== renderSeq) return;

  const peopleById = new Map(data.individuals.map((p) => [p.id, p]));
  const familiesById = new Map(data.families.map((f) => [f.id, f]));
  const person = peopleById.get(personId);
  if (!person) {
    root.render(<App state={{ status: 'not-found' }} onSelectRoot={onSelectRoot} />);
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

  root.render(
    <App state={{ status: 'ready', person, parents, children }} onSelectRoot={onSelectRoot} />,
  );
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
