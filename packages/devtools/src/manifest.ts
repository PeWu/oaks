import fs from 'node:fs';
import path from 'node:path';
import type { PluginChangelogEntry } from '@oaksjs/plugin/types';

const MAX_CHANGELOG_ENTRIES = 30;
const MAX_CHANGELOG_ITEMS = 30;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Outcome of parsing a Keep-a-Changelog style Markdown file into OAKS changelog entries. */
export interface ParsedChangelogResult {
  entries: PluginChangelogEntry[];
  warnings: string[];
}

/**
 * Parses a Keep-a-Changelog style Markdown file into `PluginChangelogEntry[]`.
 *
 * Recognizes H2 headings such as:
 * - `## [1.2.3] - 2026-12-09`
 * - `## [v1.2.3] - 2026-12-09`
 * - `## 1.2.3 (2026-12-09)`
 * - `## [1.2.3](https://...) - 2026-12-09`
 * - `## [1.2.3]`
 *
 * Skips `## [Unreleased]` / `## Unreleased` sections, collects `-` / `*` bullet items
 * (including under `### Added` / `### Changed` / `### Fixed` subheadings), and ignores
 * Markdown link reference definitions at the bottom of the file.
 */
export function parseChangelogMarkdown(markdown: string): ParsedChangelogResult {
  const warnings: string[] = [];
  const rawEntries: PluginChangelogEntry[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');

  let current: { version: string; date?: string; changes: string[]; changeLines: number[] } | null =
    null;
  let inCodeFence = false;

  const flushCurrent = () => {
    if (!current) return;
    if (current.changes.length > 0) {
      for (let idx = 0; idx < current.changes.length; idx++) {
        const item = current.changes[idx]!;
        const lineNum = current.changeLines[idx] ?? 1;
        if (item.includes('\\n')) {
          warnings.push(
            `CHANGELOG.md line ${lineNum} (${current.version}): bullet contains literal "\\n" escape; use separate bullet items instead.`,
          );
        }
        if (item.length > 300) {
          warnings.push(
            `CHANGELOG.md line ${lineNum} (${current.version}): bullet is ${item.length} characters (max 300 in OAKS manifest schema).`,
          );
        }
      }
      let changes = current.changes;
      if (changes.length > MAX_CHANGELOG_ITEMS) {
        warnings.push(
          `Changelog entry "${current.version}" has ${changes.length} items; truncated to ${MAX_CHANGELOG_ITEMS} to fit the OAKS manifest schema.`,
        );
        changes = changes.slice(0, MAX_CHANGELOG_ITEMS);
      }
      rawEntries.push({
        version: current.version,
        ...(current.date ? { date: current.date } : {}),
        changes,
      });
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const lineNum = i + 1;
    const trimmed = rawLine.trim();

    if (/^```/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    // Stop collecting bullets at Markdown link reference definitions like `[0.1.0]: https://...`
    if (/^\[[^\]]+\]:\s+\S+/.test(trimmed)) {
      flushCurrent();
      continue;
    }

    // H2 release heading
    const h2Match = /^##\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (h2Match) {
      flushCurrent();
      const heading = h2Match[1]!.trim();
      const parsedHeading = parseChangelogHeading(heading);
      if (parsedHeading) {
        current = {
          version: parsedHeading.version,
          ...(parsedHeading.date ? { date: parsedHeading.date } : {}),
          changes: [],
          changeLines: [],
        };
      }
      continue;
    }

    if (!current) continue;

    // Ignore blank lines, horizontal rules, and H3+ category headings (e.g. `### Added`)
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed) || /^#{3,6}\s+/.test(trimmed)) {
      continue;
    }

    // Bullet item (`- ...` or `* ...`)
    const bulletMatch = /^\s*[-*]\s+(.+)$/.exec(rawLine);
    if (bulletMatch) {
      const item = bulletMatch[1]!.trim();
      if (item.length > 0) {
        current.changes.push(item);
        current.changeLines.push(lineNum);
      }
      continue;
    }

    // Indented continuation line of the previous bullet item
    if (/^\s+\S/.test(rawLine) && current.changes.length > 0) {
      const lastIdx = current.changes.length - 1;
      current.changes[lastIdx] = `${current.changes[lastIdx]} ${trimmed}`;
    }
  }

  flushCurrent();

  let entries = rawEntries;
  if (entries.length > MAX_CHANGELOG_ENTRIES) {
    warnings.push(
      `Changelog has ${entries.length} release entries; truncated to newest ${MAX_CHANGELOG_ENTRIES} to fit the OAKS manifest schema.`,
    );
    entries = entries.slice(0, MAX_CHANGELOG_ENTRIES);
  }

  return { entries, warnings };
}

function parseChangelogHeading(heading: string): { version: string; date?: string } | null {
  // Strip optional markdown link target on bracketed version: `[0.1.0](https://...)` -> `[0.1.0]`
  const cleaned = heading.replace(/^\[([^\]]+)\]\([^)]*\)/, '[$1]');

  // Match version token (optionally bracketed) followed by optional separator and ISO date
  const match =
    /^(?:\[([^\]]+)\]|([^\s(\[]+))(?:\s*(?:[-–—]|\()\s*(\d{4}-\d{2}-\d{2})\)?)?(?:\s*[-–—].*)?$/.exec(
      cleaned,
    );
  if (!match) return null;

  let version = (match[1] ?? match[2] ?? '').trim();
  if (!version || /^unreleased$/i.test(version)) {
    return null;
  }

  // Normalize leading `v` before semver digits (e.g. `v0.1.0` -> `0.1.0`)
  if (/^v\d/.test(version)) {
    version = version.slice(1);
  }

  const date = match[3] && ISO_DATE_RE.test(match[3]) ? match[3] : undefined;
  return { version, date };
}

/**
 * Normalizes a `package.json#repository` string or `{ url }` object to an `https://` URL
 * suitable for `manifest.repositoryUrl`. Returns `undefined` if it cannot be normalized.
 */
export function normalizeRepositoryUrl(repository: unknown): string | undefined {
  let raw: string | undefined;
  if (typeof repository === 'string') {
    raw = repository.trim();
  } else if (
    repository &&
    typeof repository === 'object' &&
    !Array.isArray(repository) &&
    typeof (repository as { url?: unknown }).url === 'string'
  ) {
    raw = ((repository as { url: string }).url as string).trim();
  }
  if (!raw) return undefined;

  let normalized = raw.replace(/^git\+/, '');

  // Shorthand prefixes supported by npm `package.json`
  const shorthandMatch = /^(github|gitlab|bitbucket):([^/\s]+\/[^/\s#]+)$/i.exec(normalized);
  if (shorthandMatch) {
    const hostMap: Record<string, string> = {
      github: 'github.com',
      gitlab: 'gitlab.com',
      bitbucket: 'bitbucket.org',
    };
    const host = hostMap[shorthandMatch[1]!.toLowerCase()];
    normalized = `https://${host}/${shorthandMatch[2]}`;
  } else {
    // SCP-like SSH syntax: `git@github.com:owner/repo.git`
    const scpMatch = /^git@([^:/\s]+):(.+)$/.exec(normalized);
    if (scpMatch) {
      normalized = `https://${scpMatch[1]}/${scpMatch[2]}`;
    } else if (/^(?:ssh:\/\/)?git@([^/\s]+)\/(.+)$/.test(normalized)) {
      const sshMatch = /^(?:ssh:\/\/)?git@([^/\s]+)\/(.+)$/.exec(normalized)!;
      normalized = `https://${sshMatch[1]}/${sshMatch[2]}`;
    } else if (normalized.startsWith('git://')) {
      normalized = `https://${normalized.slice('git://'.length)}`;
    }
  }

  normalized = normalized.replace(/\.git$/i, '');

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:') return undefined;
    return parsed.toString().replace(/\/$/, '') === normalized
      ? normalized
      : parsed.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function resolvePackageAuthor(author: unknown): string | undefined {
  if (typeof author === 'string') {
    const trimmed = author.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (
    author &&
    typeof author === 'object' &&
    !Array.isArray(author) &&
    typeof (author as { name?: unknown }).name === 'string'
  ) {
    const trimmed = (author as { name: string }).name.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

function normalizeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith('https://')) return undefined;
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return undefined;
  }
}

/** Options for assembling a complete OAKS v1 manifest from source pieces. */
export interface AssembleManifestOptions {
  /** Absolute path to the source `manifest.json`. */
  manifestPath: string;
  /** Working directory for resolving explicit relative paths (`readmePath`, `changelogPath`). */
  cwd?: string;
  /** Directory of the emitted manifest (used to compute relative default `bundleUrl`). */
  manifestOutDir?: string;
  /** Absolute path of the built bundle (used to compute relative default `bundleUrl`). */
  bundleOutPath?: string;
  /** Computed SHA-256 hex digest of the bundle. */
  sha256?: string;
  /** Overwrite `sha256` even if the source manifest already defines one. */
  overrideSha256?: boolean;
  /** Explicit `bundleUrl` override (takes precedence over source manifest). */
  bundleUrl?: string;
  /** Explicit `version` override (takes precedence over source manifest and `package.json`). */
  version?: string;
  /** Explicit `releaseDate` (`YYYY-MM-DD`) override. */
  releaseDate?: string;
  /** Explicit Markdown file path for `readme` (overrides inline `readme` and auto-discovery). */
  readmePath?: string;
  /** Explicit Keep-a-Changelog file path for `changelog` (overrides inline `changelog` and auto-discovery). */
  changelogPath?: string;
  /** Optional explicit `package.json` path (defaults to sibling `package.json` next to `manifestPath`). */
  packageJsonPath?: string;
}

/** Result of assembling a manifest candidate from source files and build metadata. */
export interface AssembleManifestResult {
  /** Assembled manifest candidate object ready for `validatePluginManifest`. */
  manifest: Record<string, unknown>;
  /** Raw parsed source manifest object prior to assembly. */
  rawManifest: Record<string, unknown>;
  /** Auxiliary files read or checked during assembly (for file watching in `oaks dev`). */
  watchedFiles: string[];
  /** Non-fatal warnings emitted during assembly. */
  warnings: string[];
}

/**
 * Assembles a complete OAKS v1 manifest candidate from a source `manifest.json` plus optional
 * pieces (`package.json`, `PLUGIN_README.md` or `--readme`, `CHANGELOG.md` or `--changelog`,
 * and computed `bundleUrl` / `sha256`).
 *
 * Precedence (highest to lowest):
 * 1. Explicit CLI/API overrides (`bundleUrl`, `version`, `releaseDate`, `readmePath`, `changelogPath`)
 * 2. Explicit fields in source `manifest.json`
 * 3. Sibling `PLUGIN_README.md`, `CHANGELOG.md`, and `package.json`
 * 4. Computed values (`sha256`, relative `bundleUrl`, `releaseDate` derived from `changelog`)
 */
export function assembleManifest(options: AssembleManifestOptions): AssembleManifestResult {
  const manifestPath = path.resolve(options.manifestPath);
  const manifestDir = path.dirname(manifestPath);
  const resolveBase = path.resolve(options.cwd ?? manifestDir);
  const watchedFiles: string[] = [];
  const warnings: string[] = [];

  const parsedRaw: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error(`Manifest must be a JSON object: ${manifestPath}`);
  }
  const rawManifest = parsedRaw as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...rawManifest };

  // Optional fallback metadata from sibling package.json
  const pkgPath = options.packageJsonPath
    ? path.resolve(resolveBase, options.packageJsonPath)
    : path.join(manifestDir, 'package.json');
  let pkg: Record<string, unknown> | null = null;
  if (fs.existsSync(pkgPath)) {
    watchedFiles.push(pkgPath);
    try {
      const parsedPkg: unknown = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (parsedPkg && typeof parsedPkg === 'object' && !Array.isArray(parsedPkg)) {
        pkg = parsedPkg as Record<string, unknown>;
      }
    } catch {
      warnings.push(`Could not parse ${pkgPath}; skipping package.json metadata fallback.`);
    }
  }

  // version
  if (options.version !== undefined) {
    merged.version = options.version;
  } else if (
    merged.version === undefined &&
    typeof pkg?.version === 'string' &&
    pkg.version.trim()
  ) {
    merged.version = pkg.version.trim();
  }

  // license
  if (merged.license === undefined && typeof pkg?.license === 'string' && pkg.license.trim()) {
    merged.license = pkg.license.trim();
  }

  // author
  if (merged.author === undefined) {
    const pkgAuthor = resolvePackageAuthor(pkg?.author);
    if (pkgAuthor) {
      merged.author = pkgAuthor;
    }
  }

  // description
  if (
    merged.description === undefined &&
    typeof pkg?.description === 'string' &&
    pkg.description.trim()
  ) {
    merged.description = pkg.description.trim();
  }

  // repositoryUrl
  if (merged.repositoryUrl === undefined) {
    const repoUrl = normalizeRepositoryUrl(pkg?.repository);
    if (repoUrl) {
      merged.repositoryUrl = repoUrl;
    }
  }

  // homepageUrl
  if (merged.homepageUrl === undefined) {
    const homepage = normalizeHttpsUrl(pkg?.homepage);
    if (homepage) {
      merged.homepageUrl = homepage;
    }
  }

  // readme: explicit --readme overrides inline; otherwise auto-discover sibling PLUGIN_README.md
  if (options.readmePath !== undefined) {
    const absReadme = path.resolve(resolveBase, options.readmePath);
    if (!fs.existsSync(absReadme)) {
      throw new Error(`README file not found: ${absReadme}`);
    }
    watchedFiles.push(absReadme);
    merged.readme = fs.readFileSync(absReadme, 'utf8').trim();
  } else if (merged.readme === undefined) {
    const defaultReadme = path.join(manifestDir, 'PLUGIN_README.md');
    if (fs.existsSync(defaultReadme)) {
      watchedFiles.push(defaultReadme);
      const text = fs.readFileSync(defaultReadme, 'utf8').trim();
      if (text.length > 0) {
        merged.readme = text;
      }
    }
  }

  // localized readmes: auto-discover sibling PLUGIN_README.<locale>.md files without overriding
  // inline `manifest.locales[lang].readme` entries.
  const localizedReadmeFiles = fs
    .readdirSync(manifestDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
  for (const fileName of localizedReadmeFiles) {
    const match = /^PLUGIN_README\.(.+)\.md$/.exec(fileName);
    if (!match) continue;
    const lang = match[1]!;
    const absLocalizedReadme = path.join(manifestDir, fileName);
    watchedFiles.push(absLocalizedReadme);
    const text = fs.readFileSync(absLocalizedReadme, 'utf8').trim();
    if (text.length === 0) continue;

    if (
      merged.locales !== undefined &&
      (!merged.locales || typeof merged.locales !== 'object' || Array.isArray(merged.locales))
    ) {
      // Leave malformed `locales` untouched so schema validation reports the error.
      continue;
    }

    const existingLocales =
      (merged.locales as Record<string, Record<string, unknown>> | undefined) ?? {};
    const existingEntry = existingLocales[lang];
    if (
      existingEntry !== undefined &&
      (!existingEntry || typeof existingEntry !== 'object' || Array.isArray(existingEntry))
    ) {
      // Leave malformed locale entry untouched for schema validation.
      continue;
    }
    if (existingEntry?.readme !== undefined) {
      // Explicit inline `locales[lang].readme` takes precedence over auto-discovered file.
      continue;
    }
    merged.locales = {
      ...existingLocales,
      [lang]: {
        ...(existingEntry ?? {}),
        readme: text,
      },
    };
  }

  // Warn when a locale is declared in manifest.locales without a localized README while base readme exists
  if (
    typeof merged.readme === 'string' &&
    merged.readme.length > 0 &&
    merged.locales &&
    typeof merged.locales === 'object' &&
    !Array.isArray(merged.locales)
  ) {
    for (const [lang, entry] of Object.entries(
      merged.locales as Record<string, Record<string, unknown>>,
    )) {
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        (typeof entry.readme !== 'string' || !entry.readme.trim())
      ) {
        warnings.push(
          `Locale "${lang}" is declared in manifest.locales but has no localized README (add PLUGIN_README.${lang}.md or locales.${lang}.readme).`,
        );
      }
    }
  }

  // changelog: explicit --changelog overrides inline; otherwise auto-discover sibling CHANGELOG.md
  if (options.changelogPath !== undefined) {
    const absChangelog = path.resolve(resolveBase, options.changelogPath);
    if (!fs.existsSync(absChangelog)) {
      throw new Error(`Changelog file not found: ${absChangelog}`);
    }
    watchedFiles.push(absChangelog);
    const parsed = parseChangelogMarkdown(fs.readFileSync(absChangelog, 'utf8'));
    warnings.push(...parsed.warnings);
    if (parsed.entries.length === 0) {
      throw new Error(
        `No release entries found in changelog file: ${absChangelog} (expected headings like "## [0.1.0] - YYYY-MM-DD" with bullet items).`,
      );
    }
    merged.changelog = parsed.entries;
  } else if (merged.changelog === undefined) {
    const defaultChangelog = path.join(manifestDir, 'CHANGELOG.md');
    if (fs.existsSync(defaultChangelog)) {
      watchedFiles.push(defaultChangelog);
      const parsed = parseChangelogMarkdown(fs.readFileSync(defaultChangelog, 'utf8'));
      warnings.push(...parsed.warnings);
      if (parsed.entries.length > 0) {
        merged.changelog = parsed.entries;
      }
    }
  }

  // releaseDate: explicit --release-date > manifest.releaseDate > matching/newest changelog entry date
  if (options.releaseDate !== undefined) {
    merged.releaseDate = options.releaseDate;
  } else if (merged.releaseDate === undefined && Array.isArray(merged.changelog)) {
    const entries = merged.changelog as PluginChangelogEntry[];
    const matching =
      typeof merged.version === 'string'
        ? entries.find((e) => e.version === merged.version && typeof e.date === 'string')
        : undefined;
    const derivedDate = matching?.date ?? entries[0]?.date;
    if (derivedDate) {
      merged.releaseDate = derivedDate;
    }
  }

  // An emitted manifest has its own base URL. Explicit deployment overrides and
  // hosted URLs are independent of the local output layout.
  const rebase =
    options.manifestOutDir !== undefined &&
    typeof merged.bundleUrl === 'string' &&
    merged.bundleUrl.trim() !== '' &&
    !/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(merged.bundleUrl);
  if (options.bundleUrl !== undefined) {
    merged.bundleUrl = options.bundleUrl;
  } else if ((merged.bundleUrl === undefined || rebase) && options.bundleOutPath !== undefined) {
    const targetDir = path.resolve(options.manifestOutDir ?? manifestDir);
    let rel = path
      .relative(targetDir, path.resolve(options.bundleOutPath))
      .split(path.sep)
      .join('/');
    if (!rel.startsWith('.') && !rel.startsWith('/')) {
      rel = `./${rel}`;
    }
    merged.bundleUrl = rel;
  }

  // sha256: stamp when overrideSha256 is true OR when source manifest omitted sha256
  if (options.sha256 !== undefined) {
    if (options.overrideSha256 || merged.sha256 === undefined) {
      merged.sha256 = options.sha256;
    }
  }

  return {
    manifest: merged,
    rawManifest,
    watchedFiles,
    warnings,
  };
}
