/**
 * The artifact library: one record per artifact in
 * `<open-artifacts home>/artifacts/<id>.json` (protocol `ArtifactRecord`), and a
 * `.artifact.json` marker in each artifact folder.
 */

import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  ARTIFACT_ID,
  OpenArtifactsError,
  artifactIdOf,
  sessionKey,
  type ArtifactMarker,
  type ArtifactRecord,
  type SessionRef,
} from '@openartifactsai/protocol';
import { ensureDir, files, homeRootProblem, readJson, writeJson } from './paths.ts';
import { WorkspaceDirectory, type WorkspaceDirectoryIdentity } from '@openartifactsai/protocol/workspace-files';

/** The part of a new id after its prefix: base36 time + 16 random hex digits. */
export function newIdSuffix(): string {
  const time = Date.now().toString(36).padStart(9, '0');
  return `${time}${randomBytes(8).toString('hex')}`;
}

/** A new artifact id: `art_` + {@link newIdSuffix}. */
export function newArtifactId(): string {
  return `art_${newIdSuffix()}`;
}

/** A folder name from a title: lower case, ASCII letters, digits and CJK, dashes between. */
export function slugify(text: unknown): string {
  const slug = String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'artifact';
}

/** The first 12 hex digits of the SHA-1 of the resolved workspace path. */
export function hashWorkspace(workspace: string): string {
  return createHash('sha1').update(resolve(workspace)).digest('hex').slice(0, 12);
}

/** The string form of a Session Ref (protocol `sessionKey` with this platform's hash). */
export function sessionKeyOf(ref: Partial<SessionRef> | null | undefined): string | null {
  return sessionKey(ref, hashWorkspace);
}

/** What {@link ArtifactStore} emits as `changed`: a record, or a removed one. */
export type StoreChange = ArtifactRecord & { removed?: boolean };

/** Most files {@link userEditsAfter} keeps. */
const MAX_USER_EDITS = 200;

/**
 * A record's `userEdits` after people changed `paths` at `at`: entries the
 * agent has seen since are dropped, the newest {@link MAX_USER_EDITS} kept.
 */
export function userEditsAfter(record: ArtifactRecord, paths: string[], at: string): Record<string, string> {
  const seen = record.agentSeenAt ?? '';
  const edits = Object.entries(record.userEdits ?? {}).filter(([, when]) => typeof when === 'string' && when > seen);
  const changed = new Set(paths);
  const merged = [...edits.filter(([path]) => !changed.has(path)), ...paths.map((path): [string, string] => [path, at])];
  merged.sort((a, b) => b[1].localeCompare(a[1]));
  return Object.fromEntries(merged.slice(0, MAX_USER_EDITS));
}

/** The files people changed since the agent last read or wrote the artifact, newest first. */
export function changedFiles(record: ArtifactRecord): string[] {
  const seen = record.agentSeenAt ?? '';
  return Object.entries(record.userEdits ?? {})
    .filter(([, when]) => typeof when === 'string' && when > seen)
    .sort((a, b) => b[1].localeCompare(a[1]))
    .map(([path]) => path);
}

/** Fields of a new record. */
export interface CreateRecord {
  root: string;
  workspaceDirectory?: WorkspaceDirectoryIdentity;
  type: string;
  typeSource?: string | null;
  typeRelease?: string | null;
  /** The `uid` of the type it is made with ({@link ArtifactRecord.typeUid}); also in `.artifact.json`. */
  typeUid?: string | null;
  /** Where that type came from, for `.artifact.json` (`builtin`, `local`, or an installed type's address). */
  typeFrom?: string | null;
  owner?: SessionRef | null;
  /** The project it is made or adopted for ({@link ArtifactRecord.project}). */
  project?: string | null;
  title?: string;
  /** A page artifact's declared capabilities ({@link ArtifactRecord.capabilities}). */
  capabilities?: Record<string, unknown> | null;
  /** The library folder to file it in ({@link ArtifactRecord.folderId}); the caller checks it is there. */
  folderId?: string | null;
  /**
   * The id to give it, instead of a new one: an artifact copied from a site keeps its id there (the Link's offline
   * copy, `link.ts`). Refused (`conflict`) when the library has that id, listed or in the trash.
   */
  id?: string;
}

/** The records of every artifact. Emits `changed` after each write. */
/**
 * What {@link ArtifactStore} emits as `owner`: the record as it is now, and the session that owned it before (`null`:
 * no session did). Emitted by every change of a record's owner session, whoever made it.
 */
export type OwnerChange = [record: ArtifactRecord, from: SessionRef | null];

export class ArtifactStore extends EventEmitter<{ changed: [StoreChange]; owner: OwnerChange }> {
  private readonly enforceWorkspaceDirectories: boolean;

  constructor(enforceWorkspaceDirectories = false) {
    super();
    this.enforceWorkspaceDirectories = enforceWorkspaceDirectories;
    ensureDir(files.artifacts());
  }

  /** The record file of an id. */
  fileOf(id: string): string {
    return join(files.artifacts(), `${id}.json`);
  }

  /** The record of an id, or `null`. */
  get(id: string | null | undefined): ArtifactRecord | null {
    if (!id || !ARTIFACT_ID.test(id)) return null;
    return readJson<ArtifactRecord | null>(this.fileOf(id), null);
  }

  /** The record of a url or id; throws `not_found`. */
  require(urlOrId: unknown): ArtifactRecord {
    const id = artifactIdOf(urlOrId);
    const record = id ? this.get(id) : null;
    if (!record) {
      throw new OpenArtifactsError('not_found', `No artifact ${JSON.stringify(urlOrId)}.`, {
        fix: 'Use the url Artifact returned when it was made (open-artifacts://artifact/<id>).',
      });
    }
    return record;
  }

  /** Every record, pinned first, then the most recently updated. */
  list(): ArtifactRecord[] {
    let names: string[];
    try {
      names = readdirSync(files.artifacts());
    } catch {
      return [];
    }
    const out: ArtifactRecord[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const record = readJson<ArtifactRecord | null>(join(files.artifacts(), name), null);
      if (record?.id) out.push(record);
    }
    return out.sort(
      (a, b) => (b.pinnedAt ?? '').localeCompare(a.pinnedAt ?? '') || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
    );
  }

  /** The record whose folder is `root`, or `null`. */
  byRoot(root: string): ArtifactRecord | null {
    const wanted = resolve(root);
    return this.list().find((a) => resolve(a.root) === wanted) ?? null;
  }

  /** Writes a record and emits `changed`. */
  save(record: ArtifactRecord): ArtifactRecord {
    writeJson(this.fileOf(record.id), record);
    this.emit('changed', record);
    return record;
  }

  /** Makes a new record, its folder and the folder's `.artifact.json` marker. */
  create(fields: CreateRecord): ArtifactRecord {
    const now = new Date().toISOString();
    const owner = fields.owner ?? null;
    const identity = fields.workspaceDirectory;
    if (this.enforceWorkspaceDirectories && !identity) throw new OpenArtifactsError('not_granted', 'An authorized workspace is required.');
    const workspace = identity ? new WorkspaceDirectory(identity.root, identity) : undefined;
    const homeProblem = homeRootProblem(workspace?.resolve(fields.root) ?? resolve(fields.root));
    if (homeProblem) throw new OpenArtifactsError('invalid_argument', homeProblem);
    if (fields.id !== undefined) {
      if (!ARTIFACT_ID.test(fields.id)) throw new OpenArtifactsError('invalid_argument', `${JSON.stringify(fields.id)} is not an artifact id.`);
      if (this.get(fields.id) || this.trashed(fields.id)) throw new OpenArtifactsError('conflict', `The library has ${fields.id} already.`);
    }
    const record: ArtifactRecord = {
      id: fields.id ?? newArtifactId(),
      root: workspace?.resolve(fields.root) ?? resolve(fields.root),
      ...(identity ? { workspaceDirectory: identity } : {}),
      ...(fields.project ? { project: resolve(fields.project) } : {}),
      type: fields.type,
      typeSource: fields.typeSource ?? null,
      typeRelease: fields.typeRelease ?? null,
      owner,
      createdBy: owner ? { harness: owner.harness, session: owner.session } : null,
      title: fields.title || 'Untitled',
      createdAt: now,
      updatedAt: now,
      pinnedAt: null,
      openedAt: null,
      agentSeenAt: now,
      lastUserEditAt: null,
      ...(fields.typeUid ? { typeUid: fields.typeUid } : {}),
      ...(fields.capabilities ? { capabilities: fields.capabilities } : {}),
      ...(fields.folderId ? { folderId: fields.folderId } : {}),
    };
    ensureDir(record.root);
    const marker: ArtifactMarker = {
      type: record.type,
      id: record.id,
      release: record.typeRelease,
      ...(fields.typeUid ? { typeUid: fields.typeUid } : {}),
      ...(fields.typeUid && fields.typeFrom ? { typeSource: fields.typeFrom } : {}),
      ...(fields.capabilities ? { capabilities: fields.capabilities } : {}),
    };
    if (workspace) new WorkspaceDirectory(workspace.resolve(record.root)).writeJson('.artifact.json', marker);
    else writeJson(join(record.root, '.artifact.json'), marker);
    return this.save(record);
  }

  /**
   * Sets a page artifact's declared capabilities, in its record and in its folder's `.artifact.json` (what frame-host
   * reads); `null` clears them. The marker's other fields stay as they are.
   */
  setCapabilities(id: string, capabilities: Record<string, unknown> | null): ArtifactRecord {
    const record = this.get(id);
    if (!record) throw new OpenArtifactsError('not_found', `No artifact ${id}.`);
    const folder = new WorkspaceDirectory(this.authorizedRoot(record));
    const marker = folder.readJson<Record<string, unknown> | null>('.artifact.json', null) ?? { type: record.type, id: record.id, release: record.typeRelease };
    const { capabilities: _old, ...rest } = marker;
    folder.writeJson('.artifact.json', capabilities ? { ...rest, capabilities } : rest);
    const { capabilities: _was, ...kept } = record;
    return this.save({ ...kept, ...(capabilities ? { capabilities } : {}), updatedAt: new Date().toISOString() });
  }

  /**
   * The real folder of an artifact. One made in a workspace-confined daemon ({@link ArtifactRecord.workspaceDirectory})
   * resolves inside the workspace it was made in, and fails `not_granted` when that folder was moved, replaced or now
   * leads outside it; in a confined daemon, an artifact with no workspace fails too.
   */
  authorizedRoot(record: ArtifactRecord): string {
    const identity = record.workspaceDirectory;
    if (!identity) {
      if (this.enforceWorkspaceDirectories) throw new OpenArtifactsError('not_granted', 'This artifact needs an authorized workspace.');
      return record.root;
    }
    return new WorkspaceDirectory(identity.root, identity).resolve(record.root);
  }

  /** Merges `patch` into a record; `updatedAt` moves unless the patch sets it. */
  update(id: string, patch: Partial<ArtifactRecord>): ArtifactRecord {
    const record = this.get(id);
    if (!record) throw new OpenArtifactsError('not_found', `No artifact ${id}.`);
    if (patch.root && patch.root !== record.root) {
      const homeProblem = homeRootProblem(patch.root);
      if (homeProblem) throw new OpenArtifactsError('invalid_argument', homeProblem);
    }
    const next = this.save({ ...record, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() });
    // Said here, the one place an owner changes, so nothing that follows an artifact depends on each caller saying it.
    if (sessionKeyOf(next.owner) !== sessionKeyOf(record.owner)) this.emit('owner', next, record.owner ?? null);
    return next;
  }

  /** Puts back a record {@link remove} took out of the list (Undo). */
  restore(id: string | null | undefined): ArtifactRecord | null {
    if (!id || !ARTIFACT_ID.test(id)) return null;
    const from = join(files.trash(), `${id}.json`);
    if (!existsSync(from)) return null;
    renameSync(from, this.fileOf(id));
    const record = this.get(id);
    if (record) this.emit('changed', record);
    return record;
  }

  /** A record in the trash (taken out of the list by {@link remove}), or `null`. */
  trashed(id: string | null | undefined): ArtifactRecord | null {
    if (!id || !ARTIFACT_ID.test(id)) return null;
    return readJson<ArtifactRecord | null>(join(files.trash(), `${id}.json`), null);
  }

  /** Every record in the trash ({@link remove}), in no order. */
  listTrashed(): ArtifactRecord[] {
    let names: string[];
    try {
      names = readdirSync(files.trash());
    } catch {
      return [];
    }
    const out: ArtifactRecord[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const record = readJson<ArtifactRecord | null>(join(files.trash(), name), null);
      if (record?.id) out.push(record);
    }
    return out;
  }

  /** Merges `patch` into a record in the trash (its share ended meanwhile); nothing is emitted, it is in no list. */
  updateTrashed(id: string, patch: Partial<ArtifactRecord>): ArtifactRecord | null {
    const record = this.trashed(id);
    if (!record) return null;
    const next = { ...record, ...patch };
    writeJson(join(files.trash(), `${id}.json`), next);
    return next;
  }

  /** Forgets a record (to the trash); the folder stays where it is, it is the person's. */
  remove(id: string): boolean {
    const record = this.get(id);
    if (!record) return false;
    const trash = ensureDir(files.trash());
    renameSync(this.fileOf(id), join(trash, `${id}.json`));
    this.emit('changed', { ...record, removed: true });
    return true;
  }
}
