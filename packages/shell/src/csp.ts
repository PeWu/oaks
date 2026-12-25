import { isValidNetworkOriginWithOptions } from '@oaksjs/plugin/manifest';
import type { ThemeMode } from '@oaksjs/plugin/types';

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
  /** Initial UI theme applied immediately on `<html>` to avoid dark-mode white flash before JS boots. */
  theme?: ThemeMode;
  /** Initial BCP-47 locale tag applied to `<html lang="...">`. */
  locale?: string;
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
  const { nonce, bootstrapToken, csp, title = 'OAKS Plugin', theme, locale } = options;
  const resolvedTheme: ThemeMode = theme === 'dark' ? 'dark' : 'light';
  const htmlAttrs = [
    locale ? `lang="${escapeHtmlAttr(locale)}"` : '',
    theme ? `data-theme="${resolvedTheme}"` : '',
    theme ? `style="color-scheme:${resolvedTheme}"` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const htmlOpenTag = htmlAttrs ? `<html ${htmlAttrs}>` : '<html>';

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
    if (
      !data ||
      data.type !== 'oaks:bootstrap' ||
      data.protocolVersion !== '1' ||
      data.bootstrapToken !== TOKEN
    )
      return;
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
${htmlOpenTag}
<head>
<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlAttr(title)}</title>
<style>:root{color-scheme:light;--oaks-bg:#ffffff;--oaks-canvas:#f8fafc;--oaks-surface:rgba(255,255,255,0.94);--oaks-surface-solid:#f8fafc;--oaks-surface-hover:#f1f5f9;--oaks-text:#0f172a;--oaks-text-secondary:#334155;--oaks-text-muted:#475569;--oaks-border:#e2e8f0;--oaks-border-strong:#cbd5e1;--oaks-accent:#2563eb;--oaks-accent-soft:rgba(37,99,235,0.14);--oaks-accent-text:#1d4ed8;--oaks-selection:#0f172a;--oaks-selection-soft:rgba(15,23,42,0.14);--oaks-selection-shadow:drop-shadow(0 0 4px rgba(15,23,42,0.48));--oaks-shadow:0 2px 12px rgba(15,23,42,0.1);--oaks-warn-bg:#fffbeb;--oaks-warn-border:#f59e0b;--oaks-warn-text:#92400e;--oaks-error-bg:#fef2f2;--oaks-error-border:#fca5a5;--oaks-error-text:#991b1b;--oaks-info-bg:#eff6ff;--oaks-info-border:#bfdbfe;--oaks-info-text:#1e40af;--oaks-radius:8px;}[data-theme="dark"]{color-scheme:dark;--oaks-bg:#0f172a;--oaks-canvas:#0f172a;--oaks-surface:rgba(30,41,59,0.94);--oaks-surface-solid:#1e293b;--oaks-surface-hover:#334155;--oaks-text:#f1f5f9;--oaks-text-secondary:#cbd5e1;--oaks-text-muted:#94a3b8;--oaks-border:#334155;--oaks-border-strong:#475569;--oaks-accent:#60a5fa;--oaks-accent-soft:rgba(96,165,250,0.2);--oaks-accent-text:#93c5fd;--oaks-selection:#f8fafc;--oaks-selection-soft:rgba(248,250,252,0.22);--oaks-selection-shadow:drop-shadow(0 0 5px rgba(248,250,252,0.55));--oaks-shadow:0 2px 14px rgba(0,0,0,0.45);--oaks-warn-bg:#292014;--oaks-warn-border:#d97706;--oaks-warn-text:#fcd34d;--oaks-error-bg:#450a0a;--oaks-error-border:#dc2626;--oaks-error-text:#fecaca;--oaks-info-bg:#172554;--oaks-info-border:#1d4ed8;--oaks-info-text:#bfdbfe;}html,body,#app{margin:0;padding:0;width:100%;height:100%;box-sizing:border-box;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:var(--oaks-bg);color:var(--oaks-text);}:focus:not(:focus-visible){outline:none;}</style>
<script nonce="${escapeHtmlAttr(nonce)}">${bootstrapScript}</script>
</head>
<body><div id="app"></div></body>
</html>`;
}

/**
 * Wraps plugin-generated `print-html` with a host-owned `<head>` whose FIRST tag
 * is the zero-egress `<meta http-equiv="Content-Security-Policy">`.
 *
 * Security invariant: never regex-injects into untrusted HTML, so payloads like
 * `<!-- <head> --><img src="https://...">` or `<img src="..."><head></head>`
 * cannot place subresources ahead of the CSP meta tag.
 */
export function buildPrintHtmlDocument(pluginHtml: string): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(PRINT_HTML_CSP)}">`;

  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(pluginHtml, 'text/html');
    const head = doc.head ?? doc.createElement('head');
    if (!doc.head) {
      doc.documentElement.insertBefore(head, doc.documentElement.firstChild);
    }
    const meta = doc.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', PRINT_HTML_CSP);
    head.insertBefore(meta, head.firstChild);
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  }

  // Non-DOM (Node/SSR) fallback: strip comments and any leading doctype, then
  // unconditionally prepend a host-owned `<!DOCTYPE html><html><head>` containing
  // the CSP meta tag before any untrusted bytes.
  const withoutComments = pluginHtml.replace(/<!--[\s\S]*?-->/g, '');
  const withoutDoctype = withoutComments.replace(/^\s*<!DOCTYPE[^>]*>/i, '').trim();
  return `<!DOCTYPE html>
<html>
<head>
${cspMeta}
<meta charset="utf-8">
${withoutDoctype}`;
}
