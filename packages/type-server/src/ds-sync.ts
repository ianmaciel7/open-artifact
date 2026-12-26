/**
 * Keeping an installed design system up to date (`ds-sync`, and the stale
 * copy note of `check`). A design or a deck holds a copy of each of its
 * design systems under `project/ds/<folder>/` and a `designSystems` record
 * in its index (`project/canvas.json`, `project/deck.json`) whose `artifact`
 * is where the copy came from. A copy never changes by itself, so when the
 * source system is edited the copy falls behind with no sign of it.
 *
 * Here the source is a folder on this machine: {@link compareSystems} lists
 * the copied files whose bytes differ from the source's, and
 * {@link syncSystems} copies them again and stamps the record's `copiedAt`.
 * Only files the copy already has are compared and copied: what to bring
 * over is the system README's call, made at install time.
 *
 * A file the copy has and the source lacks is either one the source retired
 * or one only the copy ever had (a note added there). The two look the same
 * on disk, so a sync records in the record's `files` which of the copy's
 * files it found in the source: a recorded file the source no longer has is
 * `removed`; any other the source lacks is `unrecorded`, its origin unknown,
 * and never reported as gone from the source. Neither is deleted.
 *
 * A sync is held while a changed `.json` file does not parse in the source
 * (a system being saved, or broken): nothing of that system is copied, so
 * the copy keeps the last version that worked instead of half of a new one.
 * A changed file is read from the source once: the bytes that were checked
 * are the bytes written, so a file saved again mid-sync is never copied
 * half-written.
 */

import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { CheckFinding, TypeName } from './types.ts';

const FOLDER = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const SYSTEM_INDEX = 'design-system.json';

/** The index file (under `project/`) that records a type's installed systems. */
export const SYSTEM_RECORD_INDEX: Partial<Record<TypeName, string>> = { design: 'canvas.json', slides: 'deck.json' };

/** One `designSystems` record. */
export interface SystemRecord {
  title: string;
  namespace: string;
  artifact: string;
  copiedAt?: string;
  /** The copy's files a sync found in the source (`/`-separated, below `ds/<namespace>/`), sorted. */
  files?: string[];
}

/** How one installed copy compares with its source. */
export interface SystemDiff {
  namespace: string;
  title: string;
  /** The source system's folder, when one was found. */
  source?: string;
  /** Why nothing was compared. */
  skipped?: string;
  /** Files whose bytes differ from the source's. */
  changed: string[];
  /** Files a sync recorded as copied from the source, which it no longer has: they stay in the copy until someone removes them. */
  removed: string[];
  /** Files the source does not have and no sync recorded as copied from it (added to the copy, or copied before syncs kept a record): kept. */
  unrecorded: string[];
  /** Changed files that are JSON in the source but do not parse there: while any is listed, a sync copies nothing of this system. */
  invalid: string[];
  /** The copy has no folder at all. */
  missing?: boolean;
  /** When the record says it was copied. */
  copiedAt?: string;
}

/** One system after `ds-sync`. */
export interface SyncResult extends SystemDiff {
  copied: string[];
}

/** A source system's folder as it is on disk (links resolved), for showing and confirming. */
export function sourceFolder(source: string): string {
  try {
    return realpathSync(source);
  } catch {
    return resolve(source);
  }
}

/**
 * A short, stable token for what a sync of one copy would do now: the source
 * folder (links resolved), the sorted files it would copy with the sha256 of
 * each source file's bytes, and the sorted files gone from the source. A sync
 * that names it copies only while all of that is still the same. `bytes`:
 * the source bytes a comparison read for each changed file, hashed in place
 * of reading the file again, so the token covers what a sync would write.
 */
export function syncToken(diff: SystemDiff, bytes?: ReadonlyMap<string, Buffer>): string {
  const project = diff.source ? join(diff.source, 'project') : '';
  const changed = [...diff.changed].sort().map((rel) => {
    let sha = '';
    try {
      sha = createHash('sha256').update(bytes?.get(rel) ?? readFileSync(join(project, ...rel.split('/')))).digest('hex');
    } catch {
      // Unreadable now: the empty fingerprint still changes the token once it is readable again.
    }
    return [rel, sha];
  });
  const removed = [...diff.removed].sort();
  return createHash('sha256').update(JSON.stringify({ source: diff.source ? sourceFolder(diff.source) : null, changed, removed })).digest('hex').slice(0, 32);
}

/** The title in a source system's `project/design-system.json`, when it has one. */
export function sourceTitle(source: string): string | undefined {
  const index = join(source, 'project', SYSTEM_INDEX);
  if (!plain(index, 'file')) return undefined;
  try {
    const title = (JSON.parse(readFileSync(index, 'utf8')) as { title?: unknown } | null)?.title;
    return typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** A sync named a source folder or changes other than the ones it would copy now: nothing was copied. */
export class SourceChangedError extends Error {}

/** The index's `designSystems` entries that name a usable folder. */
export function readRecords(project: string, indexFile: string): SystemRecord[] {
  let index: unknown;
  try {
    index = JSON.parse(readFileSync(join(project, indexFile), 'utf8'));
  } catch {
    return [];
  }
  const list = (index as { designSystems?: unknown } | null)?.designSystems;
  const records = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
  const out: SystemRecord[] = [];
  for (const raw of records) {
    const r = raw as { namespace?: unknown; title?: unknown; artifact?: unknown; copiedAt?: unknown; files?: unknown } | null;
    if (typeof r?.namespace !== 'string' || !FOLDER.test(r.namespace)) continue;
    out.push({
      namespace: r.namespace,
      title: typeof r.title === 'string' ? r.title : r.namespace,
      artifact: typeof r.artifact === 'string' ? r.artifact : '',
      ...(typeof r.copiedAt === 'string' ? { copiedAt: r.copiedAt } : {}),
      ...(Array.isArray(r.files) ? { files: r.files.filter((f): f is string => typeof f === 'string') } : {}),
    });
  }
  return out;
}

/** A real file or folder, not a link: nothing outside the two folders is read or written. */
function plain(path: string, want: 'file' | 'dir'): boolean {
  try {
    const info = lstatSync(path);
    return !info.isSymbolicLink() && (want === 'file' ? info.isFile() : info.isDirectory());
  } catch {
    return false;
  }
}

/** Every file under `dir`, as `/`-separated paths below it. */
function walk(dir: string, prefix = '', out: string[] = []): string[] {
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(dir, rel, out);
    else if (entry.isFile()) {
      // A partial listing is not a comparison: it could erase source provenance or miss invalid JSON.
      if (out.length >= MAX_FILES) throw new Error(`Design system copy has more than ${MAX_FILES} files; sync stopped before copying or stamping anything.`);
      out.push(rel);
    }
  }
  return out;
}

/** The folder a system keeps its files in (`<its root>/project`). */
const projectOf = (candidate: string): string => (candidate.endsWith('/project') || candidate.endsWith('\\project') ? candidate : join(candidate, 'project'));

/**
 * The source's `project/` folder. `artifact` is the system's folder as the
 * installing agent was given it: absolute, or relative to the folder it
 * worked in, which is not recorded. So the working directory, the artifact
 * folder and its parent are tried, then each folder further up; a guess
 * counts only when it holds a design system. A web address has no folder here.
 */
function sourceProject(artifact: string, root: string, from: string | undefined): { project?: string; reason?: string } {
  const given = from ?? artifact;
  if (!given) return { reason: 'the record names no source folder; pass --from <system folder>' };
  if (!from && /^[a-z][a-z0-9+.-]*:\/\//i.test(given)) return { reason: `its source is ${given}, which is not a folder on this machine; pass --from <system folder>` };
  const candidates = isAbsolute(given) ? [given] : [resolve(given), resolve(root, given), resolve(root, '..', given)];
  for (const candidate of candidates) {
    const project = projectOf(candidate);
    if (plain(join(project, SYSTEM_INDEX), 'file') || (from !== undefined && plain(project, 'dir'))) return { project };
  }
  if (!from && !isAbsolute(given)) {
    let dir = resolve(root, '..');
    for (let up = dirname(dir); up !== dir; up = dirname(dir)) {
      dir = up;
      const project = projectOf(resolve(dir, given));
      if (plain(join(project, SYSTEM_INDEX), 'file')) return { project };
    }
  }
  return { reason: `its source folder ${given} was not found${from ? '' : ` (tried from ${process.cwd()} and the folders above the artifact); pass --from <system folder>`}` };
}

/** Whether bytes are JSON that parses (a byte order mark allowed). */
function parses(bytes: Buffer): boolean {
  try {
    JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    return true;
  } catch {
    return false;
  }
}

/** A comparison, and the copy's files a sync would record as from the source (the ones it has, and recorded ones still in the copy). */
interface Comparison {
  diff: SystemDiff;
  record: SystemRecord;
  files?: string[];
  /** Each changed file's source bytes, read once: what was compared and checked is what a sync writes. */
  bytes?: Map<string, Buffer>;
}

function compare(project: string, root: string, record: SystemRecord, from?: string): Comparison {
  const diff: SystemDiff = { namespace: record.namespace, title: record.title, changed: [], removed: [], unrecorded: [], invalid: [], ...(record.copiedAt ? { copiedAt: record.copiedAt } : {}) };
  const found = sourceProject(record.artifact, root, from);
  if (!found.project) return { diff: { ...diff, skipped: found.reason }, record };
  diff.source = dirname(found.project);
  const copy = join(project, 'ds', record.namespace);
  if (!plain(project, 'dir') || !plain(join(project, 'ds'), 'dir') || !plain(copy, 'dir')) return { diff: { ...diff, missing: true }, record };
  const recorded = new Set(record.files ?? []);
  const files: string[] = [];
  const bytes = new Map<string, Buffer>();
  for (const rel of walk(copy)) {
    const mine = join(copy, rel);
    const theirs = join(found.project, rel);
    if (!plain(mine, 'file')) continue;
    const parents = rel.split('/').slice(0, -1);
    if (parents.some((_, i) => !plain(join(found.project!, ...parents.slice(0, i + 1)), 'dir')) || !plain(theirs, 'file')) {
      if (recorded.has(rel)) {
        diff.removed.push(rel);
        files.push(rel);
      } else diff.unrecorded.push(rel);
      continue;
    }
    files.push(rel);
    const a = statSync(mine);
    const b = statSync(theirs);
    // A partial comparison could copy other files or stamp the record while missing changes or invalid JSON.
    if (a.size > MAX_FILE_BYTES || b.size > MAX_FILE_BYTES) {
      throw new Error(`Design system ${a.size > MAX_FILE_BYTES ? 'copy' : 'source'} file ${rel} is larger than ${MAX_FILE_BYTES / (1024 * 1024)} MiB; sync stopped before copying or stamping anything.`);
    }
    const source = readFileSync(theirs);
    if (a.size === source.length && readFileSync(mine).equals(source)) continue;
    diff.changed.push(rel);
    bytes.set(rel, source);
    if (/\.json$/i.test(rel) && !parses(source)) diff.invalid.push(rel);
  }
  return { diff, record, files: files.sort(), bytes };
}

/** One system: which of the copy's files differ from the source's. */
export function compareSystem(project: string, root: string, record: SystemRecord, from?: string): SystemDiff {
  return compare(project, root, record, from).diff;
}

/** Every record, or the one of `namespace`. */
function compareAll(project: string, root: string, indexFile: string, namespace?: string, from?: string): Comparison[] {
  const records = readRecords(project, indexFile);
  if (namespace !== undefined) {
    const one = records.filter((r) => r.namespace === namespace);
    if (one.length === 0) {
      const names = records.map((r) => r.namespace);
      throw new Error(`No designSystems record has namespace ${JSON.stringify(namespace)}${names.length ? ` (it has: ${names.join(', ')})` : ' (it has none)'}.`);
    }
    return one.map((r) => compare(project, root, r, from));
  }
  return records.map((r) => compare(project, root, r, from));
}

/** Every record, or the one of `namespace`. */
export function compareSystems(project: string, root: string, indexFile: string, namespace?: string, from?: string): SystemDiff[] {
  return compareAll(project, root, indexFile, namespace, from).map((c) => c.diff);
}

/**
 * A warning for each installed copy that has fallen behind its source (for
 * `check`). Nothing for a source that cannot be found. It only reports: what
 * was placed from the copy stays as it is until someone syncs it (#71), so
 * the note leaves the sync to the person rather than asking for it.
 */
export function staleCopyFindings(root: string, type: TypeName): CheckFinding[] {
  const indexFile = SYSTEM_RECORD_INDEX[type];
  if (!indexFile) return [];
  const findings: CheckFinding[] = [];
  for (const diff of compareSystems(join(root, 'project'), root, indexFile)) {
    if (diff.changed.length === 0 && diff.removed.length === 0) continue;
    const parts: string[] = [];
    if (diff.invalid.length) parts.push(`${diff.invalid.join(', ')} does not parse in the source, so ds-sync waits for it`);
    if (diff.changed.length) parts.push(`${diff.changed.length} changed (${diff.changed.slice(0, 3).join(', ')}${diff.changed.length > 3 ? ', …' : ''})`);
    if (diff.removed.length) parts.push(`${diff.removed.length} gone from the source`);
    findings.push({
      file: `ds/${diff.namespace}/`,
      level: 'warning',
      message: `Stale copy: ds/${diff.namespace}/ is behind its source system ${diff.source}: ${parts.join(', ')}. A copy never changes by itself, and the ${type === 'slides' ? 'deck' : 'canvas'} keeps showing this version until someone syncs it: when the person asks for the update, run \`open-artifacts-type-server ds-sync <dir> ${diff.namespace}\` to copy the changed files again (add --check to list them).`,
    });
  }
  return findings;
}

/** Sets the given keys of the records named, keeping the index's layout and every other key. */
function stamp(project: string, indexFile: string, updates: Map<string, { copiedAt?: string; files?: string[] }>): void {
  const file = join(project, indexFile);
  const text = readFileSync(file, 'utf8');
  const index = JSON.parse(text) as { designSystems?: unknown };
  const list = index.designSystems;
  const records = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.values(list) : [];
  for (const r of records) {
    const record = r as Record<string, unknown> | null;
    const update = record && typeof record.namespace === 'string' ? updates.get(record.namespace) : undefined;
    if (record && update) Object.assign(record, update);
  }
  // Keep the file's own layout: one line or indented (by its own indent), LF or CRLF, and its final newline or none.
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const indent = /^\{\r?\n/.test(text) ? (/\n([ \t]+)"/.exec(text)?.[1] ?? 2) : undefined;
  const out = JSON.stringify(index, null, indent).replace(/\n/g, eol);
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, /\r?\n$/.test(text) ? `${out}${eol}` : out);
  renameSync(temp, file);
}

/**
 * Copies every changed file again (the source bytes it compared, as they
 * are), then stamps the records that changed and records which of the copy's
 * files came from the source (`files`). A record whose files and copy are unchanged is left as
 * it is, and so is a system with an `invalid` file: nothing of it is copied
 * or stamped. `check`: only compare. `sourceToken`: copy only when every copy's
 * {@link syncToken} is that token (the same source folder, files to copy,
 * their source bytes and files gone from the source), taken over the bytes it
 * compared and would write; otherwise throw {@link SourceChangedError} before
 * copying or stamping anything.
 */
export function syncSystems(root: string, type: TypeName, opts: { namespace?: string; from?: string; check?: boolean; sourceToken?: string } = {}): SyncResult[] {
  const indexFile = SYSTEM_RECORD_INDEX[type];
  if (!indexFile) throw new Error(`ds-sync works on designs and decks; this is a ${type}.`);
  const project = join(root, 'project');
  const comparisons = compareAll(project, root, indexFile, opts.namespace, opts.from);
  if (!opts.check && opts.sourceToken !== undefined) {
    for (const { diff, bytes } of comparisons) {
      if (!diff.source || syncToken(diff, bytes) !== opts.sourceToken) throw new SourceChangedError(`The source of ds/${diff.namespace}/ or its changes are not the ones that were confirmed${diff.source ? ` (it is now ${sourceFolder(diff.source)}, ${diff.changed.length} changed)` : ''}. Nothing was copied.`);
    }
  }
  const results: SyncResult[] = [];
  const updates = new Map<string, { copiedAt?: string; files?: string[] }>();
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const { diff, record, files, bytes } of comparisons) {
    const result: SyncResult = { ...diff, copied: [] };
    if (!opts.check && diff.source && !diff.missing && diff.invalid.length === 0 && bytes) {
      for (const rel of diff.changed) {
        const target = join(project, 'ds', diff.namespace, ...rel.split('/'));
        const temp = `${target}.${randomUUID()}.tmp`;
        writeFileSync(temp, bytes.get(rel)!, { flag: 'wx' });
        renameSync(temp, target);
        result.copied.push(rel);
      }
      const update: { copiedAt?: string; files?: string[] } = {};
      if (diff.changed.length) update.copiedAt = now;
      if (files && JSON.stringify(files) !== JSON.stringify(record.files ? [...record.files].sort() : undefined)) update.files = files;
      if (update.copiedAt || update.files) updates.set(diff.namespace, update);
    }
    results.push(result);
  }
  if (updates.size) {
    stamp(project, indexFile, updates);
    for (const r of results) {
      const copiedAt = updates.get(r.namespace)?.copiedAt;
      if (copiedAt) r.copiedAt = copiedAt;
    }
  }
  return results;
}
