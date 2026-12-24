/**
 * Taking changes made elsewhere (the agent, another tab) into the files store.
 *
 * One call takes one group of changes, as the host announced them together
 * (the agent writing `tokens.json` and `design-system.json` in one go):
 *
 * 1. Each changed file this tab has read is read again, all of them at once.
 * 2. Then, in one synchronous pass, every file of the group is recorded, so
 *    no save, view or other change ever sees half of the group (the new index
 *    beside the old tokens, generated files built from that mix).
 *
 * The decisions are made in step 2, from the store as it is then:
 * - whether the viewer has unsaved changes to the file (they may have typed
 *   while the read was on its way: their text is kept, merged or flagged,
 *   never replaced by the server's);
 * - whether the read is still the newest word on the file: a later group that
 *   read the same file, or a save answered meanwhile, holds a newer state, and
 *   this read (which may have returned the older text) is dropped.
 */

import { dirtyPaths, fromDisk, type AckFile, type Conflict, type FilesState, type ListedFile } from '../state/files.ts';
import { autoMerge } from './merge.ts';

/** The store, as the remote changes use it. */
export interface RemoteStore {
  getState(): FilesState;
  setState(partial: Partial<FilesState>): void;
}

export interface RemoteChangesOptions {
  store: RemoteStore;
  /** Reads a file (artifact path). */
  read(path: string): Promise<string>;
  /** Project path of an artifact path (`null`: outside the project). */
  projectPath(path: string): string | null;
  /** Files the page writes itself: regenerated, never a conflict. */
  isGenerated(path: string): boolean;
  /** Files read at load (read again when they change, even when not open). */
  isEager(path: string): boolean;
  /** Both sides changed `path` in different parts and both were kept. */
  merged?(path: string): void;
  /**
   * The store shows something else than the current files (a version of the
   * history): changes are not taken now but handed to {@link hold}.
   */
  paused?(): boolean;
  hold?(changes: Record<string, string | null>): void;
}

/** Applies one group of changes (artifact path → new hash, `null`: deleted). */
export type ApplyRemoteChanges = (changes: Record<string, string | null>, options?: { force?: boolean }) => Promise<void>;

interface Planned {
  path: string;
  project: string;
  hash: string | null;
  /** The hash this tab held when the change came in. */
  before: string | undefined;
  /** Marks the newest group for this file. */
  token: number;
  read: Promise<string | undefined> | null;
}

/** Creates the function that takes remote changes into `store`. */
export function createRemoteChanges(options: RemoteChangesOptions): ApplyRemoteChanges {
  const { store } = options;
  let next = 0;
  /** The newest group that took up each file. */
  const newest = new Map<string, number>();

  return async (changes, { force = false } = {}) => {
    const plan: Planned[] = [];
    const start = store.getState();
    for (const [path, hash] of Object.entries(changes)) {
      const project = options.projectPath(path);
      if (!project || project.startsWith('_blobs/')) continue;
      const before = start.listing[project]?.hash;
      if (!force && before === hash) {
        // Back to the file held: a read still on its way for it is outdated (#345).
        newest.delete(project);
        continue;
      }
      const token = ++next;
      newest.set(project, token);
      // Files nobody has opened only need their new hash.
      const loaded = project in start.server || options.isEager(project);
      const read = hash !== null && loaded ? options.read(path).then((text) => text, () => undefined) : null;
      plan.push({ path, project, hash, before, token, read });
    }
    if (!plan.length) return;
    const texts = await Promise.all(plan.map((entry) => entry.read));
    if (options.paused?.()) {
      // A version was opened during the reads: the changes wait until it closes.
      const waiting = plan.filter((entry) => newest.get(entry.project) === entry.token);
      for (const entry of waiting) newest.delete(entry.project);
      if (waiting.length) options.hold?.(Object.fromEntries(waiting.map((entry) => [entry.path, entry.hash])));
      return;
    }

    // From here to the end, nothing else runs, and the store is updated once: the group lands at once.
    const state = store.getState();
    const dirtyNow = new Set(dirtyPaths(state));
    const ack: Record<string, AckFile> = {};
    const mergedTexts: Record<string, string> = {};
    const conflicts: Conflict[] = [];
    plan.forEach((entry, i) => {
      const { project, hash, before, token } = entry;
      if (newest.get(project) !== token) return;
      newest.delete(project);
      // A save's answer or another change recorded meanwhile is newer than this read.
      if (state.listing[project]?.hash !== before) return;
      // Decided now: the viewer may have typed while the read was on its way.
      const dirty = !options.isGenerated(project) && dirtyNow.has(project);

      if (hash === null) {
        if (dirty && state.texts[project] !== null) conflicts.push({ path: project, mine: state.texts[project] ?? null, theirs: null, theirsHash: null });
        else ack[project] = { hash: null };
        return;
      }
      if (!entry.read) {
        ack[project] = { hash };
        return;
      }
      const text = texts[i] ?? undefined;
      // Unreadable now: the file keeps its old hash, so the next save of it meets the conflict and reads again.
      if (text === undefined) return;
      const mine = state.texts[project];
      if (!dirty || options.isGenerated(project) || (typeof mine === 'string' && fromDisk(project, text) === mine)) {
        ack[project] = { text, hash, adopt: !dirty || options.isGenerated(project) };
        return;
      }
      // Both sides changed it: merge when they changed different parts.
      if (typeof mine === 'string' && project in state.server) {
        const merged = autoMerge(project, fromDisk(project, state.server[project]!), mine, fromDisk(project, text));
        if (merged !== null) {
          ack[project] = { text, hash };
          mergedTexts[project] = merged;
          return;
        }
      }
      conflicts.push({ path: project, mine: mine ?? null, theirs: text, theirsHash: hash });
    });
    if (Object.keys(ack).length) state.acknowledge(ack);
    if (Object.keys(mergedTexts).length || conflicts.length) {
      const after = store.getState();
      const paths = new Set(conflicts.map((c) => c.path));
      store.setState({
        texts: { ...after.texts, ...mergedTexts },
        conflicts: conflicts.length ? [...after.conflicts.filter((c) => !paths.has(c.path)), ...conflicts] : after.conflicts,
      });
    }
    for (const path of Object.keys(mergedTexts)) options.merged?.(path);
  };
}

/**
 * What changed while the change stream was down: every project file whose
 * hash in `listing` (the host's, artifact paths) differs from the one this
 * tab holds, and every file this tab holds that the host no longer lists.
 */
export function listingChanges(
  listing: Record<string, { sha256: string }>,
  held: Record<string, ListedFile>,
  projectPath: (path: string) => string | null,
  artifactPath: (path: string) => string,
): Record<string, string | null> {
  const changes: Record<string, string | null> = {};
  const seen = new Set<string>();
  for (const [path, entry] of Object.entries(listing)) {
    const project = projectPath(path);
    if (!project || project.startsWith('_blobs/')) continue;
    seen.add(project);
    if (held[project]?.hash !== entry.sha256) changes[path] = entry.sha256;
  }
  for (const project of Object.keys(held)) if (!seen.has(project)) changes[artifactPath(project)] = null;
  return changes;
}
