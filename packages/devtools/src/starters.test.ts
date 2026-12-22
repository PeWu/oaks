import { createRequire } from 'node:module';
import { afterEach, expect, it, vi } from 'vitest';
import {
  OaksProtocolError,
  type OaksPluginCallbacks,
  type OaksPluginContext,
} from '@oaksjs/plugin';

// Exercise the real starter callbacks without a browser. React's server renderer
// handles the JSX, while vanilla only needs the text/child operations below.
const fromReact = createRequire(
  new URL('../../../examples/minimal-react-plugin/package.json', import.meta.url),
);
const client = fromReact.resolve('react-dom/client');
afterEach(() => {
  vi.doUnmock('@oaksjs/plugin');
  vi.doUnmock(client);
  vi.unstubAllGlobals();
});

it.each(['minimal-plugin/src/index.ts', 'minimal-react-plugin/src/index.tsx'])(
  '%s recovers from a query failure',
  async (entry) => {
    let callbacks!: OaksPluginCallbacks<'simple'>;
    vi.doMock('@oaksjs/plugin', () => ({
      OaksProtocolError,
      createPlugin: (value: typeof callbacks) => {
        callbacks = value;
      },
    }));
    const app = {
      style: {},
      textContent: '',
      replaceChildren(...items: Array<string | { textContent: string }>) {
        this.textContent = items
          .map((item) => (typeof item === 'string' ? item : item.textContent))
          .join(' ');
      },
    };
    vi.stubGlobal('document', {
      getElementById: () => app,
      createElement: () => ({ style: {}, append() {} }),
    });
    const { renderToStaticMarkup } = fromReact('react-dom/server');
    vi.doMock(client, () => ({
      createRoot: () => ({
        render: (node: unknown) => {
          app.textContent = renderToStaticMarkup(node);
        },
      }),
    }));
    const path = `../../../examples/${entry}`;
    await import(/* @vite-ignore */ path);
    const getPeople = vi
      .fn()
      .mockRejectedValueOnce(new OaksProtocolError({ code: 'RATE_LIMITED', message: 'Try later' }))
      .mockResolvedValue({
        data: {
          individuals: [{ id: 'I2', name: { full: 'Ada' }, famc: [], fams: [] }],
          families: [],
        },
      });
    const ctx = { getPeople } as unknown as OaksPluginContext<'simple'>;
    const render = (id: string | null) => callbacks.onRootPersonChange!(id, ctx);
    await render('I1');
    expect(app.textContent).toContain('Retry');
    await render('I2');
    expect(app.textContent).toContain('Ada');
    await render('I3');
    expect(app.textContent).toContain('Person not found');
    await render(null);
    expect(app.textContent).toContain('No person selected');
    getPeople.mockRejectedValueOnce(new TypeError('unexpected'));
    await expect(render('I1')).rejects.toThrow('unexpected');
  },
);
