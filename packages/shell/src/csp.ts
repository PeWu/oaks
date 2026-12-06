import { isValidNetworkOriginWithOptions } from '@oaksjs/plugin/manifest';

/** Parameters for generating a plugin iframe's Content Security Policy (`buildPluginCsp`). */
export interface BuildCspOptions {
  nonce: string;
  networkAccess?: readonly string[];
  /** Testing only: allow http://localhost[:port] or http://127.0.0.1[:port] in networkAccess. */
  allowLocalHttpNetworkAccess?: boolean;
}

/**
 * Builds the strict `<meta http-equiv="Content-Security-Policy">` value for an
 * OAKS v1 plugin `srcdoc` iframe.
 *
 * Offline default:
 *   default-src 'none'; script-src 'nonce-<N>' blob:; style-src 'unsafe-inline';
 *   img-src blob: data:; font-src data:; worker-src blob:;
 *
 * Network-enabled relaxation adds validated origins ONLY to `connect-src` and
 * `img-src`. `script-src` is NEVER loosened.
 */
export function buildPluginCsp(options: BuildCspOptions): string {
  const { nonce, networkAccess = [], allowLocalHttpNetworkAccess = false } = options;
  if (!/^[a-f0-9]{16,}$/i.test(nonce)) {
    throw new Error('Invalid cryptographic nonce for plugin CSP');
  }

  const validOrigins: string[] = [];
  for (const origin of networkAccess) {
    if (!isValidNetworkOriginWithOptions(origin, { allowLocalHttp: allowLocalHttpNetworkAccess })) {
      throw new Error(`Rejected invalid networkAccess origin: "${origin}"`);
    }
    if (!validOrigins.includes(origin)) {
      validOrigins.push(origin);
    }
  }

  const directives = [
    `default-src 'none'`,
    `script-src 'nonce-${nonce}' blob:`,
    `style-src 'unsafe-inline'`,
    validOrigins.length > 0
      ? `img-src blob: data: ${validOrigins.join(' ')}`
      : `img-src blob: data:`,
    `font-src data:`,
    `worker-src blob:`,
  ];

  if (validOrigins.length > 0) {
    directives.push(`connect-src ${validOrigins.join(' ')}`);
  }

  return directives.join('; ') + ';';
}

/**
 * Recommended host-page `frame-src` CSP directive to block iframe self-navigation
 * exfiltration (`window.location = "https://..."` / `<meta http-equiv="refresh">`).
 */
export function buildHostFrameSrcDirective(options?: { devMode?: boolean }): string {
  if (options?.devMode) {
    return 'frame-src http://localhost:* http://127.0.0.1:*';
  }
  return "frame-src 'none'";
}

/**
 * Zero-egress CSP enforced inside the sandboxed `print-html` iframe.
 */
export const PRINT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Parameters for generating the host-controlled `srcdoc` HTML wrapper (`buildSrcdocHtml`). */
export interface BuildSrcdocOptions {
  nonce: string;
  bootstrapToken: string;
  csp: string;
  title?: string;
}

/**
 * Generates the host-controlled `srcdoc` HTML wrapper for an OAKS v1 plugin.
 *
 * Security invariants:
 * - `<meta http-equiv="Content-Security-Policy">` is the FIRST tag in `<head>`.
 * - Bootstrap script verifies `event.source === window.parent` and `bootstrapToken`,
 *   immediately removes its `window` message listener, stores the transferred
 *   `MessagePort`, and loads the verified bundle via a local `blob:` `<script>`
 *   (avoiding `</script>` HTML parser breakout and `'unsafe-inline'`).
 */
export function buildSrcdocHtml(options: BuildSrcdocOptions): string {
  const { nonce, bootstrapToken, csp, title = 'OAKS Plugin' } = options;

  const bootstrapScript = `(function(){
  'use strict';
  var TOKEN = ${JSON.stringify(bootstrapToken)};
  var port = null;
  var booted = false;

  function reportError(message, stack, source) {
    if (port) {
      try {
        port.postMessage({
          kind: 'notification',
          method: 'fatalError',
          params: { message: String(message || 'Unknown plugin error'), stack: stack ? String(stack) : undefined, source: source }
        });
      } catch (_) {}
    } else if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({
          type: 'oaks:boot-error',
          bootstrapToken: TOKEN,
          message: String(message || 'Unknown plugin error'),
          stack: stack ? String(stack) : undefined
        }, '*');
      } catch (_) {}
    }
  }

  window.onerror = function(message, source, lineno, colno, error) {
    reportError(
      error && error.message ? error.message : String(message),
      error && error.stack ? error.stack : (source ? source + ':' + lineno + ':' + colno : undefined),
      'window.onerror'
    );
  };

  window.onunhandledrejection = function(ev) {
    var reason = ev && ev.reason;
    reportError(
      reason && reason.message ? reason.message : String(reason || 'Unhandled promise rejection'),
      reason && reason.stack ? reason.stack : undefined,
      'unhandledrejection'
    );
  };

  function onBootstrap(ev) {
    if (booted) return;
    if (ev.source !== window.parent) return;
    var data = ev.data;
    if (!data || data.type !== 'oaks:bootstrap' || data.bootstrapToken !== TOKEN) return;
    if (!ev.ports || !ev.ports[0] || typeof data.bundleText !== 'string') return;

    booted = true;
    window.removeEventListener('message', onBootstrap);

    port = ev.ports[0];
    window.__OAKS_PORT__ = port;
    if (Array.isArray(window.__OAKS_PORT_CALLBACKS__)) {
      var cbs = window.__OAKS_PORT_CALLBACKS__.splice(0);
      for (var i = 0; i < cbs.length; i++) {
        try { cbs[i](port); } catch (e) { reportError(e && e.message ? e.message : e, e && e.stack, 'port-cb'); }
      }
    }

    var blob = new Blob([data.bundleText], { type: 'text/javascript' });
    var blobUrl = URL.createObjectURL(blob);
    var script = document.createElement('script');
    script.src = blobUrl;
    script.onload = function() {
      URL.revokeObjectURL(blobUrl);
    };
    script.onerror = function() {
      URL.revokeObjectURL(blobUrl);
      reportError('Failed to execute verified plugin bundle', undefined, 'blob-script');
    };
    document.head.appendChild(script);
  }

  window.addEventListener('message', onBootstrap);
})();`;

  return `<!DOCTYPE html>
<html>
<head>
<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlAttr(title)}</title>
<style>html,body,#app{margin:0;padding:0;width:100%;height:100%;box-sizing:border-box;font-family:system-ui,-apple-system,sans-serif;}</style>
<script nonce="${escapeHtmlAttr(nonce)}">${bootstrapScript}</script>
</head>
<body><div id="app"></div></body>
</html>`;
}

/**
 * Wraps or prepends zero-egress CSP into plugin-generated `print-html`.
 * Any existing `<meta http-equiv="Content-Security-Policy">` in plugin HTML is
 * harmless because CSP policies intersect (most restrictive wins), and prepending
 * our strict policy first guarantees zero network egress and zero script execution.
 */
export function buildPrintHtmlDocument(pluginHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(PRINT_HTML_CSP)}">`;
  const trimmed = pluginHtml.trim();
  const headOpenMatch = /<head(\s[^>]*)?>/i.exec(trimmed);
  if (headOpenMatch && headOpenMatch.index !== undefined) {
    const insertAt = headOpenMatch.index + headOpenMatch[0].length;
    return `${trimmed.slice(0, insertAt)}\n${cspMeta}\n${trimmed.slice(insertAt)}`;
  }
  return `<!DOCTYPE html>
<html>
<head>
${cspMeta}
<meta charset="utf-8">
<title>Print</title>
</head>
<body>
${trimmed}
</body>
</html>`;
}
