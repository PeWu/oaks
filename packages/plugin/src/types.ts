/**
 * OAKS v1 (Open Ancestry & Kinship Spec) — Normative Protocol & Data Model Types.
 * Zero runtime dependencies.
 */

/** Normative OAKS protocol version string (`"1"`). */
export const OAKS_PROTOCOL_VERSION = '1' as const;
/** Literal type of `OAKS_PROTOCOL_VERSION` (`"1"`). */
export type ProtocolVersion = typeof OAKS_PROTOCOL_VERSION;

// ---------------------------------------------------------------------------
// Formats & Capabilities
// ---------------------------------------------------------------------------

/** Data formats supported by OAKS v1 (`gramps` reserved for post-v1). */
export type DataFormat = 'simple' | 'hub' | 'gedcom' | 'wikitree' | 'gramps';

/** Plugin → shell data query RPC methods a plugin may declare in `manifest.capabilities.queries`. */
export type QueryCapability = 'getPeople' | 'getAncestors' | 'getDescendants' | 'getAll';

/** Output formats supported by the shell → plugin `export` RPC. */
export type ExportFormat = 'svg' | 'png' | 'pdf' | 'print-html';

/** UI color scheme communicated from the host shell to the plugin. */
export type ThemeMode = 'light' | 'dark';

/** Individual sex code following GEDCOM 7.0 (`M` Male, `F` Female, `X` Non-binary/Other, `U` Unknown). */
export type Sex = 'M' | 'F' | 'X' | 'U';

// ---------------------------------------------------------------------------
// Static Manifest (pre-boot catalog, security, compatibility)
// ---------------------------------------------------------------------------

/** Pre-boot query requirements declared in a plugin's static manifest. */
export interface PluginCapabilities {
  queries: QueryCapability[];
  requiresCompleteDataset?: boolean;
}

/** Sample screenshot metadata entry declared in a plugin manifest for catalog/About displays. */
export interface PluginScreenshot {
  /** HTTPS URL, relative path (resolved against manifest URL), or `data:image/...` URI. */
  url: string;
  caption?: string;
}

/** Single release entry in a plugin manifest's optional `changelog`. */
export interface PluginChangelogEntry {
  version: string;
  /** Optional ISO date string (`YYYY-MM-DD`). */
  date?: string;
  changes: string[];
}

/** Optional localized overrides for human-readable catalog metadata, keyed by BCP-47 language tag. */
export interface PluginManifestLocale {
  title?: string;
  description?: string;
  /** Optional localized Markdown README/about text (rendered safely without raw HTML). */
  readme?: string;
}

/** Static `manifest.json` metadata validated by the shell before fetching or running any plugin code. */
export interface PluginManifest {
  id: string;
  title: string;
  description: string;
  author: string;
  version?: string;
  /** Optional ISO release date (`YYYY-MM-DD`). */
  releaseDate?: string;
  license?: string;
  homepageUrl?: string;
  repositoryUrl?: string;
  previewImage?: string;
  /** Optional dark-theme variant of `previewImage` (2:1 card thumbnail). */
  previewImageDark?: string;
  /** Optional square (1:1) detail-crop thumbnail for compact/collapsed rails. */
  previewIcon?: string;
  /** Optional dark-theme variant of `previewIcon`. */
  previewIconDark?: string;
  /** Optional Markdown-formatted README/about text (rendered safely without raw HTML). */
  readme?: string;
  /** Optional localized overrides for `title`, `description`, and `readme`, keyed by BCP-47 language tag (e.g. `"pl"`, `"pt-BR"`). */
  locales?: Record<string, PluginManifestLocale>;
  /** Optional sample screenshots shown in the visualization's About modal. */
  screenshots?: PluginScreenshot[];
  /** Optional release history (newest first). */
  changelog?: PluginChangelogEntry[];
  protocolVersion: ProtocolVersion;
  bundleUrl: string;
  sha256: string;
  /** Strict `https://host[:port]` origin allowlist; empty means offline-enforced. */
  networkAccess: string[];
  /** Ordered preference list of formats the plugin can consume. */
  supportedFormats: DataFormat[];
  capabilities: PluginCapabilities;
}

// ---------------------------------------------------------------------------
// Simple Format (Recommended for new visualizations)
// ---------------------------------------------------------------------------

/** Precision/range qualifier attached to a genealogical `SimpleDate`. */
export type SimpleDateQualifier =
  'exact' | 'about' | 'before' | 'after' | 'between' | 'from_to' | 'calculated' | 'estimated';

/** Calendar components (`year`, 1-based `month`, 1-based `day`) of a genealogical date. */
export interface SimpleDateParts {
  year?: number;
  month?: number;
  day?: number;
}

/** Parsed or raw genealogical date, supporting qualifiers and date ranges. */
export interface SimpleDate extends SimpleDateParts {
  qualifier?: SimpleDateQualifier;
  end?: SimpleDateParts;
  raw?: string;
}

/** Flattened genealogical life or family event used in `SimpleData`. */
export interface SimpleEvent {
  type?: string;
  date?: SimpleDate;
  place?: string;
  description?: string;
}

/** Structured personal name used in `SimpleData`. */
export interface SimpleName {
  given?: string;
  surname?: string;
  prefix?: string;
  suffix?: string;
  full: string;
}

/** External web link associated with a person (verified by the shell on `openPersonLink`). */
export interface ExternalLink {
  label?: string;
  url: string;
}

/** Person record in the flattened `SimpleData` model. */
export interface SimpleIndividual {
  id: string;
  name: SimpleName;
  alternateNames?: SimpleName[];
  sex: Sex;
  birth?: SimpleEvent;
  death?: SimpleEvent;
  otherEvents?: SimpleEvent[];
  /** Parent family IDs. Absent family objects indicate unfetched frontiers. */
  famc: string[];
  /** Spouse family IDs. Absent family objects indicate unfetched frontiers. */
  fams: string[];
  mediaIds: string[];
  primaryMediaId?: string;
  occupations?: string[];
  titles?: string[];
  notes?: string[];
  externalLinks?: ExternalLink[];
}

/** Family unit record linking partners and children in `SimpleData`. */
export interface SimpleFamily {
  id: string;
  husb?: string;
  wife?: string;
  children: string[];
  marriage?: SimpleEvent;
  divorce?: SimpleEvent;
}

/** Flattened genealogy subgraph format recommended for most visualization plugins. */
export interface SimpleData {
  individuals: SimpleIndividual[];
  families: SimpleFamily[];
}

// ---------------------------------------------------------------------------
// Hub Format (Gramps-conceptualized expressive model)
// ---------------------------------------------------------------------------

/** Normalized place record (with optional geographic coordinates) in `HubData`. */
export interface HubPlace {
  id: string;
  name: string;
  title?: string;
  coordinates?: {
    lat: number;
    lng: number;
  };
}

/** Normalized free-text note record in `HubData`. */
export interface HubNote {
  id: string;
  text: string;
  type?: string;
}

/** Normalized bibliographic source record in `HubData`. */
export interface HubSource {
  id: string;
  title: string;
  author?: string;
  publication?: string;
  repository?: string;
  notes?: (string | HubNote)[];
}

/** Source citation referencing a `HubSource` with page, date, and confidence in `HubData`. */
export interface HubCitation {
  id: string;
  sourceId?: string;
  source?: HubSource;
  page?: string;
  date?: SimpleDate;
  confidence?: 0 | 1 | 2 | 3;
  text?: string;
  notes?: (string | HubNote)[];
}

/** Media metadata record (whose bytes are fetched via `getMedia`) in `HubData`. */
export interface HubMedia {
  id: string;
  title?: string;
  mimeType?: string;
  filename?: string;
  description?: string;
}

/** Normalized life or family event (with place, notes, citations, and media) in `HubData`. */
export interface HubEvent {
  id: string;
  type: string;
  label?: string;
  date?: SimpleDate;
  placeId?: string;
  place?: HubPlace;
  description?: string;
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  mediaIds?: string[];
}

/** Typed key-value attribute (e.g. `OCCU`, `TITL`) on a `HubPerson`. */
export interface HubAttribute {
  type: string;
  value: string;
  notes?: (string | HubNote)[];
}

/** Structured personal name (with optional type and nickname) in `HubData`. */
export interface HubName {
  type?: string;
  given?: string;
  surname?: string;
  prefix?: string;
  suffix?: string;
  nickname?: string;
  full: string;
}

/** Normalized person record in `HubData`. */
export interface HubPerson {
  id: string;
  primaryName: HubName;
  alternateNames?: HubName[];
  sex: Sex;
  events: (string | HubEvent)[];
  parentFamilyIds: string[];
  /** Explicit child–family relationships, keyed by parentFamilyIds. Absence means untyped. */
  parentFamilyLinks?: { familyId: string; pedigree: string }[];
  spouseFamilyIds: string[];
  mediaIds: string[];
  primaryMediaId?: string;
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  attributes?: HubAttribute[];
  externalLinks?: ExternalLink[];
}

/** Normalized family unit record in `HubData`. */
export interface HubFamily {
  id: string;
  partner1Id?: string;
  partner2Id?: string;
  childIds: string[];
  events: (string | HubEvent)[];
  notes?: (string | HubNote)[];
  citations?: (string | HubCitation)[];
  mediaIds?: string[];
}

/** Normalized relational genealogy model used as the OAKS Hub-and-Spoke intermediate format. */
export interface HubData {
  people: HubPerson[];
  families: HubFamily[];
  events?: HubEvent[];
  places?: HubPlace[];
  sources?: HubSource[];
  citations?: HubCitation[];
  notes?: HubNote[];
  media?: HubMedia[];
}

// ---------------------------------------------------------------------------
// Direct Passthrough Formats
// ---------------------------------------------------------------------------

/** Lossless parsed GEDCOM record AST node (compatible with `parse-gedcom`). */
export interface GedcomRecord {
  level: number;
  pointer: string;
  tag: string;
  data: string;
  tree: GedcomRecord[];
}

/** Lossless GEDCOM passthrough payload containing parsed records and optional media lookup. */
export interface GedcomData {
  records: GedcomRecord[];
  /** Maps normalized file path / media ID to canonical mediaId for `getMedia`. */
  mediaIndex?: Record<string, string>;
  /**
   * Raw GEDCOM version string from `HEAD -> GEDC -> VERS` (e.g. `'5.5.1'`, `'7.0'`),
   * preserved on partial subgraphs where `HEAD` is omitted.
   */
  gedcomVersion?: string;
}

/** Native WikiTree person profile object (public API fields). */
export interface WikiTreePerson {
  Id: number;
  Name: string;
  FirstName?: string;
  MiddleName?: string;
  LastNameAtBirth?: string;
  LastNameCurrent?: string;
  RealName?: string;
  LongName?: string;
  LongNamePrivate?: string;
  Prefix?: string;
  Suffix?: string;
  Nicknames?: string;
  Gender?: string;
  BirthDate?: string;
  DeathDate?: string;
  BirthLocation?: string;
  DeathLocation?: string;
  Father?: number;
  Mother?: number;
  /** OAKS projection of explicit pedigree evidence for the selected parents. */
  FatherPedigree?: string;
  MotherPedigree?: string;
  Photo?: string;
  PhotoData?: {
    url?: string;
    path?: string;
    type?: string;
    width?: number;
    height?: number;
  };
  IsLiving?: number;
  Privacy?: number;
  Spouses?: Record<string, WikiTreePerson> | WikiTreePerson[];
  Children?: Record<string, WikiTreePerson> | WikiTreePerson[];
  Parents?: Record<string, WikiTreePerson> | WikiTreePerson[];
  Siblings?: Record<string, WikiTreePerson> | WikiTreePerson[];
  [key: string]: unknown;
}

/** Native WikiTree passthrough payload containing profile objects and optional media lookup. */
export interface WikiTreeData {
  people: WikiTreePerson[];
  /** Optional mapping of WikiTree Name (e.g. "Windsor-1") -> canonical mediaId. */
  mediaIndex?: Record<string, string>;
}

/** Reserved for post-v1 Gramps passthrough. */
export interface GrampsData {
  [key: string]: unknown;
}

/** Mapping from each `DataFormat` discriminator to its TypeScript payload type. */
export interface FormatPayloadMap {
  simple: SimpleData;
  hub: HubData;
  gedcom: GedcomData;
  wikitree: WikiTreeData;
  gramps: GrampsData;
}

/** Resolves the payload type corresponding to a `DataFormat` (or union of formats). */
export type FormatPayload<F extends DataFormat = DataFormat> = FormatPayloadMap[F];

// ---------------------------------------------------------------------------
// Query Parameters & Responses
// ---------------------------------------------------------------------------

/** Parameters for the `getPeople` RPC query. */
export interface GetPeopleParams {
  ids: string[];
  /** `0` returns only requested `ids`; each step expands along enabled flags. */
  depth?: number;
  includeParents?: boolean;
  includeSpouses?: boolean;
  includeChildren?: boolean;
  includeSiblings?: boolean;
}

/** Parameters for the `getAncestors` RPC query. */
export interface GetAncestorsParams {
  personId: string;
  /** `0` = root only; `1` = root + parents; `k` = root + up to `k` ancestor generations. */
  generations: number;
}

/** Parameters for the `getDescendants` RPC query. */
export interface GetDescendantsParams {
  personId: string;
  /** `0` = root only; `1` = root + children; `k` = root + up to `k` descendant generations. */
  generations: number;
}

/** Metadata describing the bounds or truncation of a returned subgraph. */
export interface SubgraphScope {
  rootPersonId?: string;
  ancestorGenerations?: number;
  descendantGenerations?: number;
  truncated?: boolean;
  reason?: string;
}

/** Envelope returned by all plugin → shell subgraph query RPCs (`getPeople`, `getAncestors`, `getDescendants`, `getAll`). */
export interface SubgraphResponse<T = FormatPayload> {
  format: DataFormat;
  data: T;
  /** `true` when the returned payload represents the complete dataset (eager `getAll`). */
  complete: boolean;
  scope?: SubgraphScope;
}

// ---------------------------------------------------------------------------
// Media, Links & Export
// ---------------------------------------------------------------------------

/** Parameters for the `getMedia` RPC query. */
export interface GetMediaParams {
  mediaId: string;
  maxWidth?: number;
  maxHeight?: number;
}

/** Binary media payload transferred from the shell to the plugin via `getMedia`. */
export interface MediaResponse {
  mimeType: string;
  data: ArrayBuffer;
}

/** Parameters for the `openPersonLink` shell-mediated link request. */
export interface OpenPersonLinkParams {
  personId: string;
  url: string;
}

/** Outcome returned by the shell for an `openPersonLink` request. */
export interface OpenPersonLinkResult {
  opened: boolean;
  reason?: 'popup_blocked' | 'rejected';
}

/** Optional rendering hints passed from the shell to the plugin's `onExport` handler. */
export interface ExportOptions {
  scale?: number;
  title?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}

/** Export payload returned by a plugin's `onExport` handler (binary `ArrayBuffer` or text string). */
export interface ExportResult {
  mimeType: string;
  data: ArrayBuffer | string;
  filename?: string;
}

// ---------------------------------------------------------------------------
// Declarative Settings Schema
// ---------------------------------------------------------------------------

/** Single selectable choice inside a `'select'` `SettingsField`. */
export interface SettingsOption {
  value: string;
  label: string;
}

/** Discriminated declarative control definition rendered by the host shell's settings panel. */
export type SettingsField =
  | {
      key: string;
      type: 'boolean';
      label: string;
      description?: string;
      default: boolean;
    }
  | {
      key: string;
      type: 'select';
      label: string;
      description?: string;
      options: SettingsOption[];
      default: string;
    }
  | {
      key: string;
      type: 'number';
      label: string;
      description?: string;
      min?: number;
      max?: number;
      step?: number;
      default: number;
    }
  | {
      key: string;
      type: 'string';
      label: string;
      description?: string;
      placeholder?: string;
      default: string;
    }
  | {
      key: string;
      type: 'color';
      label: string;
      description?: string;
      default: string;
    };

/** Logical group of `SettingsField` entries displayed together in the shell settings UI. */
export interface SettingsSection {
  id: string;
  title: string;
  description?: string;
  fields: SettingsField[];
}

/** Declarative settings schema emitted by a plugin in `ReadyPayload` or `setSettingsSchema`. */
export interface SettingsSchema {
  sections: SettingsSection[];
}

/** Current map of setting keys to primitive values persisted by the shell. */
export type SettingsValues = Record<string, boolean | number | string>;
/** Opaque JSON-serializable plugin view state persisted by the shell across sessions/URLs. */
export type PluginState = Record<string, unknown> | null;

// ---------------------------------------------------------------------------
// Source Metadata & Init / Ready Payloads
// ---------------------------------------------------------------------------

/** Read-only summary of the active `DataSource` delivered inside `InitPayload`. */
export interface SourceInfo {
  id: string;
  label: string;
  nativeFormat: DataFormat;
  isEager: boolean;
  personCount?: number;
  usedCorsProxy?: boolean;
  proxyOrigin?: string;
}

/** Optional runtime capabilities advertised by a host shell in `InitPayload`. */
export interface HostCapabilities {
  /** Additional plugin → shell RPC methods supported beyond the v1.0 baseline. */
  rpcs?: string[];
  /** Additional plugin → shell notification methods supported beyond the v1.0 baseline. */
  notifications?: string[];
  /** Supported `SettingsField` types beyond the v1.0 baseline. */
  settingsFieldTypes?: string[];
  /** Supported `ExportFormat` values beyond the v1.0 baseline. */
  exportFormats?: string[];
  /** Named feature flags supported by the host shell. */
  features?: string[];
}

/** Optional runtime capabilities advertised by a plugin in `booted` or `ReadyPayload`. */
export interface PluginRuntimeCapabilities {
  /** Additional shell → plugin RPC methods implemented beyond `export`. */
  rpcs?: string[];
  /** Named feature flags implemented by the plugin. */
  features?: string[];
}

/** Initial session configuration pushed once per boot from shell → plugin after `booted`. */
export interface InitPayload {
  protocolVersion: ProtocolVersion;
  paneId: string;
  activeFormat: DataFormat;
  locale: string;
  theme: ThemeMode;
  rootPersonId: string | null;
  selectedPersonId: string | null;
  settings: SettingsValues;
  pluginState: PluginState;
  sourceInfo: SourceInfo;
  /** Optional host capability advertisement for runtime forward/backward compatibility. */
  hostCapabilities?: HostCapabilities;
}

/** Capabilities returned by a plugin's `onInit` callback to signal readiness to the shell. */
export interface ReadyPayload {
  settingsSchema: SettingsSchema;
  supportedExports: ExportFormat[];
  /** Optional plugin capability advertisement for runtime forward/backward compatibility. */
  pluginCapabilities?: PluginRuntimeCapabilities;
}

// ---------------------------------------------------------------------------
// Wire Protocol Envelopes & Error Codes
// ---------------------------------------------------------------------------

/** Standardized machine-readable RPC error codes defined by OAKS v1. */
export type ErrorCode =
  | 'CANCELLED'
  | 'NOT_FOUND'
  | 'PRIVATE_PROFILE'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'INVALID_PARAMS'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_METHOD'
  | 'NETWORK_ERROR'
  | 'FORBIDDEN'
  | 'INTERNAL_ERROR';

/** Host-level keyboard shortcut forwarded from a sandboxed plugin iframe to the shell. */
export interface HostShortcutEvent {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/** Structured error payload carried inside failed `RpcResult` envelopes. */
export interface ProtocolError {
  code: ErrorCode;
  message: string;
  retryable?: boolean;
}

/** Discriminated RPC result envelope (`ok: true` with `result`, or `ok: false` with `error`). */
export type RpcResult<T> = { ok: true; result: T } | { ok: false; error: ProtocolError };

/** Union of all RPC request envelopes sent from plugin → shell. */
export type PluginToShellRequest =
  | { kind: 'request'; requestId: string; method: 'getPeople'; params: GetPeopleParams }
  | { kind: 'request'; requestId: string; method: 'getAncestors'; params: GetAncestorsParams }
  | { kind: 'request'; requestId: string; method: 'getDescendants'; params: GetDescendantsParams }
  | { kind: 'request'; requestId: string; method: 'getAll'; params?: Record<string, never> }
  | { kind: 'request'; requestId: string; method: 'getMedia'; params: GetMediaParams }
  | { kind: 'request'; requestId: string; method: 'openPersonLink'; params: OpenPersonLinkParams };

/** RPC request envelope sent from shell → plugin (`export`). */
export type ShellToPluginRequest = {
  kind: 'request';
  requestId: string;
  method: 'export';
  params: { format: ExportFormat; options?: ExportOptions };
};

/** Bidirectional RPC response envelope matched to a prior request by `requestId`. */
export interface RpcResponseMessage<T = unknown> {
  kind: 'response';
  requestId: string;
  payload: RpcResult<T>;
}

/** Union of all one-way notification envelopes sent from shell → plugin. */
export type ShellToPluginNotification =
  | { kind: 'notification'; method: 'init'; params: InitPayload }
  | { kind: 'notification'; method: 'setRootPerson'; params: { personId: string | null } }
  | { kind: 'notification'; method: 'setSelectedPerson'; params: { personId: string | null } }
  | { kind: 'notification'; method: 'setSettings'; params: { settings: SettingsValues } }
  | { kind: 'notification'; method: 'setLocale'; params: { locale: string } }
  | { kind: 'notification'; method: 'setTheme'; params: { theme: ThemeMode } }
  | { kind: 'notification'; method: 'cancelRequest'; params: { requestId: string } };

/** Union of all one-way notification envelopes sent from plugin → shell. */
export type PluginToShellNotification =
  | {
      kind: 'notification';
      method: 'booted';
      params?: { pluginCapabilities?: PluginRuntimeCapabilities } | Record<string, never>;
    }
  | { kind: 'notification'; method: 'ready'; params: ReadyPayload }
  | { kind: 'notification'; method: 'selectPerson'; params: { personId: string | null } }
  | { kind: 'notification'; method: 'requestRootPerson'; params: { personId: string } }
  | { kind: 'notification'; method: 'updatePluginState'; params: { pluginState: PluginState } }
  | {
      kind: 'notification';
      method: 'updateSettingsSchema';
      params: { settingsSchema: SettingsSchema };
    }
  | { kind: 'notification'; method: 'cancelRequest'; params: { requestId: string } }
  | {
      kind: 'notification';
      method: 'fatalError';
      params: { message: string; stack?: string; source?: string };
    }
  | {
      kind: 'notification';
      method: 'hostShortcut';
      params: HostShortcutEvent;
    };

/** Any `MessagePort` wire message sent from shell → plugin. */
export type ShellToPluginMessage =
  ShellToPluginRequest | ShellToPluginNotification | RpcResponseMessage;

/** Any `MessagePort` wire message sent from plugin → shell. */
export type PluginToShellMessage =
  PluginToShellRequest | PluginToShellNotification | RpcResponseMessage;

/** Bootstrap handshake message transferred over `window.postMessage` before switching to `MessagePort`. */
export interface OaksBootstrapMessage {
  type: 'oaks:bootstrap';
  protocolVersion: ProtocolVersion;
  bootstrapToken: string;
  /** Provided in `srcdoc` mode; omitted in Developer Mode (`http://localhost`). */
  bundleText?: string;
}
