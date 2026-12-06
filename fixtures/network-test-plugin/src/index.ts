import { createPlugin } from '@oaksjs/plugin';

/**
 * Fixture plugin declaring `networkAccess` to a test server origin.
 * Reads `allowedUrl` and `blockedUrl` from `init.settings` and attempts fetches
 * to verify scoped CSP relaxation + undeclared origin blocking.
 */
createPlugin<'simple'>({
  async onInit(init) {
    const allowedUrl = String(init.settings.allowedUrl ?? '');
    const blockedUrl = String(init.settings.blockedUrl ?? '');
    const results: Record<string, string> = {};

    if (allowedUrl) {
      try {
        const resp = await fetch(allowedUrl);
        results.allowed = `ok:${resp.status}:${await resp.text()}`;
      } catch (err) {
        results.allowed = `blocked:${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (blockedUrl) {
      try {
        const resp = await fetch(blockedUrl);
        results.blocked = `leaked:${resp.status}`;
      } catch (err) {
        results.blocked = `blocked:${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const root = document.getElementById('app');
    if (root) {
      const pre = document.createElement('pre');
      pre.id = 'network-probe-result';
      pre.textContent = JSON.stringify(results);
      root.appendChild(pre);
    }

    return {
      settingsSchema: { sections: [] },
      supportedExports: [],
    };
  },
});
