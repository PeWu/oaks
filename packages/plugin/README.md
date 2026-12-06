# `@oaksjs/plugin`

Zero-dependency **OAKS v1** (*Open Ancestry & Kinship Spec*) plugin SDK, normative TypeScript protocol types, runtime manifest validator, JSON Schema, and optional tree-shakeable helpers for building sandboxed genealogy visualization plugins.

## Installation

```bash
npm install @oaksjs/plugin
```

## Quick Start

```ts
import { createPlugin } from '@oaksjs/plugin';

createPlugin<'simple'>({
  async onInit(init, ctx) {
    if (init.rootPersonId) {
      const { data } = await ctx.getPeople({ ids: [init.rootPersonId], depth: 1, includeParents: true });
      document.getElementById('app')!.textContent = data.individuals[0]?.name.full ?? '';
    }
    return { settingsSchema: { sections: [] }, supportedExports: [] };
  },
  async onRootPersonChange(personId, ctx) {
    // Re-render for the new root person
  },
});
```

## Documentation

- [OAKS v1 Protocol Specification](https://github.com/PeWu/oaks/blob/main/docs/protocol-v1.md)
- [Plugin Authoring Guide](https://github.com/PeWu/oaks/blob/main/docs/plugin-authoring.md)

## License

Apache-2.0 — see [LICENSE](./LICENSE).
