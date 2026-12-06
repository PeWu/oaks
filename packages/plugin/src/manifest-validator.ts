import {
  OAKS_PROTOCOL_VERSION,
  type DataFormat,
  type PluginManifest,
  type QueryCapability,
} from './types.js';

const VALID_ID = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const VALID_SHA256 = /^[0-9a-f]{64}$/;
const VALID_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isSafeImageRef(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('https://')) {
    try {
      new URL(trimmed);
      return true;
    } catch {
      return false;
    }
  }
  if (trimmed.startsWith('data:image/')) {
    return true;
  }
  // Relative paths without scheme or protocol-relative prefix
  if (!trimmed.startsWith('//') && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return true;
  }
  return false;
}
const VALID_FORMATS: ReadonlySet<string> = new Set<DataFormat>([
  'simple',
  'hub',
  'gedcom',
  'wikitree',
  'gramps',
]);
const VALID_QUERIES: ReadonlySet<string> = new Set<QueryCapability>([
  'getPeople',
  'getAncestors',
  'getDescendants',
  'getAll',
]);

/** Outcome of validating a raw JSON object against the OAKS v1 manifest schema. */
export interface ManifestValidationResult {
  valid: boolean;
  errors: string[];
  manifest?: PluginManifest;
}

/**
 * Validates that a `networkAccess` entry is strictly `https://host[:port]`
 * with no wildcards, path, query, hash, or credentials.
 */
export function isValidNetworkOrigin(origin: string): boolean {
  if (typeof origin !== 'string' || origin.includes('*') || /\s/.test(origin)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.search || parsed.hash) return false;
  if (parsed.pathname !== '/' && parsed.pathname !== '') return false;
  // Ensure canonical origin string without trailing slash
  return parsed.origin === origin;
}

/**
 * Allows `https://host[:port]` plus `http://localhost[:port]` / `http://127.0.0.1[:port]`
 * when `allowLocalHttp` is explicitly enabled (test harnesses only).
 */
export function isValidNetworkOriginWithOptions(
  origin: string,
  options?: { allowLocalHttp?: boolean },
): boolean {
  if (isValidNetworkOrigin(origin)) return true;
  if (!options?.allowLocalHttp) return false;
  if (typeof origin !== 'string' || origin.includes('*') || /\s/.test(origin)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    (parsed.pathname === '/' || parsed.pathname === '') &&
    parsed.origin === origin
  ) {
    return true;
  }
  return false;
}

/**
 * Zero-dependency runtime validator matching `manifest.v1.schema.json`.
 */
export function validatePluginManifest(
  input: unknown,
  options?: { allowLocalHttpNetworkAccess?: boolean },
): ManifestValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['Manifest must be a JSON object'] };
  }

  const obj = input as Record<string, unknown>;
  const allowedKeys = new Set([
    'id',
    'title',
    'description',
    'author',
    'version',
    'releaseDate',
    'license',
    'homepageUrl',
    'repositoryUrl',
    'previewImage',
    'readme',
    'screenshots',
    'changelog',
    'protocolVersion',
    'bundleUrl',
    'sha256',
    'networkAccess',
    'supportedFormats',
    'capabilities',
  ]);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      errors.push(`Unknown manifest property: ${key}`);
    }
  }

  if (typeof obj.id !== 'string' || !VALID_ID.test(obj.id)) {
    errors.push('id must be a lowercase slug matching ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$');
  }
  if (typeof obj.title !== 'string' || obj.title.length < 1 || obj.title.length > 120) {
    errors.push('title must be a non-empty string (max 120 chars)');
  }
  if (
    typeof obj.description !== 'string' ||
    obj.description.length < 1 ||
    obj.description.length > 500
  ) {
    errors.push('description must be a non-empty string (max 500 chars)');
  }
  if (typeof obj.author !== 'string' || obj.author.length < 1 || obj.author.length > 120) {
    errors.push('author must be a non-empty string (max 120 chars)');
  }
  if (obj.version !== undefined) {
    if (
      typeof obj.version !== 'string' ||
      obj.version.trim().length === 0 ||
      obj.version.length > 40
    ) {
      errors.push('version must be a non-empty string (max 40 chars)');
    }
  }
  if (obj.releaseDate !== undefined) {
    if (typeof obj.releaseDate !== 'string' || !VALID_ISO_DATE.test(obj.releaseDate)) {
      errors.push('releaseDate must be an ISO date string (YYYY-MM-DD)');
    }
  }
  if (obj.license !== undefined) {
    if (
      typeof obj.license !== 'string' ||
      obj.license.trim().length === 0 ||
      obj.license.length > 64
    ) {
      errors.push('license must be a non-empty string (max 64 chars)');
    }
  }
  if (obj.homepageUrl !== undefined) {
    if (typeof obj.homepageUrl !== 'string' || !obj.homepageUrl.startsWith('https://')) {
      errors.push('homepageUrl must be an https:// URL');
    } else {
      try {
        new URL(obj.homepageUrl);
      } catch {
        errors.push('homepageUrl is not a valid URL');
      }
    }
  }
  if (obj.repositoryUrl !== undefined) {
    if (typeof obj.repositoryUrl !== 'string' || !obj.repositoryUrl.startsWith('https://')) {
      errors.push('repositoryUrl must be an https:// URL');
    } else {
      try {
        new URL(obj.repositoryUrl);
      } catch {
        errors.push('repositoryUrl is not a valid URL');
      }
    }
  }
  if (obj.previewImage !== undefined) {
    if (typeof obj.previewImage !== 'string' || !isSafeImageRef(obj.previewImage)) {
      errors.push('previewImage must be an https:// URL, relative path, or data:image/ URI');
    }
  }
  if (obj.readme !== undefined) {
    if (
      typeof obj.readme !== 'string' ||
      obj.readme.trim().length === 0 ||
      obj.readme.length > 8000
    ) {
      errors.push('readme must be a non-empty string (max 8000 chars)');
    }
  }
  if (obj.screenshots !== undefined) {
    if (!Array.isArray(obj.screenshots) || obj.screenshots.length > 12) {
      errors.push('screenshots must be an array of at most 12 entries');
    } else {
      obj.screenshots.forEach((shot, idx) => {
        if (!shot || typeof shot !== 'object' || Array.isArray(shot)) {
          errors.push(`screenshots[${idx}] must be an object`);
          return;
        }
        const s = shot as Record<string, unknown>;
        for (const k of Object.keys(s)) {
          if (k !== 'url' && k !== 'caption') {
            errors.push(`Unknown screenshots[${idx}] property: ${k}`);
          }
        }
        if (typeof s.url !== 'string' || !isSafeImageRef(s.url)) {
          errors.push(
            `screenshots[${idx}].url must be an https:// URL, relative path, or data:image/ URI`,
          );
        }
        if (s.caption !== undefined && (typeof s.caption !== 'string' || s.caption.length > 160)) {
          errors.push(`screenshots[${idx}].caption must be a string (max 160 chars)`);
        }
      });
    }
  }
  if (obj.changelog !== undefined) {
    if (!Array.isArray(obj.changelog) || obj.changelog.length > 30) {
      errors.push('changelog must be an array of at most 30 entries');
    } else {
      obj.changelog.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`changelog[${idx}] must be an object`);
          return;
        }
        const c = entry as Record<string, unknown>;
        for (const k of Object.keys(c)) {
          if (k !== 'version' && k !== 'date' && k !== 'changes') {
            errors.push(`Unknown changelog[${idx}] property: ${k}`);
          }
        }
        if (
          typeof c.version !== 'string' ||
          c.version.trim().length === 0 ||
          c.version.length > 40
        ) {
          errors.push(`changelog[${idx}].version must be a non-empty string (max 40 chars)`);
        }
        if (c.date !== undefined && (typeof c.date !== 'string' || !VALID_ISO_DATE.test(c.date))) {
          errors.push(`changelog[${idx}].date must be an ISO date string (YYYY-MM-DD)`);
        }
        if (!Array.isArray(c.changes) || c.changes.length === 0 || c.changes.length > 30) {
          errors.push(`changelog[${idx}].changes must be a non-empty array (max 30 items)`);
        } else {
          c.changes.forEach((item, cIdx) => {
            if (typeof item !== 'string' || item.trim().length === 0 || item.length > 300) {
              errors.push(
                `changelog[${idx}].changes[${cIdx}] must be a non-empty string (max 300 chars)`,
              );
            }
          });
        }
      });
    }
  }
  if (obj.protocolVersion !== OAKS_PROTOCOL_VERSION) {
    errors.push(`protocolVersion must be "${OAKS_PROTOCOL_VERSION}"`);
  }
  if (typeof obj.bundleUrl !== 'string' || obj.bundleUrl.trim().length === 0) {
    errors.push('bundleUrl must be a non-empty string');
  }
  if (typeof obj.sha256 !== 'string' || !VALID_SHA256.test(obj.sha256)) {
    errors.push('sha256 must be a 64-character lowercase hex string');
  }

  if (!Array.isArray(obj.networkAccess)) {
    errors.push('networkAccess must be an array of strict HTTPS origins');
  } else {
    const seen = new Set<string>();
    for (const entry of obj.networkAccess) {
      if (
        typeof entry !== 'string' ||
        !isValidNetworkOriginWithOptions(entry, {
          allowLocalHttp: options?.allowLocalHttpNetworkAccess,
        })
      ) {
        errors.push(
          `Invalid networkAccess origin "${String(entry)}": must be strict https://host[:port] with no wildcards or paths`,
        );
      } else if (seen.has(entry)) {
        errors.push(`Duplicate networkAccess origin "${entry}"`);
      } else {
        seen.add(entry);
      }
    }
  }

  if (!Array.isArray(obj.supportedFormats) || obj.supportedFormats.length === 0) {
    errors.push('supportedFormats must be a non-empty array');
  } else {
    const seen = new Set<string>();
    for (const fmt of obj.supportedFormats) {
      if (typeof fmt !== 'string' || !VALID_FORMATS.has(fmt)) {
        errors.push(`Invalid supportedFormat "${String(fmt)}"`);
      } else if (seen.has(fmt)) {
        errors.push(`Duplicate supportedFormat "${fmt}"`);
      } else {
        seen.add(fmt);
      }
    }
  }

  if (
    !obj.capabilities ||
    typeof obj.capabilities !== 'object' ||
    Array.isArray(obj.capabilities)
  ) {
    errors.push('capabilities must be an object');
  } else {
    const caps = obj.capabilities as Record<string, unknown>;
    for (const key of Object.keys(caps)) {
      if (key !== 'queries' && key !== 'requiresCompleteDataset') {
        errors.push(`Unknown capabilities property: ${key}`);
      }
    }
    if (!Array.isArray(caps.queries) || caps.queries.length === 0) {
      errors.push('capabilities.queries must be a non-empty array');
    } else {
      const seen = new Set<string>();
      for (const q of caps.queries) {
        if (typeof q !== 'string' || !VALID_QUERIES.has(q)) {
          errors.push(`Invalid capability query "${String(q)}"`);
        } else if (seen.has(q)) {
          errors.push(`Duplicate capability query "${q}"`);
        } else {
          seen.add(q);
        }
      }
    }
    if (
      caps.requiresCompleteDataset !== undefined &&
      typeof caps.requiresCompleteDataset !== 'boolean'
    ) {
      errors.push('capabilities.requiresCompleteDataset must be a boolean');
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }
  return { valid: true, errors: [], manifest: obj as unknown as PluginManifest };
}
