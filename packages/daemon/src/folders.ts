/**
 * The library's folders (protocol `folders.ts`): how the person organizes the library, apart from where artifacts'
 * files are. Every folder is a record in `<open-artifacts home>/folders.json` (`{ version: 1, folders }`); an artifact
 * names the folder it is filed in by its own record's `folderId`.
 *
 * A record also keeps the folder's description, its home page, its source and where it is shared from this computer
 * (protocol `folder-shares.ts`). This store checks and keeps them; what sharing does with them is `folder-shares.ts`
 * here, which adds its part of each view through {@link FolderStore.extend}.
 *
 * One file rather than a file per folder: deleting a folder moves its folders up a level, and the tree is written
 * whole, so it is never seen half changed. Each call reads the file, checks the rules and writes it before it returns
 * (nothing is awaited between), so two requests cannot interleave and leave the tree broken.
 */

import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import {
  ARTIFACT_ID,
  FOLDER_DESCRIPTION_MAX,
  FOLDER_ERRORS,
  FOLDER_FOLLOWS,
  FOLDER_ID,
  FOLDER_LIMITS,
  FOLDER_CHECKPOINT_LIMITS,
  FOLDER_REF_ROLES,
  FOLDER_REFS_MAX,
  MOVE_REFUSAL_ERRORS,
  OpenArtifactsError,
  artifactIdOf,
  folderDescription,
  folderInstructions,
  folderInstructionsOf,
  FOLDER_INSTRUCTIONS_MAX,
  type AppliedFolderInstructions,
  folderHomeOf,
  folderLevel,
  folderName,
  folderShared,
  folderSharedBy,
  folderSharedWithin,
  isFolderHome,
  moveRefusal,
  type ArtifactRecord,
  type DeleteFolderResult,
  type FolderArtifactNode,
  type FolderCan,
  type FolderCheckpoint,
  type FolderCheckpointSince,
  type FolderCheckpointView,
  type FolderFollow,
  type FolderRecord,
  type FolderRef,
  type FolderRefRole,
  type FolderRefView,
  type FolderShare,
  type FolderShareEnded,
  type FolderSource,
  type FolderView,
} from '@openartifactsai/protocol';
import { files, writeJson } from './paths.ts';
import { newIdSuffix, type ArtifactStore } from './store.ts';

/** What a folder of this computer's own library allows: everything but sharing. */
const LOCAL_CAN: readonly FolderCan[] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];

/** A new folder id: `fld_` + the suffix an artifact id has. */
export function newFolderId(): string {
  return `fld_${newIdSuffix()}`;
}

/** The file as read: its folders, and whether it was there but could not be read (kept aside before the next write). */
interface Loaded {
  folders: readonly FolderRecord[];
  broken: boolean;
}

/** What identifies a version of the file: `null` when there is none. */
function stampOf(file: string): string | null {
  try {
    const stat = statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function notFound(what: string): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.notFound, `No ${what}.`, { status: 404 });
}

function refused(code: string, message: string, fix?: string): OpenArtifactsError {
  const bad: string[] = [FOLDER_ERRORS.nameInvalid, FOLDER_ERRORS.homeInvalid, FOLDER_ERRORS.descriptionInvalid, FOLDER_ERRORS.instructionsInvalid, FOLDER_ERRORS.refsInvalid, FOLDER_ERRORS.checkpointInvalid];
  return new OpenArtifactsError(code, message, { status: bad.includes(code) ? 400 : 409, ...(fix ? { fix } : {}) });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A source as the file or a request gives it, or `undefined` when it is not one. */
export function sourceOf(raw: unknown): FolderSource | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.kind === 'project' && typeof raw.project === 'string' && raw.project) return { kind: 'project', project: raw.project };
  if (raw.kind === 'session' && typeof raw.harness === 'string' && raw.harness && typeof raw.session === 'string' && raw.session) {
    return { kind: 'session', harness: raw.harness, session: raw.session };
  }
  return undefined;
}

/** The checked description, or the refusal. */
function descriptionOf(raw: unknown): string {
  const checked = folderDescription(typeof raw === 'string' ? raw : '');
  if ('problem' in checked) {
    throw refused(
      FOLDER_ERRORS.descriptionInvalid,
      checked.problem === 'too_long' ? `A folder's description is at most ${FOLDER_DESCRIPTION_MAX} characters.` : "A folder's description is plain text: no control characters but line breaks and tabs.",
    );
  }
  return checked.description;
}

/** The checked instructions, or the refusal. */
function instructionsOf(raw: unknown): string {
  const checked = typeof raw === 'string' ? folderInstructions(raw) : { problem: 'characters' as const };
  if ('problem' in checked) {
    throw refused(
      FOLDER_ERRORS.instructionsInvalid,
      checked.problem === 'too_long' ? `A folder's instructions are at most ${FOLDER_INSTRUCTIONS_MAX} characters.` : "A folder's instructions are plain text: no control characters but line breaks and tabs.",
    );
  }
  return checked.instructions;
}

const isRefRole = (value: unknown): value is FolderRefRole => FOLDER_REF_ROLES.includes(value as FolderRefRole);

/** The references the file gives, as far as they are ones: a bad entry, or a second one of an artifact, is left out. */
function refsInFile(raw: unknown): FolderRef[] {
  if (!Array.isArray(raw)) return [];
  const out: FolderRef[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (!isObject(one) || typeof one.artifact !== 'string' || !ARTIFACT_ID.test(one.artifact) || !isRefRole(one.role) || seen.has(one.artifact)) continue;
    seen.add(one.artifact);
    out.push({ artifact: one.artifact, role: one.role, addedAt: typeof one.addedAt === 'string' ? one.addedAt : '' });
  }
  return out;
}

/**
 * The references a request gives, checked against those the folder keeps (`current`): the whole list, in order. A
 * reference kept already stays whatever became of its artifact (so one in the trash or gone can still be reordered or
 * removed) and keeps its `addedAt`; a new one must name an artifact of the library (`exists`).
 */
function refsOf(raw: unknown, current: readonly FolderRef[], exists: (id: string) => boolean, now: string): FolderRef[] {
  if (raw === null) return [];
  const bad = (message: string) =>
    refused(FOLDER_ERRORS.refsInvalid, message, `refs is the whole list, in order: [{ "artifact": "<art_… id or url>", "role": "${FOLDER_REF_ROLES.join('" | "')}" }], or null to clear it.`);
  if (!Array.isArray(raw)) throw bad('refs is a list of references, or null.');
  if (raw.length > FOLDER_REFS_MAX) throw bad(`A folder keeps ${FOLDER_REFS_MAX} references at most.`);
  const kept = new Map(current.map((ref) => [ref.artifact, ref]));
  const out: FolderRef[] = [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (!isObject(one)) throw bad('Each reference is { artifact, role }.');
    const artifact = typeof one.artifact === 'string' ? artifactIdOf(one.artifact) : null;
    if (!artifact) throw bad(`${JSON.stringify(one.artifact)} is not an artifact's id or url.`);
    if (!isRefRole(one.role)) throw bad(`${JSON.stringify(one.role)} is not a role: ${FOLDER_REF_ROLES.join(', ')}.`);
    if (seen.has(artifact)) throw bad(`${artifact} is named twice: a folder references an artifact once.`);
    seen.add(artifact);
    const before = kept.get(artifact);
    if (!before && !exists(artifact)) throw bad(`The library has no artifact ${artifact} to reference.`);
    out.push({ artifact, role: one.role, addedAt: before?.addedAt || now });
  }
  return out;
}

const sameRefs = (a: readonly FolderRef[], b: readonly FolderRef[]): boolean =>
  a.length === b.length && a.every((ref, i) => ref.artifact === b[i]!.artifact && ref.role === b[i]!.role);

/** A control character a checkpoint's text cannot hold (a line break and a tab it can). */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

const textInFile = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((one): one is string => typeof one === 'string' && !!one) : []);

/** The checkpoint the file gives, as far as it is one: without a next test it is none. */
function checkpointInFile(raw: unknown): FolderCheckpoint | undefined {
  if (!isObject(raw) || typeof raw.next !== 'string' || !raw.next) return undefined;
  // A stored checkpoint may predate request validation; keep the first occurrence, as refsInFile does.
  const sources = [...new Set(textInFile(raw.sources).filter((id) => ARTIFACT_ID.test(id)))];
  const recorded = isObject(raw.contentPrint) ? raw.contentPrint : {};
  const contentPrint: Record<string, string> = {};
  for (const id of sources) if (typeof recorded[id] === 'string' && recorded[id]) contentPrint[id] = recorded[id] as string;
  return {
    decisions: textInFile(raw.decisions),
    questions: textInFile(raw.questions),
    next: raw.next,
    sources,
    ...(Object.keys(contentPrint).length ? { contentPrint } : {}),
    at: typeof raw.at === 'string' ? raw.at : '',
  };
}

/**
 * The checkpoint a request gives, checked: `next` and the texts trimmed, each source one of `refs` (the folder's
 * references after the same change), `at` now, and each source's content fingerprint as `contentOf` reads it now (none
 * where its files cannot all be read).
 * `null` clears it.
 */
function checkpointOf(raw: unknown, refs: readonly FolderRef[], now: string, contentOf: (artifact: string) => string | null): FolderCheckpoint | null {
  if (raw === null) return null;
  const { items, text: max } = FOLDER_CHECKPOINT_LIMITS;
  const bad = (message: string) =>
    refused(FOLDER_ERRORS.checkpointInvalid, message, `checkpoint is { "next": "<the next test and what should happen>", "decisions": ["…"], "questions": ["…"], "sources": ["<art_… id of one of its references>"] }, or null to clear it.`);
  if (!isObject(raw)) throw bad('checkpoint is an object, or null.');
  const extra = Object.keys(raw).filter((key) => !['next', 'decisions', 'questions', 'sources'].includes(key));
  if (extra.length) throw bad(`A checkpoint has no ${extra.map((key) => JSON.stringify(key)).join(', ')}.`);
  const textOf = (value: unknown, what: string): string => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) throw bad(`${what} is text that is not empty.`);
    if ([...text].length > max) throw bad(`${what} is ${max} characters at most.`);
    if (CONTROL.test(text)) throw bad(`${what} cannot hold a control character.`);
    return text;
  };
  const listOf = (value: unknown, what: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw bad(`${what} is a list of texts.`);
    if (value.length > items) throw bad(`${what} holds ${items} at most.`);
    return value.map((one, i) => textOf(one, `${what}[${i}]`));
  };
  const next = textOf(raw.next, 'next');
  const decisions = listOf(raw.decisions, 'decisions');
  const questions = listOf(raw.questions, 'questions');
  if (raw.sources !== undefined && !Array.isArray(raw.sources)) throw bad('sources is a list of artifact ids.');
  const referenced = new Set(refs.map((ref) => ref.artifact));
  const sources: string[] = [];
  for (const one of (raw.sources as unknown[] | undefined) ?? []) {
    const artifact = typeof one === 'string' ? artifactIdOf(one) : null;
    if (!artifact) throw bad(`${JSON.stringify(one)} is not an artifact's id or url.`);
    if (sources.includes(artifact)) throw bad(`${artifact} is named twice.`);
    if (!referenced.has(artifact)) throw bad(`${artifact} is not one of the folder's references: pin it first (refs).`);
    sources.push(artifact);
  }
  const contentPrint: Record<string, string> = {};
  for (const artifact of sources) {
    const print = contentOf(artifact);
    if (print) contentPrint[artifact] = print;
  }
  return { decisions, questions, next, sources, ...(Object.keys(contentPrint).length ? { contentPrint } : {}), at: now };
}

const sameCheckpoint = (a: FolderCheckpoint | null, b: FolderCheckpoint | undefined): boolean =>
  JSON.stringify(a && { ...a, at: '' }) === JSON.stringify(b ? { ...b, at: '' } : null);

/** The checked `follow`, or the refusal. */
function followOf(raw: unknown): FolderFollow {
  if (!FOLDER_FOLLOWS.includes(raw as FolderFollow)) throw new OpenArtifactsError('invalid_argument', 'follow: off, suggest or auto.');
  return raw as FolderFollow;
}

/** The parts of a record sharing keeps, as far as the file gives them; absent ones stay absent. */
function sharingPartsOf(r: Record<string, unknown>): Partial<FolderRecord> {
  const out: Partial<FolderRecord> = {};
  if (typeof r.description === 'string' && r.description) out.description = r.description;
  if (typeof r.instructions === 'string' && r.instructions) out.instructions = r.instructions;
  if (typeof r.home === 'string' && r.home) out.home = r.home;
  const refs = refsInFile(r.refs);
  if (refs.length) out.refs = refs;
  const checkpoint = checkpointInFile(r.checkpoint);
  if (checkpoint) out.checkpoint = checkpoint;
  const source = sourceOf(r.source);
  if (source) out.source = source;
  if (FOLDER_FOLLOWS.includes(r.follow as FolderFollow)) out.follow = r.follow as FolderFollow;
  if (Array.isArray(r.dismissed)) {
    const dismissed = r.dismissed.filter((id): id is string => typeof id === 'string');
    if (dismissed.length) out.dismissed = dismissed;
  }
  if (isObject(r.shares)) {
    const shares: Record<string, FolderShare> = {};
    for (const [site, share] of Object.entries(r.shares)) {
      if (isObject(share) && typeof share.id === 'string' && typeof share.url === 'string' && typeof share.endpoint === 'string') {
        shares[site] = { ...(share as unknown as FolderShare), auto: share.auto === true, allow_copy: share.allow_copy !== false, members: isObject(share.members) ? (share.members as Record<string, string>) : {} };
      }
    }
    if (Object.keys(shares).length) out.shares = shares;
  }
  if (isObject(r.ended)) {
    const ended: Record<string, FolderShareEnded> = {};
    for (const [site, one] of Object.entries(r.ended)) if (isObject(one) && typeof one.url === 'string') ended[site] = one as unknown as FolderShareEnded;
    if (Object.keys(ended).length) out.ended = ended;
  }
  return out;
}

/** What sharing adds to a view (`folder-shares.ts`): given every folder and the artifacts in the library. */
export type FolderViewExtension = (view: FolderView, record: FolderRecord, all: readonly FolderRecord[], artifacts: readonly FolderArtifactNode[]) => FolderView;

/** What `create` takes besides the name and the parent. */
export interface FolderCreateExtra {
  description?: unknown;
  source?: FolderSource;
  follow?: FolderFollow;
}

/** What `update` changes. */
export interface FolderChange {
  name?: unknown;
  pinned?: unknown;
  /** Empty clears it. */
  description?: unknown;
  /** Empty or `null` clears them. */
  instructions?: unknown;
  /** `null` clears it. */
  home?: unknown;
  /** The whole list of references, in order; `null` or empty clears them. */
  refs?: unknown;
  /** The whole handoff checkpoint; `null` clears it. */
  checkpoint?: unknown;
  follow?: unknown;
}

/** The record's parent, or `null` at the top level, or when its parent is gone (or is itself). */
function parentIn(byId: Map<string, FolderRecord>, folder: FolderRecord): string | null {
  const parent = folder.parentId;
  return parent !== null && parent !== folder.id && byId.has(parent) ? parent : null;
}

function byIdOf(folders: readonly FolderRecord[]): Map<string, FolderRecord> {
  return new Map(folders.map((folder) => [folder.id, folder]));
}

/** A record from the file as far as it can be one; `null` for an entry without a folder id. */
function recordOf(raw: unknown): FolderRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !FOLDER_ID.test(r.id)) return null;
  const createdAt = typeof r.createdAt === 'string' ? r.createdAt : '';
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : '',
    parentId: typeof r.parentId === 'string' ? r.parentId : null,
    createdAt,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : createdAt,
    pinnedAt: typeof r.pinnedAt === 'string' ? r.pinnedAt : null,
    etag: typeof r.etag === 'number' && Number.isFinite(r.etag) ? r.etag : 0,
    ...sharingPartsOf(r),
  };
}

/** Whether a request's `etag` (a string, or a number from a careless caller) is not the record's. */
function stale(record: FolderRecord, etag: unknown): boolean {
  return etag !== undefined && etag !== null && String(etag) !== String(record.etag);
}

/** The library's folders. Emits `changed` after each write of `folders.json`. */
export class FolderStore extends EventEmitter<{ changed: [] }> {
  private readonly artifacts: ArtifactStore;
  private readonly file: string;
  /**
   * A fingerprint of an artifact's content files (`contentPrint` in `content-print.ts`), or null when they cannot all be
   * read; `fresh` when a checkpoint is being recorded (a view may take one read a few seconds ago). Without it, no
   * checkpoint keeps fingerprints.
   */
  private readonly contentOf: ((artifact: string, fresh: boolean) => string | null) | null;
  /** What sharing adds to each view; set by the daemon once its sharing is made. */
  extend: FolderViewExtension | null = null;
  /**
   * The file as last read or written, and its stamp: a list of every artifact asks for each one's folder, so the file
   * is parsed again only when its time or size changed (an edit by hand or by another process shows).
   */
  private cache: { stamp: string | null; loaded: Loaded } | null = null;

  constructor(artifacts: ArtifactStore, file: string = files.folders(), contentOf?: (artifact: string, fresh: boolean) => string | null) {
    super();
    this.artifacts = artifacts;
    this.file = file;
    this.contentOf = contentOf ?? null;
  }

  /** Reads the file: none means no folders; one that cannot be read means none too, and is set aside, not overwritten. */
  private load(): Loaded {
    const stamp = stampOf(this.file);
    if (this.cache && this.cache.stamp === stamp) return this.cache.loaded;
    const loaded = this.read();
    this.cache = { stamp, loaded };
    return loaded;
  }

  private read(): Loaded {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      return { folders: [], broken: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { folders: [], broken: true };
    }
    const list = (data as { folders?: unknown } | null)?.folders;
    if (!Array.isArray(list)) return { folders: [], broken: true };
    const folders: FolderRecord[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      const record = recordOf(raw);
      if (!record || seen.has(record.id)) continue;
      seen.add(record.id);
      folders.push(Object.freeze(record));
    }
    return { folders: Object.freeze(folders), broken: false };
  }

  /**
   * Writes the folders. A file that could not be read is renamed to `folders.json.broken-<time>` first, so what was
   * in it can still be recovered by hand.
   */
  private write(loaded: Loaded, folders: readonly FolderRecord[]): void {
    if (loaded.broken && existsSync(this.file)) renameSync(this.file, `${this.file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    writeJson(this.file, { version: 1, folders });
    this.cache = { stamp: stampOf(this.file), loaded: { folders: Object.freeze(folders.map((folder) => Object.freeze({ ...folder }))), broken: false } };
    this.emit('changed');
  }

  /** Every folder, as the file has them. */
  list(): FolderRecord[] {
    return [...this.load().folders];
  }

  /** The folder of an id, or `null`. */
  get(id: string | null | undefined): FolderRecord | null {
    if (!id) return null;
    return this.load().folders.find((folder) => folder.id === id) ?? null;
  }

  /** `folderId` when that folder is there, else `null` (an artifact filed in a folder that is gone is at the top level). */
  liveId(folderId: string | null | undefined): string | null {
    return folderId && this.get(folderId) ? folderId : null;
  }

  /** A folder's names from the top level down, joined with ` / ` (`Artifact list` says it), or `null` when it is gone. */
  pathOf(folderId: string | null | undefined): { id: string; path: string } | null {
    const all = this.list();
    const byId = byIdOf(all);
    const record = folderId ? byId.get(folderId) : undefined;
    if (!record) return null;
    const names = [record.name];
    const seen = new Set<string>([record.id]);
    for (let at = parentIn(byId, record); at !== null && !seen.has(at); ) {
      seen.add(at);
      const parent = byId.get(at)!;
      names.unshift(parent.name);
      at = parentIn(byId, parent);
    }
    return { id: record.id, path: names.join(' / ') };
  }

  /** The library's artifacts as the folder rules need them (the trash is not among them). */
  artifactNodes(): FolderArtifactNode[] {
    return this.artifacts.list().map((artifact) => ({ id: artifact.id, folderId: artifact.folderId ?? null }));
  }

  /**
   * A folder's references as they resolve now, by id: an artifact of the library shows its title and folder; one in the
   * trash or gone shows only that, nothing of what it was.
   */
  refViews(record: FolderRecord): FolderRefView[] {
    return (record.refs ?? []).map((ref): FolderRefView => {
      const artifact = this.artifacts.get(ref.artifact);
      if (artifact) return { ...ref, state: 'available', title: artifact.title, folderId: this.liveId(artifact.folderId) };
      return { ...ref, state: this.artifacts.trashed(ref.artifact) ? 'trashed' : 'missing' };
    });
  }

  /**
   * A folder's checkpoint with its sources as they resolve now, as {@link refViews} resolves references: each labelled
   * `current`, since no revision is pinned, with its role while it is still one of the folder's references, and whether
   * it changed since the checkpoint was recorded (only an available source with a recorded fingerprint is read).
   */
  checkpointView(record: FolderRecord): FolderCheckpointView | undefined {
    const checkpoint = record.checkpoint;
    if (!checkpoint) return undefined;
    const roles = new Map((record.refs ?? []).map((ref) => [ref.artifact, ref.role]));
    const { contentPrint: recorded, ...rest } = checkpoint;
    return {
      ...rest,
      sources: checkpoint.sources.map((id) => {
        const role = roles.get(id);
        const artifact = this.artifacts.get(id);
        const where = artifact
          ? { state: 'available' as const, title: artifact.title, folderId: this.liveId(artifact.folderId) }
          : { state: this.artifacts.trashed(id) ? ('trashed' as const) : ('missing' as const) };
        const then = artifact ? recorded?.[id] : undefined;
        const now = then && this.contentOf ? this.contentOf(id, false) : null;
        const sinceCheckpoint: FolderCheckpointSince = !then || !now ? 'unknown' : now === then ? 'unchanged' : 'changed';
        return { artifact: id, ...(role ? { role } : {}), ...where, revision: 'current' as const, sinceCheckpoint };
      }),
    };
  }

  /** Tells the pages that something a view shows changed without a write (a new suggestion). */
  touch(): void {
    this.emit('changed');
  }

  /**
   * One folder as lists show it; `all` is every folder and `artifacts` the library's artifacts (read once by a caller
   * that shows many).
   */
  view(record: FolderRecord, all: readonly FolderRecord[] = this.list(), artifacts: readonly FolderArtifactNode[] = this.artifactNodes()): FolderView {
    const byId = byIdOf(all);
    const path: { id: string; name: string }[] = [];
    const seen = new Set<string>([record.id]);
    for (let at = parentIn(byId, record); at !== null && !seen.has(at); ) {
      seen.add(at);
      const parent = byId.get(at)!;
      path.unshift({ id: parent.id, name: parent.name });
      at = parentIn(byId, parent);
    }
    const sharedBy = folderSharedBy(all, record.id);
    const view: FolderView = {
      id: record.id,
      name: record.name,
      parentId: parentIn(byId, record),
      path,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      pinned: !!record.pinnedAt,
      etag: String(record.etag),
      shared: folderShared(all, record.id),
      can: [...LOCAL_CAN],
      ...(record.description ? { description: record.description } : {}),
      ...(record.instructions ? { instructions: record.instructions } : {}),
      home: folderHomeOf(record, artifacts),
      ...(record.refs?.length ? { refs: this.refViews(record) } : {}),
      ...(record.checkpoint ? { checkpoint: this.checkpointView(record) } : {}),
      ...(record.source ? { source: record.source } : {}),
      follow: record.follow ?? 'suggest',
      ...(sharedBy.length ? { sharedBy } : {}),
      ...(record.ended && Object.keys(record.ended).length ? { ended: record.ended } : {}),
    };
    return this.extend ? this.extend(view, record, all, artifacts) : view;
  }

  /** The instructions that apply in a folder: its own, else the nearest folder's above (`null`: none, or no folder). */
  instructionsFor(id: string | null | undefined): AppliedFolderInstructions | null {
    return id ? folderInstructionsOf(this.list(), id) : null;
  }

  /** Every folder as lists show it. */
  views(): FolderView[] {
    const all = this.list();
    const artifacts = this.artifactNodes();
    return all.map((folder) => this.view(folder, all, artifacts));
  }

  /**
   * A new folder named `name` in `parentId` (`null`: the top level), with a description, a source and what it does
   * with the source's new artifacts.
   */
  create(name: unknown, parentId: string | null = null, extra: FolderCreateExtra = {}): FolderRecord {
    const checked = folderName(typeof name === 'string' ? name : '');
    if ('problem' in checked) throw refused(FOLDER_ERRORS.nameInvalid, `A folder name cannot be ${nameProblem(checked.problem)}.`);
    const description = extra.description === undefined || extra.description === null ? '' : descriptionOf(extra.description);
    const follow = extra.follow === undefined ? undefined : followOf(extra.follow);
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    if (parentId !== null && !byId.has(parentId)) throw notFound(`folder ${JSON.stringify(parentId)} to make it in`);
    if (folders.length >= FOLDER_LIMITS.folders) throw refused(FOLDER_ERRORS.limit, `The library holds ${FOLDER_LIMITS.folders} folders, as many as it can.`);
    if (folders.filter((folder) => parentIn(byId, folder) === parentId).length >= FOLDER_LIMITS.children) {
      throw refused(FOLDER_ERRORS.full, `${parentId === null ? 'The top level' : 'That folder'} holds ${FOLDER_LIMITS.children} folders, as many as it can.`);
    }
    if (parentId !== null && folderLevel(folders, parentId) >= FOLDER_LIMITS.depth) {
      throw refused(FOLDER_ERRORS.depthLimit, `Folders go ${FOLDER_LIMITS.depth} levels deep at most.`);
    }
    const now = new Date().toISOString();
    const record: FolderRecord = {
      id: newFolderId(),
      name: checked.name,
      parentId,
      createdAt: now,
      updatedAt: now,
      pinnedAt: null,
      etag: 1,
      ...(description ? { description } : {}),
      ...(extra.source ? { source: extra.source } : {}),
      ...(follow ? { follow } : {}),
    };
    this.write(loaded, [...folders, record]);
    return record;
  }

  /**
   * Renames, pins or unpins a folder, or changes its description, instructions, home page, references, checkpoint or `follow`. A
   * rename and a change of the description, the instructions, the home page, the references or the checkpoint move `updatedAt`; pinning and `follow` do not (they are not changes of what the
   * folder shows, and the order by time stays put). Nothing to change answers the folder as it is, unwritten.
   */
  update(id: string, change: FolderChange, etag?: unknown): FolderRecord {
    const loaded = this.load();
    const record = loaded.folders.find((folder) => folder.id === id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    let name: string | undefined;
    if (change.name !== undefined) {
      const checked = folderName(typeof change.name === 'string' ? change.name : '');
      if ('problem' in checked) throw refused(FOLDER_ERRORS.nameInvalid, `A folder name cannot be ${nameProblem(checked.problem)}.`);
      name = checked.name;
    }
    const description = change.description === undefined ? undefined : change.description === null ? '' : descriptionOf(change.description);
    const instructions = change.instructions === undefined ? undefined : change.instructions === null ? '' : instructionsOf(change.instructions);
    let home: string | null | undefined;
    if (change.home === null) home = null;
    else if (change.home !== undefined) {
      const artifact = artifactIdOf(change.home) ?? '';
      if (!isFolderHome(id, artifact, this.artifactNodes())) {
        throw refused(FOLDER_ERRORS.homeInvalid, `${JSON.stringify(change.home)} is not an artifact directly in the folder: only one of those can be its home page.`);
      }
      home = artifact;
    }
    const follow = change.follow === undefined ? undefined : followOf(change.follow);
    const now = new Date().toISOString();
    const refs = change.refs === undefined ? undefined : refsOf(change.refs, record.refs ?? [], (artifact) => !!this.artifacts.get(artifact), now);
    const contentNow = (artifact: string): string | null => (this.contentOf && this.artifacts.get(artifact) ? this.contentOf(artifact, true) : null);
    const checkpoint = change.checkpoint === undefined ? undefined : checkpointOf(change.checkpoint, refs ?? record.refs ?? [], now, contentNow);
    if (stale(record, etag)) throw staleError(record);
    const renamed = name !== undefined && name !== record.name;
    const pin = typeof change.pinned === 'boolean' && change.pinned !== !!record.pinnedAt ? change.pinned : undefined;
    const described = description !== undefined && description !== (record.description ?? '');
    const instructed = instructions !== undefined && instructions !== (record.instructions ?? '');
    const homed = home !== undefined && home !== (record.home ?? null);
    const followed = follow !== undefined && follow !== (record.follow ?? 'suggest');
    const referenced = refs !== undefined && !sameRefs(refs, record.refs ?? []);
    const checkpointed = checkpoint !== undefined && !sameCheckpoint(checkpoint, record.checkpoint);
    if (!renamed && pin === undefined && !described && !instructed && !homed && !followed && !referenced && !checkpointed) return record;
    const next: FolderRecord = {
      ...record,
      ...(renamed ? { name: name! } : {}),
      ...(renamed || described || instructed || homed || referenced || checkpointed ? { updatedAt: now } : {}),
      ...(pin !== undefined ? { pinnedAt: pin ? now : null } : {}),
      ...(followed ? { follow } : {}),
      etag: record.etag + 1,
    };
    if (described) {
      if (description) next.description = description;
      else delete next.description;
    }
    if (instructed) {
      if (instructions) next.instructions = instructions;
      else delete next.instructions;
    }
    if (homed) {
      if (home) next.home = home;
      else delete next.home;
    }
    if (referenced) {
      if (refs!.length) next.refs = refs;
      else delete next.refs;
    }
    if (checkpointed) {
      if (checkpoint) next.checkpoint = checkpoint;
      else delete next.checkpoint;
    }
    this.write(loaded, loaded.folders.map((folder) => (folder.id === id ? next : folder)));
    return next;
  }

  /**
   * Changes a folder's record as sharing keeps it (its shares, what ended, what was passed over): `change` gets a copy
   * and returns `false` to write nothing. Read again first, so a send that ran meanwhile is not undone. `null` when the
   * folder is gone.
   */
  patch(id: string, change: (record: FolderRecord) => boolean | void): FolderRecord | null {
    const loaded = this.load();
    const record = loaded.folders.find((folder) => folder.id === id);
    if (!record) return null;
    const next: FolderRecord = structuredClone(record) as FolderRecord;
    if (change(next) === false) return record;
    for (const key of ['shares', 'ended'] as const) if (next[key] && !Object.keys(next[key]!).length) delete next[key];
    if (next.dismissed && !next.dismissed.length) delete next.dismissed;
    next.etag = record.etag + 1;
    this.write(loaded, loaded.folders.map((folder) => (folder.id === id ? next : folder)));
    return next;
  }

  /**
   * Deletes a folder. Without `contents`, only one that holds no folder and no artifact (the trash aside); with
   * `'up'`, its folders and artifacts go to its parent (or the top level) first. Artifacts in the trash that name it
   * are left as they are: put back, they come to the top level.
   */
  remove(id: string, options: { etag?: unknown; contents?: unknown } = {}): DeleteFolderResult {
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    const record = byId.get(id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    if (stale(record, options.etag)) throw staleError(record);
    if (folderSharedWithin(folders, id)) {
      const own = Object.keys(record.shares ?? {});
      throw refused(
        FOLDER_ERRORS.shared,
        own.length ? `The folder is shared on ${own.join(', ')}: stop sharing it first.` : 'A folder inside it is shared: stop sharing that one first.',
        own.length ? `open-artifacts folder share ${id} --stop --site ${own[0]}` : undefined,
      );
    }
    const parent = parentIn(byId, record);
    const children = folders.filter((folder) => folder.id !== id && parentIn(byId, folder) === id);
    const filed = this.artifacts.list().filter((artifact) => artifact.folderId === id);
    if (options.contents !== 'up') {
      if (children.length || filed.length) {
        throw refused(FOLDER_ERRORS.notEmpty, `The folder holds ${children.length} folder(s) and ${filed.length} artifact(s).`);
      }
    } else if (children.length) {
      // The parent loses this folder and gains its folders.
      const there = folders.filter((folder) => folder.id !== id && parentIn(byId, folder) === parent).length;
      if (there + children.length > FOLDER_LIMITS.children) {
        throw refused(FOLDER_ERRORS.full, `${parent === null ? 'The top level' : 'Its parent'} cannot take ${children.length} more folders (${FOLDER_LIMITS.children} at most).`);
      }
    }
    const now = new Date().toISOString();
    const moved = new Set(children.map((folder) => folder.id));
    const next = folders
      .filter((folder) => folder.id !== id)
      .map((folder) => (moved.has(folder.id) ? { ...folder, parentId: parent, updatedAt: now, etag: folder.etag + 1 } : folder));
    // Artifacts first: stopped half way, the folder is still there and holds less, rather than gone with artifacts
    // naming it (which would put them at the top level). Filing is not a change of their content: their time stays.
    for (const artifact of filed) this.artifacts.update(artifact.id, { folderId: parent, updatedAt: artifact.updatedAt });
    this.write(loaded, next);
    return { moved: { artifacts: filed.length, folders: children.length } };
  }

  /**
   * Moves a folder into another (`to`; `null`: the top level). With `from`, refused when its parent now is another.
   * `moved` is false when it was there already (nothing written).
   */
  move(id: string, to: string | null, from?: string | null): { folder: FolderRecord; moved: boolean } {
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    const record = byId.get(id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    if (to !== null && !byId.has(to)) throw notFound(`folder ${JSON.stringify(to)} to move it to`);
    const now = parentIn(byId, record);
    if (from !== undefined && from !== now) throw movedElsewhere(now);
    const refusal = moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id }, to);
    if (refusal === 'here') return { folder: record, moved: false };
    if (refusal) throw refused(MOVE_REFUSAL_ERRORS[refusal], moveMessage(refusal));
    const next: FolderRecord = { ...record, parentId: to, updatedAt: new Date().toISOString(), etag: record.etag + 1 };
    this.write(loaded, folders.map((folder) => (folder.id === id ? next : folder)));
    return { folder: next, moved: true };
  }

  /**
   * Files an artifact in a folder (`to`; `null`: the top level). With `from`, refused when it is now in another. Only
   * its `folderId` changes: its `updatedAt` is its content's time. `moved` is false when it was there already.
   */
  moveArtifact(urlOrId: unknown, to: string | null, from?: string | null): { artifact: ArtifactRecord; moved: boolean } {
    const artifactId = artifactIdOf(urlOrId);
    const artifact = artifactId && ARTIFACT_ID.test(artifactId) ? this.artifacts.get(artifactId) : null;
    if (!artifact) throw notFound(`artifact ${JSON.stringify(urlOrId)}`);
    const { folders } = this.load();
    const byId = byIdOf(folders);
    if (to !== null && !byId.has(to)) throw notFound(`folder ${JSON.stringify(to)} to move it to`);
    const now = artifact.folderId && byId.has(artifact.folderId) ? artifact.folderId : null;
    if (from !== undefined && from !== now) throw movedElsewhere(now);
    const refusal = moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: now }, to);
    if (refusal === 'here') return { artifact, moved: false };
    if (refusal) throw refused(MOVE_REFUSAL_ERRORS[refusal], moveMessage(refusal));
    return { artifact: this.artifacts.update(artifact.id, { folderId: to, updatedAt: artifact.updatedAt }), moved: true };
  }
}

function nameProblem(problem: string): string {
  if (problem === 'empty') return 'empty';
  if (problem === 'too_long') return `longer than ${FOLDER_LIMITS.name} characters`;
  return 'made with control or invisible characters';
}

function staleError(record: FolderRecord): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.stale, 'The folder changed since it was read: read it again.', { status: 409, current: { etag: String(record.etag) } });
}

function movedElsewhere(now: string | null): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.movedElsewhere, `It is not where the request says: it is ${now === null ? 'at the top level' : `in ${now}`} now.`, {
    status: 409,
    current: { folderId: now },
  });
}

function moveMessage(refusal: string): string {
  switch (refusal) {
    case 'self':
    case 'inside':
      return 'A folder cannot go into itself or a folder inside it.';
    case 'too_deep':
      return `Folders go ${FOLDER_LIMITS.depth} levels deep at most.`;
    case 'full':
      return `That folder holds ${FOLDER_LIMITS.children} folders, as many as it can.`;
    default:
      return 'That folder does not take it.';
  }
}
