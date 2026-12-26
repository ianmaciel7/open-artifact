/**
 * A Design System artifact kept in files: the index
 * (`project/design-system.json`), what each file under `project/` is, the
 * component catalogue, the brand-book sections and the generated
 * `manifest.json`. Paths here are relative to `project/`.
 */

/* -------------------------------------------------------------------------- */
/* The index                                                                   */
/* -------------------------------------------------------------------------- */

/** Current index version. */
export const SYSTEM_VERSION = 3;

/** A script library previews load before the bundle. */
export interface Library {
  name: string;
  version: string;
  /** Global the script defines (`React`). */
  global?: string;
  /** File under `project/` (`components/lib/react.js`); absent = loaded from a pinned CDN. */
  file?: string;
}

/** An exact package version (`18.3.1`, `18.3.0-canary.1`): no range, tag or path. */
export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

/** The libraries the page can load from a CDN when a system carries no file for them. */
const CDN_LIBRARIES: Record<string, string> = { react: 'react.production.min.js', 'react-dom': 'react-dom.production.min.js' };

/**
 * The pinned CDN build (jsDelivr) of a library listed with no `file`:
 * `react` or `react-dom` 16–18 (UMD builds stop at 18) at an exact version.
 * Anything else, a range or a tag included, loads nothing.
 */
export function cdnLibraryUrl(library: Pick<Library, 'name' | 'version'>): string | null {
  const file = Object.hasOwn(CDN_LIBRARIES, library.name) ? CDN_LIBRARIES[library.name] : undefined;
  if (!file || typeof library.version !== 'string' || !EXACT_VERSION.test(library.version)) return null;
  const major = Number(library.version.split('.')[0]);
  if (major < 16 || major > 18) return null;
  return `https://cdn.jsdelivr.net/npm/${library.name}@${library.version}/umd/${file}`;
}

/** Tile sizes of an asset group. */
export type TileSize = 'xl' | 'l' | 'm' | 's' | 'xs';

/** A tile size the editor and exported manifest can represent. */
export function isAssetTileSize(value: unknown): value is TileSize {
  return value === 'xs' || value === 's' || value === 'm' || value === 'l' || value === 'xl';
}

/** An uploaded asset named by the index. */
export interface AssetRecord {
  /** Path below the group folder. */
  name: string;
  /** Blob id (served at `/_blob/<id>`). */
  blob: string;
  size: number;
  type: string;
}

/** An asset group (`assets/<Group>/`). */
export interface AssetGroup {
  name: string;
  tile?: TileSize;
  /** File names in tile order. */
  order: string[];
  /** Uploads by key (the name with unsafe bytes written `~xx`). */
  files: Record<string, AssetRecord>;
  [key: string]: unknown;
}

/** The last change, shown on the page. */
export interface LastChange {
  by: string;
  at: string;
  via?: string;
  note?: string;
  [key: string]: unknown;
}

/** `project/design-system.json`. */
export interface SystemIndex {
  v: number;
  layout: 'files';
  createdOnFiles?: { v: number; at: string };
  convertedFrom?: Record<string, unknown>;
  title: string;
  /** The bundle's global (`window.<namespace>`). */
  namespace: string;
  libraries: Library[];
  /** Card titles a reader set. */
  sections: Record<string, string>;
  /** Asset group order. */
  groups: string[];
  assetGroups: Record<string, AssetGroup>;
  blobs: Record<string, unknown>;
  docs: { readme?: string; sections: unknown[] };
  lastChange?: LastChange;
  /** `"off"`: read-only page offering a clean-up; `"code"`: synced from code. */
  editing?: 'off' | 'code';
  [key: string]: unknown;
}

/** A new, empty index. */
export function emptySystemIndex(title: string, now = new Date()): SystemIndex {
  return {
    v: SYSTEM_VERSION,
    layout: 'files',
    createdOnFiles: { v: 1, at: now.toISOString().replace(/\.\d{3}Z$/, 'Z') },
    title,
    namespace: toNamespace(title),
    libraries: [],
    sections: {},
    groups: [],
    assetGroups: {},
    blobs: {},
    docs: { readme: 'project/README.md', sections: [] },
  };
}

/** A JS identifier from a title (`"Acme UI"` → `AcmeUI`). */
export function toNamespace(title: string): string {
  const id = title.replace(/[^A-Za-z0-9_$]+/g, '').slice(0, 64);
  return COMPONENT_NAME.test(id) ? id : `DS${id}`.slice(0, 64);
}

/** True when the parsed index carries the marker (`createdOnFiles` or `convertedFrom`). */
export function hasMarker(index: unknown): boolean {
  const raw = index as Record<string, unknown> | null;
  return !!raw && [raw.createdOnFiles, raw.convertedFrom].some((marker) => marker !== null && typeof marker === 'object' && !Array.isArray(marker));
}

/**
 * Why a parsed index is not one this version reads and writes, or `null`: `'format'` for an older version, a `v`
 * that is not a number or a layout other than `"files"`; `'newer'` for a later version than {@link SYSTEM_VERSION},
 * written by a newer Open Artifacts, which this one leaves as it is.
 */
export function indexVersionProblem(index: unknown): 'format' | 'newer' | null {
  const raw = (index && typeof index === 'object' && !Array.isArray(index) ? index : {}) as Record<string, unknown>;
  if (typeof raw.v !== 'number' || !Number.isFinite(raw.v) || raw.v < SYSTEM_VERSION || raw.layout !== 'files') return 'format';
  return raw.v > SYSTEM_VERSION ? 'newer' : null;
}

/**
 * Why the page may not edit a system, from its index text, or `null` when it may: `'index'` (no readable files index
 * of this version, or no marker), `'newer'` (a later version: {@link indexVersionProblem}), `'off'` and `'code'` (its
 * `editing`).
 */
export function editingModeOf(indexText: string | undefined): 'index' | 'newer' | 'off' | 'code' | null {
  let index: unknown;
  try {
    index = JSON.parse(indexText ?? '{}');
  } catch {
    return 'index';
  }
  const problem = indexVersionProblem(index);
  if (problem === 'newer') return 'newer';
  if (problem || !hasMarker(index)) return 'index';
  const editing = (index as Record<string, unknown>).editing;
  return editing === 'off' || editing === 'code' ? editing : null;
}

/** Normalizes a parsed index, keeping unknown keys. */
export function normalizeSystemIndex(input: unknown): SystemIndex {
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const assetGroups: Record<string, AssetGroup> = Object.create(null);
  if (raw.assetGroups && typeof raw.assetGroups === 'object') {
    for (const [key, group] of Object.entries(raw.assetGroups as Record<string, Partial<AssetGroup>>)) {
      if (!group || typeof group !== 'object') continue;
      assetGroups[key] = {
        ...group,
        name: typeof group.name === 'string' ? group.name : decodeAssetKey(key),
        order: Array.isArray(group.order) ? group.order.filter((name): name is string => typeof name === 'string') : [],
        files: group.files && typeof group.files === 'object' ? group.files : {},
      };
    }
  }
  const title = typeof raw.title === 'string' ? raw.title : 'Design system';
  return {
    ...raw,
    v: typeof raw.v === 'number' ? raw.v : SYSTEM_VERSION,
    layout: 'files',
    title,
    namespace: typeof raw.namespace === 'string' && raw.namespace ? raw.namespace : toNamespace(title),
    libraries: Array.isArray(raw.libraries) ? (raw.libraries as Library[]).filter((lib) => lib && typeof lib.name === 'string') : [],
    sections: raw.sections && typeof raw.sections === 'object' ? (raw.sections as Record<string, string>) : {},
    groups: Array.isArray(raw.groups) ? raw.groups.filter((g): g is string => typeof g === 'string') : [],
    assetGroups,
    blobs: raw.blobs && typeof raw.blobs === 'object' ? (raw.blobs as Record<string, unknown>) : {},
    docs: raw.docs && typeof raw.docs === 'object' ? (raw.docs as SystemIndex['docs']) : { sections: [] },
  };
}

/** Display names that can form one asset folder and one index entry. */
export function isAssetGroupName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 80 && name.trim() === name &&
    !/[/\\\u0000-\u001f\u007f]/.test(name) && !name.startsWith('.') && !Object.hasOwn(Object.prototype, name) && name !== 'prototype';
}

/** The record key of an asset name: bytes outside `[A-Za-z0-9_./-]` written `~` + two hex digits. */
export function assetKey(name: string): string {
  let out = '';
  for (const byte of new TextEncoder().encode(name)) {
    const ch = String.fromCharCode(byte);
    out += /[A-Za-z0-9_./-]/.test(ch) ? ch : `~${byte.toString(16).padStart(2, '0')}`;
  }
  return out;
}

/** Display name for an encoded index key in a system without an explicit name. */
export function decodeAssetKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/%/g, '%25').replace(/~([0-9a-f]{2})/gi, '%$1'));
  } catch {
    return key;
  }
}

/** Also recognizes older Open Artifacts indexes that used literal group keys. */
export function assetGroupKey(groups: Record<string, AssetGroup>, name: string): string {
  return Object.keys(groups).find((key) => (groups[key]?.name ?? decodeAssetKey(key)) === name) ?? assetKey(name);
}

/** Why an asset record edit was refused (the index is left as it was). */
export class AssetIndexError extends Error {
  readonly code: 'AMBIGUOUS' | 'TAKEN';
  constructor(code: 'AMBIGUOUS' | 'TAKEN', message: string) {
    super(message);
    this.name = 'AssetIndexError';
    this.code = code;
  }
}

/** Compares asset names the way people read them (`Café` typed or decomposed is one name). */
export function sameAssetName(a: string, b: string): boolean {
  return a === b || a.normalize('NFC') === b.normalize('NFC');
}

function recordName(files: Record<string, unknown>, key: string): string {
  const record = files[key] as { name?: unknown } | null | undefined;
  return record && typeof record.name === 'string' ? record.name : decodeAssetKey(key);
}

/**
 * The key of the upload record named `name` in a group's `files`. Older
 * indexes keep records under literal (`Café.svg`) or differently normalized
 * keys, so the record is found by its name, not by {@link assetKey} alone.
 * Returns `undefined` when no record has that name and throws
 * {@link AssetIndexError} `AMBIGUOUS` when several do.
 */
export function findAssetRecordKey(files: Record<string, unknown>, name: string): string | undefined {
  const keys = Object.keys(files);
  const exact = keys.filter((key) => recordName(files, key) === name);
  const found = exact.length ? exact : keys.filter((key) => sameAssetName(recordName(files, key), name));
  if (found.length > 1) throw new AssetIndexError('AMBIGUOUS', `More than one upload in the index is named ${name}; fix design-system.json first.`);
  return found[0];
}

function withoutName(order: readonly string[], name: string, exact: string): string[] {
  return order.filter((entry) => entry !== name && entry !== exact);
}

/**
 * Renames the upload `from` to `to` in a group, re-keying its record under
 * the canonical {@link assetKey} and keeping its blob, size, type and any
 * other fields. Never overwrites another record: a name or key already taken
 * throws `TAKEN`, several records named `from` throw `AMBIGUOUS`. A group
 * without such a record only has its order updated (a file-backed tile).
 */
export function renameAssetRecord(group: AssetGroup, from: string, to: string): AssetGroup {
  const files = { ...group.files };
  const key = findAssetRecordKey(files, from);
  const oldName = key === undefined ? from : recordName(files, key);
  for (const other of Object.keys(files)) {
    if (other !== key && sameAssetName(recordName(files, other), to)) throw new AssetIndexError('TAKEN', `${to} already exists in ${group.name}.`);
  }
  const target = assetKey(to);
  if (target !== key && Object.hasOwn(files, target)) throw new AssetIndexError('TAKEN', `The index already has a record at ${target}.`);
  if (key !== undefined) {
    const record = files[key]!;
    delete files[key];
    files[target] = { ...record, name: to };
  }
  const order: string[] = [];
  for (const entry of group.order ?? []) {
    const next = entry === from || entry === oldName ? to : entry;
    if (!order.includes(next)) order.push(next);
  }
  return { ...group, files, order };
}

/** Removes the upload `name` (under whatever key it is stored) and its place in the order. */
export function removeAssetRecord(group: AssetGroup, name: string): AssetGroup {
  const files = { ...group.files };
  const key = findAssetRecordKey(files, name);
  const exact = key === undefined ? name : recordName(files, key);
  if (key !== undefined) delete files[key];
  return { ...group, files, order: withoutName(group.order ?? [], name, exact) };
}

/** Adds a new upload record under its canonical key, never replacing another record. */
export function addAssetRecord(group: AssetGroup, record: AssetRecord): AssetGroup {
  const files = { ...group.files };
  const key = assetKey(record.name);
  if (findAssetRecordKey(files, record.name) !== undefined || Object.hasOwn(files, key)) {
    throw new AssetIndexError('TAKEN', `${record.name} already exists in ${group.name}.`);
  }
  files[key] = record;
  return { ...group, files };
}

/* -------------------------------------------------------------------------- */
/* Files                                                                       */
/* -------------------------------------------------------------------------- */

/** What a project file is. */
export type FileRole =
  | 'index'
  | 'tokens'
  | 'tokens-css'
  | 'manifest'
  | 'readme'
  | 'section'
  | 'bundle'
  | 'bundle-css'
  | 'types'
  | 'library'
  | 'component-preview'
  | 'component-readme'
  | 'component-types'
  | 'component-source'
  | 'font'
  | 'asset'
  | 'archived'
  | 'api-card'
  | 'other';

/** Component folder names must be ASCII JS identifiers. */
export const COMPONENT_NAME = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
/** Most brand-book sections besides the README. */
export const MAX_SECTIONS = 24;

/** Path rules: relative, `/`-separated, no `..`, no dot-files, no toolchain manifests. */
export function pathProblem(path: string): string | null {
  if (!path || path.startsWith('/') || path.includes('\\')) return 'must be a relative path with / separators';
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'has an empty, . or .. segment';
  if (parts.some((part) => part.startsWith('.') && part !== '.image-slots.state.json')) return 'has a dot-prefixed segment';
  if (parts.includes('node_modules')) return 'is inside node_modules';
  const base = parts[parts.length - 1]!.toLowerCase();
  if (['package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bunfig.toml', 'tsconfig.json', 'deno.json', 'agents.md'].includes(base)) {
    return 'is a toolchain or agent manifest';
  }
  if (/~\d/.test(parts[parts.length - 1]!)) return 'looks like an 8.3 short name';
  if (['index.html', 'skill.md'].includes(path.toLowerCase()) || path.startsWith('artifact-type/')) return 'is reserved by the type';
  return null;
}

/** Classifies a project file. */
export function fileRole(path: string): FileRole {
  if (path === 'design-system.json') return 'index';
  if (path === 'tokens.json') return 'tokens';
  if (path === 'tokens.css') return 'tokens-css';
  if (path === 'manifest.json') return 'manifest';
  if (path.toLowerCase() === 'readme.md') return 'readme';
  if (path.startsWith('archived/')) return 'archived';
  if (path.startsWith('api/')) return 'api-card';
  if (path.startsWith('fonts/')) return 'font';
  if (path.startsWith('assets/')) return 'asset';
  if (path === 'components/bundle.js') return 'bundle';
  if (path === 'components/bundle.css') return 'bundle-css';
  if (path === 'components/index.d.ts') return 'types';
  if (path.startsWith('components/lib/') && path.endsWith('.js')) return 'library';
  if (path.startsWith('components/src/')) return 'component-source';
  const component = /^components\/([^/]+)\/(preview\.html|README\.md|[^/]+\.d\.ts)$/.exec(path);
  if (component && COMPONENT_NAME.test(component[1]!)) {
    if (component[2] === 'preview.html') return 'component-preview';
    if (component[2] === 'README.md') return 'component-readme';
    return 'component-types';
  }
  if (/\.mdx?$/i.test(path) && !path.startsWith('components/')) return 'section';
  return 'other';
}

/* -------------------------------------------------------------------------- */
/* Components                                                                  */
/* -------------------------------------------------------------------------- */

/** The `<!-- @dsCard … -->` marker on line 1 of a preview. */
export interface CardMarker {
  group?: string;
  /** Row height, 40–4000 (else 120). */
  height: number;
  /** Layout width; the preview is scaled down to fit. */
  width?: number;
  subtitle?: string;
  /** Generated no-example card: static, no mount. */
  floor?: boolean;
  /** A showcase page, not a bundle export. */
  page?: boolean;
}

/** Parses line 1 of a preview. Returns `null` when there is no marker. */
export function parseCardMarker(html: string): CardMarker | null {
  const line = html.split('\n', 1)[0] ?? '';
  const match = /^\s*<!--\s*@dsCard\b([\s\S]*?)-->/.exec(line);
  if (!match) return null;
  const attrs: Record<string, string | true> = {};
  for (const attr of match[1]!.matchAll(/([A-Za-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) {
    attrs[attr[1]!] = attr[2] ?? attr[3] ?? attr[4] ?? true;
  }
  const height = Number(attrs.height);
  const width = Number(attrs.width);
  const marker: CardMarker = { height: Number.isFinite(height) && height >= 40 && height <= 4000 ? height : 120 };
  if (typeof attrs.group === 'string') marker.group = attrs.group;
  if (typeof attrs.subtitle === 'string') marker.subtitle = attrs.subtitle;
  if (Number.isFinite(width) && width > 0) marker.width = width;
  if (attrs.floor) marker.floor = true;
  if (attrs.page) marker.page = true;
  return marker;
}

/** Writes a marker line. */
export function formatCardMarker(marker: CardMarker): string {
  const parts = ['<!-- @dsCard'];
  if (marker.group) parts.push(`group="${marker.group.replace(/"/g, '')}"`);
  parts.push(`height=${marker.height}`);
  if (marker.width) parts.push(`width=${marker.width}`);
  if (marker.subtitle) parts.push(`subtitle="${marker.subtitle.replace(/"/g, '')}"`);
  if (marker.floor) parts.push('floor');
  if (marker.page) parts.push('page');
  parts.push('-->');
  return parts.join(' ');
}

/** The `/* @ds-bundle: {…} *\/` header on line 1 of bundle.js. */
export interface BundleHeader {
  format?: number;
  namespace?: string;
  components: { name: string }[];
}

/** Parses the bundle header; `null` when absent or malformed. */
export function parseBundleHeader(bundle: string): BundleHeader | null {
  const match = /^\s*\/\*\s*@ds-bundle:\s*(\{[\s\S]*?\})\s*\*\//.exec(bundle.split('\n', 1)[0] ?? '');
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]!) as Partial<BundleHeader>;
    return {
      format: value.format,
      namespace: value.namespace,
      components: Array.isArray(value.components) ? value.components.filter((c) => c && typeof c.name === 'string') : [],
    };
  } catch {
    return null;
  }
}

/** One component in the catalogue. */
export interface ComponentInfo {
  name: string;
  group?: string;
  /** First sentence of its README's prose ({@link firstSentence}). */
  summary?: string;
  page?: boolean;
  hasPreview: boolean;
  hasReadme: boolean;
  marker: CardMarker | null;
}

/**
 * True when the lines between a note's opening and closing `---` are front matter as the type reads it elsewhere:
 * `key: value` lines (at least one), with indented continuations, `- ` list items, `#` comments and blank lines.
 * Anything else (a sentence) means the two `---` lines are rules around prose.
 */
function isFrontMatter(lines: readonly string[]): boolean {
  let keys = 0;
  for (const line of lines) {
    if (/^[A-Za-z0-9_-]+:(?:[ \t]|$)/.test(line)) keys++;
    else if (line.trim() && !/^[ \t]+\S/.test(line) && !/^-[ \t]/.test(line) && !/^#/.test(line)) return false;
  }
  return keys > 0;
}

// A code span's text is set aside as one private-use character while the line is read as markdown, and put back once
// the sentence is found, so nothing in it is taken for markup, a comment, a tag or the end of a sentence.
const CODE_BASE = 0xe000;
const CODE_LIMIT = 0xf8ff - CODE_BASE;
const CODE_MARK = /[\ue000-\uf8ff]/g;

/**
 * One line of prose with its code spans set aside (into `code`) and HTML comments taken out; `state.comment` carries a
 * comment that is still open into the next line. Linear: each backtick run's closing run is looked up, not searched.
 */
function scanLine(line: string, state: { comment: boolean }, code: string[]): string {
  const runs: Array<{ at: number; len: number }> = [];
  for (const m of line.matchAll(/`+/g)) runs.push({ at: m.index, len: m[0].length });
  const runAt = new Map<number, number>();
  const closer: number[] = new Array(runs.length).fill(-1);
  const lastOfLen = new Map<number, number>();
  for (let k = runs.length - 1; k >= 0; k--) {
    runAt.set(runs[k]!.at, k);
    closer[k] = lastOfLen.get(runs[k]!.len) ?? -1;
    lastOfLen.set(runs[k]!.len, k);
  }
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (state.comment) {
      const end = line.indexOf('-->', i);
      if (end < 0) return out;
      state.comment = false;
      i = end + 3;
      continue;
    }
    const k = runAt.get(i);
    if (k !== undefined) {
      const { len } = runs[k]!;
      const c = closer[k]!;
      if (c < 0) {
        out += line.slice(i, i + len);
        i += len;
        continue;
      }
      let text = line.slice(i + len, runs[c]!.at);
      if (/^ [\s\S]*[^ ][\s\S]* $/.test(text)) text = text.slice(1, -1);
      if (code.length <= CODE_LIMIT) {
        out += String.fromCharCode(CODE_BASE + code.length);
        code.push(text);
      } else {
        out += text;
      }
      i = runs[c]!.at + len;
      continue;
    }
    if (line.startsWith('<!--', i)) {
      state.comment = true;
      i += 4;
      continue;
    }
    out += line[i];
    i++;
  }
  return out;
}

/** A GFM table's delimiter row (`--- | :-:`, with or without outer pipes), checked without a regex over the line. */
function delimiterCells(line: string): number {
  if (!line.includes('|')) return 0;
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  const cells = row.split('|');
  return cells.every((cell) => /^:?-+:?$/.test(cell.trim())) ? cells.length : 0;
}

/** The number of cells in a table row (outer pipes optional). */
function rowCells(line: string): number {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').length;
}

/**
 * The first paragraph of prose of a markdown text: no headings, front matter, comments, code, tables, rules, image-only
 * lines or link reference definitions. Its code spans are set aside into `code` (see {@link scanLine}).
 *
 * This is not a full CommonMark/GFM parser (the package has no markdown dependency, and a summary needs only the first
 * paragraph). It reads this limited grammar, one line at a time and in linear time:
 * - front matter: `---` on the first line, `key: value` lines, then `---`;
 * - blocks that are not prose: ATX (`#`) and setext (`===`/`---` under a line) headings, fenced code (``` or ~~~),
 *   indented code (4 spaces or a tab, where it can start a block: not inside a paragraph), HTML comments, thematic
 *   breaks, tables (a row with `|` above a delimiter row such as `--- | ---`, outer pipes optional, and the rows after
 *   it up to a blank line; a line that starts with `|`), lines with only images or a tag, and link reference
 *   definitions (`[label]: destination`, before any prose);
 * - prose lines lose quote markers (`>`) and one list marker (`-`, `*`, `+`, `1.`, `1)`).
 * Containers are not nested beyond that: a list item's own blocks, lazy quote continuations and HTML blocks other than
 * a single-tag line are read as prose lines.
 */
function firstParagraph(markdown: string, code: string[]): string[] {
  const text = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(CODE_MARK, '');
  let lines = text.split('\n');
  if (lines[0] === '---' || /^---[ \t]+$/.test(lines[0]!)) {
    const close = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line));
    if (close > 0 && isFrontMatter(lines.slice(1, close))) lines = lines.slice(close + 1);
  }
  const out: string[] = [];
  const state = { comment: false };
  let fence: string | null = null;
  let table = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (table) {
      if (raw.trim()) continue;
      table = false;
    }
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence !== null) {
      if (opener && opener[1]![0] === fence[0] && opener[1]!.length >= fence.length && !raw.slice(opener[0].length).trim()) fence = null;
      continue;
    }
    if (opener && !state.comment) {
      if (out.length) break;
      fence = opener[1]!;
      continue;
    }
    // Indented code: 4 spaces or a tab, where a block can start (it cannot interrupt a paragraph).
    if (out.length === 0 && !state.comment && /^(?: {4}| {0,3}\t)/.test(raw) && raw.trim()) continue;
    const line = scanLine(raw, state, code);
    const next = lines[i + 1] ?? '';
    // A table: a row with a pipe over a delimiter row with as many cells.
    if (line.includes('|') && delimiterCells(next) > 0 && delimiterCells(next) === rowCells(line)) {
      if (out.length) break;
      table = true;
      i++;
      continue;
    }
    // A link reference definition: `[label]: destination`, which cannot interrupt a paragraph either.
    if (out.length === 0 && /^ {0,3}\[[^\][]+\]:/.test(line)) continue;
    // A setext heading: its text, then a line of = or -.
    const setext = out.length === 0 && line.trim() !== '' && /^ {0,3}(=+|-+)[ \t]*$/.test(next);
    const skipped =
      setext ||
      /^ {0,3}#{1,6}(\s|$)/.test(line) ||
      /^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line) ||
      /^ {0,3}(=+|-+)[ \t]*$/.test(line) ||
      /^ {0,3}\|/.test(line) ||
      (/^ {0,3}!\[/.test(line) && !plainText(line).trim()) ||
      /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>\s*$/.test(line);
    if (setext) i++;
    if (skipped || !line.trim()) {
      if (out.length) break;
      continue;
    }
    out.push(line.replace(/^ {0,3}(?:>[ \t]?)+/, '').replace(/^\s*(?:[-*+]|\d{1,9}[.)])[ \t]+/, ''));
  }
  return out;
}

/** Paren nesting allowed in a link destination, as in cmark; it also keeps a failed destination scan short. */
const MAX_LINK_PARENS = 32;

/**
 * Where an inline link's `(destination "title")` that opens at `open` ends (the index after its `)`), or -1. The
 * destination is `<…>` or has no spaces and balanced parentheses (at most {@link MAX_LINK_PARENS} deep); the title is
 * quoted with `"` or `'`.
 */
function inlineLinkEnd(line: string, open: number): number {
  let i = open + 1;
  while (line[i] === ' ' || line[i] === '\t') i++;
  if (line[i] === '<') {
    // Up to the `>`, stopping at the next `<` (a destination cannot hold one), so a missing `>` costs one scan.
    let close = i + 1;
    while (close < line.length && line[close] !== '>' && line[close] !== '<') close++;
    if (line[close] !== '>') return -1;
    i = close + 1;
  } else {
    let depth = 0;
    for (; i < line.length; i++) {
      const ch = line[i]!;
      if (ch === '\\' && i + 1 < line.length) i++;
      else if (ch === '(') {
        if (++depth > MAX_LINK_PARENS) return -1;
      } else if (ch === ')') {
        if (depth === 0) break;
        depth--;
      } else if (ch === ' ' || ch === '\t') break;
    }
    if (depth !== 0) return -1;
  }
  const spaced = line[i] === ' ' || line[i] === '\t';
  while (line[i] === ' ' || line[i] === '\t') i++;
  const quote = line[i];
  if (spaced && (quote === '"' || quote === "'")) {
    const close = line.indexOf(quote, i + 1);
    if (close < 0) return -1;
    i = close + 1;
    while (line[i] === ' ' || line[i] === '\t') i++;
  }
  return line[i] === ')' ? i + 1 : -1;
}

/**
 * A line with its links read in one pass: an inline (`[text](…)`) or full/collapsed reference (`[text][ref]`) link
 * keeps its text, an image of either kind goes. Link text has no brackets of its own. Each `[` looks ahead only to
 * the next bracket, and a destination stops at a space or {@link MAX_LINK_PARENS} open parentheses, so the pass is
 * linear.
 */
function readLinks(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const image = line[i] === '!' && line[i + 1] === '[';
    const at = image ? i + 1 : i;
    if (line[at] !== '[') {
      out += line[i];
      i++;
      continue;
    }
    const label = /[^\][]*\]/y;
    label.lastIndex = at + 1;
    const end = label.exec(line) ? label.lastIndex : -1;
    let after = -1;
    if (end > 0 && line[end] === '(') after = inlineLinkEnd(line, end);
    else if (end > 0 && line[end] === '[') {
      const ref = /[^\][]*\]/y;
      ref.lastIndex = end + 1;
      if (ref.exec(line)) after = ref.lastIndex;
    }
    if (after < 0) {
      out += line.slice(i, at + 1);
      i = at + 1;
      continue;
    }
    if (!image) out += line.slice(at + 1, end - 1);
    i = after;
  }
  return out;
}

/**
 * A markdown line (its code spans set aside) as plain text: links keep their text, images, markup characters and
 * tags go. Each pattern stops at the next delimiter of its kind, so unclosed markup costs linear time.
 */
function plainText(line: string): string {
  return readLinks(line)
    .replace(/<((?:https?|mailto):[^\s<>]*)>/g, '$1')
    .replace(/(\*\*|__)(?=\S)((?:(?!\1)[^\n])*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2')
    .replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/g, '');
}

/**
 * The first sentence of a markdown text's prose: the usage note's summary. The first paragraph of prose is read as
 * plain text (headings, front matter, comments, code blocks, tables and rules are not prose; a link keeps its text; a
 * code span keeps its text as written); it ends at the first `.`, `!` or `?` followed by a space (not the one of
 * `e.g.` or `i.e.`, nor one inside a code span), or with the paragraph. At most 280 characters; undefined when there
 * is no prose.
 */
export function firstSentence(markdown: string): string | undefined {
  const code: string[] = [];
  const body = firstParagraph(markdown, code).map(plainText).join(' ').replace(/\s+/g, ' ').trim();
  if (!body) return undefined;
  let sentence = body;
  for (const match of body.matchAll(/[.!?](?=\s|$)/g)) {
    const end = match.index + 1;
    if (/(?:^|[^\w])(?:e\.g|i\.e)\.$/i.test(body.slice(Math.max(0, end - 5), end))) continue;
    sentence = body.slice(0, end);
    break;
  }
  const text = sentence.replace(CODE_MARK, (mark) => code[mark.charCodeAt(0) - CODE_BASE] ?? '');
  return text.slice(0, 280).trim() || undefined;
}

/**
 * Builds the component catalogue: the bundle header's names first (in its
 * order), then every `components/<Comp>/` folder with a preview or README.
 */
export function listComponents(files: ReadonlyMap<string, string>): ComponentInfo[] {
  const names: string[] = [];
  const header = parseBundleHeader(files.get('components/bundle.js') ?? '');
  for (const component of header?.components ?? []) if (COMPONENT_NAME.test(component.name) && !names.includes(component.name)) names.push(component.name);
  const folders = new Set<string>();
  for (const path of files.keys()) {
    const role = fileRole(path);
    if (role === 'component-preview' || role === 'component-readme') folders.add(path.split('/')[1]!);
  }
  for (const name of [...folders].sort((a, b) => a.localeCompare(b))) if (!names.includes(name)) names.push(name);
  return names.map((name) => {
    const preview = files.get(`components/${name}/preview.html`);
    const readme = files.get(`components/${name}/README.md`);
    const marker = preview ? parseCardMarker(preview) : null;
    const info: ComponentInfo = { name, hasPreview: preview !== undefined, hasReadme: readme !== undefined, marker };
    if (marker?.group) info.group = marker.group;
    if (marker?.page) info.page = true;
    const summary = readme ? firstSentence(readme) : undefined;
    if (summary) info.summary = summary;
    return info;
  });
}

/* -------------------------------------------------------------------------- */
/* Brand book                                                                  */
/* -------------------------------------------------------------------------- */

/** A brand-book section. */
export interface DocSection {
  path: string;
  title: string;
}

/** Title of a markdown file: its first `#` heading, else its name. */
export function markdownTitle(path: string, text: string): string {
  const heading = /^\s*#\s+(.+)$/m.exec(text);
  if (heading) return heading[1]!.trim();
  const base = path.split('/').pop()!.replace(/\.mdx?$/i, '');
  return base.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

/** The README plus up to {@link MAX_SECTIONS} further sections, in path order. */
export function listSections(files: ReadonlyMap<string, string>): { readme: DocSection | null; sections: DocSection[]; overflow: string[] } {
  const readmePath = [...files.keys()].find((path) => path.toLowerCase() === 'readme.md') ?? null;
  const all = [...files.keys()]
    .filter((path) => fileRole(path) === 'section')
    .sort((a, b) => a.localeCompare(b))
    .map((path) => ({ path, title: markdownTitle(path, files.get(path) ?? '') }));
  return {
    readme: readmePath ? { path: readmePath, title: markdownTitle(readmePath, files.get(readmePath) ?? '') } : null,
    sections: all.slice(0, MAX_SECTIONS),
    overflow: all.slice(MAX_SECTIONS).map((section) => section.path),
  };
}

/* -------------------------------------------------------------------------- */
/* Assets                                                                      */
/* -------------------------------------------------------------------------- */

/** An asset as the Assets view lists it. */
export interface AssetItem {
  group: string;
  /** Path below the group folder. */
  name: string;
  /** Project path when kept as a file. */
  path?: string;
  /** Blob id when it is an upload. */
  blob?: string;
  type?: string;
  size?: number;
}

/** The group of an asset path: the first folder under `assets/` ("Other" when directly inside). */
export function assetGroupOf(path: string): { group: string; name: string } {
  const rest = path.slice('assets/'.length);
  const slash = rest.indexOf('/');
  return slash === -1 ? { group: 'Other', name: rest } : { group: rest.slice(0, slash), name: rest.slice(slash + 1) };
}

/**
 * Uploads restored to their logical paths when an exported system has no
 * physical copy. When several records name one path, the first one the Assets
 * view lists wins (groups in index order, then top-level `blobs`), so the
 * bytes served match the tile and `manifest.json`; `check` reports such
 * conflicts.
 */
export function indexedUploads(index: SystemIndex): Map<string, AssetRecord> {
  const uploads = new Map<string, AssetRecord>();
  const collect = (entries: Record<string, unknown>, prefix: string) => {
    for (const value of Object.values(entries)) {
      const record = value as AssetRecord | null;
      if (!record || typeof record.name !== 'string' || !/^[0-9a-f]{32}$/.test(record.blob)) continue;
      const path = prefix + record.name;
      if (!pathProblem(path) && (path.startsWith('assets/') || path.startsWith('fonts/')) && !uploads.has(path)) uploads.set(path, record);
    }
  };
  for (const key of new Set([...index.groups, ...Object.keys(index.assetGroups)])) {
    const group = index.assetGroups[key];
    if (group) collect(group.files, `assets/${group.name}/`);
  }
  collect(index.blobs, '');
  return uploads;
}

/** Lists asset groups and their items: index records first (in `order`), then files. */
export function listAssets(index: SystemIndex, paths: Iterable<string>): { name: string; tile: TileSize; items: AssetItem[] }[] {
  const groups = new Map<string, AssetItem[]>();
  // The names each group already lists, so a large group is not scanned once per item.
  const listed = new Map<string, Set<string>>();
  const add = (item: AssetItem): void => {
    const list = groups.get(item.group) ?? [];
    let names = listed.get(item.group);
    if (!names) listed.set(item.group, (names = new Set()));
    if (!names.has(item.name)) {
      names.add(item.name);
      list.push(item);
    }
    groups.set(item.group, list);
  };
  // A folder exported with both a file and its old upload record uses the file.
  const physicalNotes = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith('assets/')) continue;
    const { group, name } = assetGroupOf(path);
    if (name.toLowerCase() === 'readme.md') {
      physicalNotes.add(path);
      groups.set(group, groups.get(group) ?? []);
    } else add({ group, name, path });
  }
  const explicitKeys = new Set(index.groups);
  const keys = [...new Set([...explicitKeys, ...Object.keys(index.assetGroups)])];
  const orderedNames = new Set<string>();
  for (const key of keys) {
    const group = index.assetGroups[key];
    const name = group?.name ?? decodeAssetKey(key);
    if (explicitKeys.has(key)) orderedNames.add(name);
    groups.set(name, groups.get(name) ?? []);
    for (const record of Object.values(group?.files ?? {})) {
      if (typeof record?.name === 'string' && typeof record.blob === 'string' && !physicalNotes.has(`assets/${name}/${record.name}`)) {
        add({ group: name, name: record.name, blob: record.blob, type: record.type, size: record.size });
      }
    }
  }
  const order = [...orderedNames, ...[...groups.keys()].filter((name) => !orderedNames.has(name)).sort()];
  return order.map((name) => {
    const items = groups.get(name)!;
    const metadata = index.assetGroups[assetGroupKey(index.assetGroups, name)];
    if (items.length > 1) {
      // Each name's first place in the tile order, read once rather than per comparison.
      const place = new Map<string, number>();
      (metadata?.order ?? []).forEach((entry, i) => {
        if (!place.has(entry)) place.set(entry, i);
      });
      items.sort((a, b) => (place.get(a.name) ?? Infinity) - (place.get(b.name) ?? Infinity) || a.name.localeCompare(b.name));
    }
    return { name, tile: isAssetTileSize(metadata?.tile) ? metadata.tile : 'm', items };
  });
}

/* -------------------------------------------------------------------------- */
/* manifest.json                                                               */
/* -------------------------------------------------------------------------- */

/** The generated manifest (v3). */
export interface SystemManifest {
  manifestVersion: 3;
  files: string[];
  name: string;
  namespace: string;
  libraries: Library[];
  components: { name: string; group?: string; summary?: string; page?: boolean }[];
  lastChange?: LastChange;
  assetGroups: { name: string; tile?: TileSize; order?: string[]; files?: { path: string; id: string }[] }[];
  sections?: Record<string, string>;
  /**
   * The component and asset-group cards the generate that wrote this manifest wrote, each with the SHA-256 (hex) of
   * its text: the only stale cards a later generate removes, and only while unchanged.
   */
  cards?: Record<string, string>;
  [key: string]: unknown;
}

/** Generates `manifest.json`, carrying the islands of the previous one. */
export function buildManifest(index: SystemIndex, files: ReadonlyMap<string, string>, previous?: Partial<SystemManifest>): SystemManifest {
  const manifest: SystemManifest = {
    manifestVersion: 3,
    name: index.title,
    namespace: index.namespace || parseBundleHeader(files.get('components/bundle.js') ?? '')?.namespace || toNamespace(index.title),
    files: [...new Set([...files.keys()].filter((path) => {
      const role = fileRole(path);
      if (['bundle', 'bundle-css', 'types', 'component-readme', 'component-types', 'library', 'font', 'section'].includes(role)) return true;
      return role === 'asset' && path.endsWith('/README.md');
    }).concat(files.has('tokens.json') ? ['tokens.css'] : []))].sort(),
    libraries: index.libraries,
    components: listComponents(files).filter(({ name }) => name !== 'Cover').map(({ name, group, summary, page }) => ({
      name,
      ...(group ? { group } : {}),
      ...(summary ? { summary } : {}),
      ...(page ? { page } : {}),
    })),
    assetGroups: listAssets(index, files.keys()).filter((group) => group.items.length || files.has(`assets/${group.name}/README.md`)).map((group) => {
      const key = assetGroupKey(index.assetGroups, group.name);
      const record = index.assetGroups[key];
      const uploads = group.items.filter((item) => item.blob).map((item) => ({ path: `assets/${group.name}/${item.name}`, id: item.blob! }));
      return {
        name: group.name,
        ...(isAssetTileSize(record?.tile) ? { tile: record.tile } : {}),
        ...(record?.order?.length ? { order: record.order } : {}),
        ...(uploads.length ? { files: uploads } : {}),
      };
    }),
  };
  if (index.lastChange) manifest.lastChange = index.lastChange;
  if (previous?.storage) manifest.storage = previous.storage;
  const sections = Object.keys(index.sections).length ? index.sections : previous?.sections;
  if (sections && Object.keys(sections).length) manifest.sections = sections;
  return manifest;
}
