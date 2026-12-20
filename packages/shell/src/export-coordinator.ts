import type { ExportFormat, ExportResult } from '@oaksjs/plugin/types';
import { buildPrintHtmlDocument } from './csp.js';

/** Browser `Blob` and suggested filename produced by `exportResultToBlob`. */
export interface ExportBlobResult {
  blob: Blob;
  filename: string;
  mimeType: string;
}

const DEFAULT_EXT: Record<ExportFormat, string> = {
  svg: 'svg',
  png: 'png',
  pdf: 'pdf',
  'print-html': 'html',
};

const EXPECTED_MIME: Record<ExportFormat, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  pdf: 'application/pdf',
  'print-html': 'text/html',
};

function sanitizeFilename(raw: string | undefined, fallback: string): string {
  if (!raw || typeof raw !== 'string') return fallback;
  // Strip ASCII control chars, path separators, and path traversal segments
  // eslint-disable-next-line no-control-regex
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[/\\]+/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 200);
  return cleaned || fallback;
}

function normalizeExportMimeType(format: ExportFormat, rawMime: string | undefined): string {
  const expected = EXPECTED_MIME[format];
  if (!rawMime || typeof rawMime !== 'string') return expected;
  const base = rawMime.split(';')[0]?.trim().toLowerCase() ?? '';
  return base === expected ? rawMime.trim() : expected;
}

/** Wraps a plugin `ExportResult` (`string` or `ArrayBuffer`) into a downloadable `Blob` with a sanitized filename and validated MIME type. */
export function exportResultToBlob(
  format: ExportFormat,
  result: ExportResult,
  fallbackBaseName = 'oaks-export',
): ExportBlobResult {
  const mimeType = normalizeExportMimeType(format, result.mimeType);
  const part: BlobPart =
    typeof result.data === 'string' ? result.data : new Uint8Array(result.data);
  const blob = new Blob([part], { type: mimeType });
  const fallback = `${fallbackBaseName}.${DEFAULT_EXT[format]}`;
  const filename = sanitizeFilename(result.filename, fallback);
  return { blob, filename, mimeType };
}

/** Initiates a browser file download for a `Blob` via a temporary object URL. */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Options controlling hidden iframe placement and print invocation in `printIsolatedHtml`. */
export interface PrintHtmlOptions {
  /** Container to mount the hidden print iframe into (defaults to `document.body`). */
  container?: HTMLElement;
  /** Keep the iframe mounted for inspection in tests instead of auto-removing. */
  keepMountedForTest?: boolean;
  /** Skip calling `contentWindow.print()` (e.g., headless browser verification). */
  skipPrintCall?: boolean;
}

/**
 * Prints plugin-supplied `print-html` inside a hidden iframe with:
 * - `sandbox="allow-same-origin allow-modals"` (STRICTLY NO `allow-scripts`), and
 * - Zero-egress `<meta http-equiv="Content-Security-Policy">` prepended to `<head>`.
 */
export function printIsolatedHtml(
  pluginHtml: string,
  options?: PrintHtmlOptions,
): Promise<{ iframe: HTMLIFrameElement; printed: boolean }> {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement('iframe');
    // Strictly NO allow-scripts: scripting is completely disabled while parent can still call print().
    iframe.setAttribute('sandbox', 'allow-same-origin allow-modals');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('data-oaks-print-frame', 'true');
    iframe.style.position = 'fixed';
    iframe.style.left = '-9999px';
    iframe.style.top = '-9999px';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';

    const sanitizedDoc = buildPrintHtmlDocument(pluginHtml);

    const cleanup = () => {
      if (!options?.keepMountedForTest) {
        try {
          iframe.remove();
        } catch {
          // ignore
        }
      }
    };

    iframe.onload = () => {
      let printed = false;
      try {
        if (!options?.skipPrintCall && iframe.contentWindow) {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
          printed = true;
        }
        resolve({ iframe, printed });
      } catch (err) {
        reject(err);
      } finally {
        if (!options?.keepMountedForTest) {
          setTimeout(cleanup, 1000);
        }
      }
    };

    iframe.onerror = () => {
      cleanup();
      reject(new Error('Failed to load isolated print frame'));
    };

    iframe.srcdoc = sanitizedDoc;
    (options?.container ?? document.body).appendChild(iframe);
  });
}
