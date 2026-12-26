/**
 * Loading, autosave, generated files and changes made elsewhere.
 *
 * - Load: the listing, then the text files every view needs (index, tokens,
 *   READMEs, previews, type declarations, the manifest), a limited number
 *   at a time, each tried again while the server fails or the connection
 *   drops. Everything else (component sources, libraries, archived files) is
 *   read when opened. Generated reference cards use the listed hash on save;
 *   they are read only when opened, not before the cover.
 * - Save: shortly after a change, one batch with only the paths that differ
 *   from the server, each guarded by `ifMatch`, plus the generated files
 *   (`tokens.css`, `manifest.json`, `api/**`, the README's usage block) when
 *   they are out of date. The index records the change (`lastChange`).
 * - Conflicts: a generated file is simply regenerated; the index is merged
 *   key by key; any other file both sides changed raises the conflict bar
 *   and is not written until the viewer chooses.
 * - Remote changes: the changed files of one announcement are read together
 *   and recorded at once (`lib/remote-changes.ts`); a file with unsaved local
 *   changes, even ones typed while it was being read, is merged or handled
 *   like a conflict, and a read overtaken by a newer one is dropped. When the
 *   change stream starts again after it was down, the listing is compared with
 *   what this tab holds and the difference is taken the same way.
 * - Generated files are built from the files as the save leaves them: a file
 *   in the conflict bar counts with the server's text (`lib/saved-view.ts`).
 */

import { editingModeOf, fileRole, generateSystemFiles, isGeneratedPath } from '@openartifactsai/design-system-core';
import { isArtifactError, type ConflictPath, type PublishBatch } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { dirtyPaths, fromDisk, isDirty, toDisk, useFiles, type AckFile, type FilesState, type ListedFile } from '../state/files.ts';
import { deriveModel } from '../state/model.ts';
import { startRecovery } from './recovery.ts';
import { keepMine as keepMineIn, saveMineAsCopy as saveMineAsCopyIn, takeTheirs, type ConflictEffects } from '../lib/conflict-choices.ts';
import { createFileReader } from '../lib/read-retry.ts';
import { createRemoteChanges, listingChanges } from '../lib/remote-changes.ts';
import { savedView } from '../lib/saved-view.ts';
import { readListedText } from '../lib/listed-text.ts';
import { artifactPath, projectPath, session } from './session.ts';

/** Delay between the last change and the save, ms. */
const SAVE_DELAY = 700;
/** Conflict retries per save. */
const MAX_RETRIES = 4;
const INDEX = 'design-system.json';

let timer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<void> | null = null;
let offlineDelay = 2_000;

/** Files the page writes itself; agents never do. Other files under `api/` are a person's. */
export function isGenerated(path: string): boolean {
  return isGeneratedPath(path);
}

/** Text files read at load. */
function isEager(path: string): boolean {
  // Keep the original load path on origins that lack Web Crypto (e.g. plain HTTP on a LAN).
  if (path.startsWith('api/')) return !globalThis.crypto?.subtle;
  if (/^assets\/[^/]+\/README\.md$/i.test(path)) return true;
  return ['index', 'tokens', 'tokens-css', 'manifest', 'readme', 'section', 'bundle', 'types', 'component-preview', 'component-readme', 'component-types'].includes(
    fileRole(path),
  );
}

/** Files the page can show and edit as text. */
export function isTextPath(path: string): boolean {
  return /\.(md|mdx|json|html?|css|js|mjs|ts|tsx|jsx|txt|svg|xml|csv|ya?ml)$/i.test(path);
}

/** Loads the project. */
export async function loadSystem(): Promise<void> {
  const { artifact, canEdit } = session();
  const store = useFiles.getState();
  try {
    const [title, raw] = await Promise.all([artifact.title(), artifact.list()]);
    const listing: Record<string, ListedFile> = {};
    for (const [path, entry] of Object.entries(raw)) {
      const project = projectPath(path);
      if (project && !project.startsWith('_blobs/')) listing[project] = { hash: entry.sha256, size: entry.size };
    }
    const server: Record<string, string> = {};
    const read = createFileReader({ transient: (error) => isArtifactError(error, 'unavailable') });
    await Promise.all(
      Object.keys(listing)
        .filter(isEager)
        .map(async (path) => {
          server[path] = await read(() => artifact.readText(artifactPath(path)));
        }),
    );
    const mode = editingModeOf(server[INDEX]);
    store.load({ title, readOnly: !canEdit || mode !== null, listing, server });
    useFiles.setState({ readOnlyReason: canEdit ? mode : null });
    await startRecovery();
  } catch (error) {
    store.fail(error instanceof Error ? error.message : String(error));
    return;
  }
  artifact.onChange((event) => void (event.resync ? catchUp() : applyRemote(event.changes)));
  useFiles.subscribe((state, previous) => {
    if (state.texts !== previous.texts) schedule();
  });
  window.addEventListener('beforeunload', (event) => {
    if (isDirty(useFiles.getState())) {
      void flush();
      event.preventDefault();
    }
  });
  // Bring generated files up to date with what the agent wrote.
  schedule(0);
}

/** Reads a file that was not loaded yet. */
export async function ensureLoaded(path: string): Promise<void> {
  const state = useFiles.getState();
  if (path in state.server || state.reading[path] || !(path in state.listing) || !isTextPath(path)) return;
  state.setReading(path, true);
  try {
    const { preview } = state;
    const { history, artifact } = session();
    const snapshot = () => {
      const current = useFiles.getState();
      return { scope: current.preview, hash: current.listing[path]?.hash, loaded: path in current.server };
    };
    await readListedText(snapshot,
      () => preview !== null && history ? history.read(preview, artifactPath(path)) : artifact.readText(artifactPath(path)),
      (result) => useFiles.getState().acknowledge({ [path]: result }),
    );
  } catch (error) {
    toast.add({ title: `Could not read ${path}`, description: error instanceof Error ? error.message : String(error), type: 'error' });
  } finally {
    useFiles.getState().setReading(path, false);
  }
}

/** Schedules a save. */
export function schedule(delay = SAVE_DELAY): void {
  const state = useFiles.getState();
  if (state.readOnly || !canEditNow()) return;
  if (isDirty(state)) state.setSave(state.save === 'offline' ? 'offline' : 'dirty');
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, delay);
}

/** What a save sent, to tell afterwards whether the working copy may follow the server. */
type Sent = Record<string, { shown: string | null | undefined; disk: string | null }>;

/** Builds the next batch: the viewer's changes, the index with `lastChange`, then generated files. */
async function collect(): Promise<{ batch: PublishBatch; sent: Sent }> {
  const state = useFiles.getState();
  const conflicted = new Set(state.conflicts.map((c) => c.path));
  const batch: PublishBatch = {};
  const sent: Sent = {};
  const put = (path: string, disk: string | null): void => {
    batch[artifactPath(path)] = disk === null ? null : { content: disk, ifMatch: state.listing[path]?.hash ?? null };
    sent[path] = { shown: state.texts[path], disk };
  };

  const changed = dirtyPaths(state).filter((path) => !conflicted.has(path) && !isGenerated(path));
  for (const path of changed) {
    const text = state.texts[path];
    put(path, text === null || text === undefined ? null : toDisk(path, text, state.server[path]));
  }

  // The index records who changed what, when the viewer changed anything.
  let indexText = state.texts[INDEX] ?? undefined;
  if (changed.length && indexText !== undefined && !conflicted.has(INDEX)) {
    try {
      const index = JSON.parse(indexText) as Record<string, unknown>;
      index.lastChange = { by: session().viewer.name, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), via: 'page' };
      indexText = `${JSON.stringify(index, null, 2)}\n`;
      put(INDEX, indexText);
    } catch {
      // An index that does not parse is written as the viewer left it.
    }
  }

  const generated = Object.entries(generatedFiles(conflicted.has(INDEX) ? undefined : indexText, conflicted)).filter(([path]) => !conflicted.has(path));
  const differs = await Promise.all(generated.map(async ([path, text]) => {
    if (text === null) return path in state.listing;
    const disk = state.server[path];
    if (disk !== undefined) return text !== disk;
    const hash = state.listing[path]?.hash;
    if (!path.startsWith('api/') || !hash || !globalThis.crypto?.subtle) return true;
    // A reference card can be unchanged even though it has not been opened yet.
    // Compare the UTF-8 bytes locally instead of downloading it or publishing a no-op.
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('') !== hash;
  }));
  for (const [i, [path, text]] of generated.entries()) if (differs[i]) put(path, text);
  return { batch, sent };
}

/** The generated files as they should be once the batch lands (`null`: remove). */
function generatedFiles(indexText: string | undefined, conflicted: ReadonlySet<string>): Record<string, string | null> {
  const state = useFiles.getState();
  // Files left in the conflict bar are not written: the generated files describe the server's version of them.
  const model = deriveModel({ ...state, texts: savedView(state, conflicted) });
  if (model.empty || model.indexError) return {};
  const files = new Map(model.files);
  if (indexText !== undefined) files.set(INDEX, indexText);
  // The previous manifest's islands are read from disk, not the working copy.
  const disk = state.server['manifest.json'];
  if (disk !== undefined) files.set('manifest.json', disk);
  // The listing names cards never loaded, with their hashes, so cards of components that are gone are removed too
  // when the last manifest recorded them as written and they are unchanged (other files under api/ stay, and
  // api/tokens.md stays while tokens.json does not parse).
  const hashes = Object.fromEntries(Object.entries(state.listing).map(([path, file]) => [path, file.hash]));
  const out = generateSystemFiles({ files, fallbackTitle: state.title, listed: Object.keys(state.listing), hashes });
  // The README is rewritten only once its text is here.
  if (model.readme && typeof state.texts[model.readme.path] !== 'string') delete out[model.readme.path];
  return out;
}

/**
 * Sessions whose edit access the host took away while the page was open
 * (a save refused as `not_writer`). The session still says it could edit
 * when it started, so this is what keeps the page read-only from then on.
 */
const revoked = new WeakSet<object>();

/** Whether this page may still edit: it could when it opened, and no save was refused since. */
export function canEditNow(): boolean {
  const current = session();
  return current.canEdit && !revoked.has(current);
}

/** The Save now that is waiting or running: more clicks meanwhile join it. */
let manual: Promise<void> | null = null;

/**
 * Saves at once (the Shell's Save now, its retry after a failed save): the
 * waiting timer and the offline back-off are dropped, and the next failure
 * starts backing off from the beginning again. A save already on its way is
 * waited for first; clicks made while a Save now waits or runs join it, so
 * they neither queue saves of their own nor restart the back-off again.
 */
export function saveNow(): Promise<void> {
  manual ??= (async () => {
    while (saving) await saving;
    if (timer) clearTimeout(timer);
    timer = null;
    offlineDelay = 2_000;
    await flush();
  })().finally(() => {
    manual = null;
  });
  return manual;
}

/** Saves now (coalescing with a save already running). */
export async function flush(): Promise<void> {
  if (useFiles.getState().readOnly || !canEditNow()) return;
  while (saving) await saving;
  if (useFiles.getState().readOnly || !canEditNow()) return;
  saving = saveBatch().finally(() => { saving = null; });
  await saving;
}

async function saveBatch(): Promise<void> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const { batch, sent } = await collect();
      if (useFiles.getState().readOnly || !canEditNow()) return;
      if (Object.keys(batch).length === 0) {
        forgetDeletedCopies();
        break;
      }
      useFiles.getState().setSave('saving');
      const result = await session().artifact.publish(batch);
      const ack: Record<string, AckFile> = {};
      for (const [path, hash] of Object.entries(result.hashes)) {
        const project = projectPath(path);
        if (!project || !sent[project]) continue;
        const { shown, disk } = sent[project];
        // The working copy follows what we wrote unless the viewer changed it since: then it is kept for the next save.
        const adopt = useFiles.getState().texts[project] === shown;
        ack[project] = disk === null ? { hash: null, adopt, keep: !adopt } : { text: disk, hash: hash ?? '', adopt, keep: !adopt };
      }
      useFiles.getState().acknowledge(ack);
      offlineDelay = 2_000;
      confirmCopies(ack);
      break;
    } catch (error) {
      if (isArtifactError(error, 'conflict') && attempt < MAX_RETRIES) {
        await resolveConflicts(error.paths ?? []);
        continue;
      }
      // A copy deleted while this save was on its way is not news any more.
      forgetDeletedCopies();
      if (isArtifactError(error, 'not_writer')) {
        revoked.add(session());
        useFiles.setState({ readOnly: true, save: 'readonly' });
        // A version opened while this save was on its way holds the working state from before: it is read-only too.
        if (stashed) stashed = { ...stashed, readOnly: true, save: 'readonly' };
        toast.add({ title: 'You can no longer edit this design system', description: 'Your changes since the last save were not saved.' });
        for (const copy of pendingCopies.keys()) {
          toast.add({
            title: 'Your copy was not saved',
            description: `${copy} is not saved and can no longer be saved here: you can no longer edit this design system. Its text is still open on this page; copy what you need from it.`,
            type: 'error',
          });
        }
        pendingCopies.clear();
        return;
      }
      useFiles.getState().setSave('offline');
      for (const [copy, pending] of pendingCopies) {
        if (pending.toldOffline) continue;
        pending.toldOffline = true;
        toast.add({
          title: 'Your copy is not saved yet',
          description: `${copy} could not be saved: you are offline. It stays on this page and is saved when the connection is back.`,
        });
      }
      offlineDelay = Math.min(offlineDelay * 2, 30_000);
      schedule(offlineDelay);
      return;
    }
  }
  const state = useFiles.getState();
  if (isDirty(state) && dirtyPaths(state).some((path) => !state.conflicts.some((c) => c.path === path))) {
    schedule();
  } else {
    state.setSave(isDirty(state) ? 'dirty' : 'saved');
  }
}

/** Reads the files that lost a race and merges or flags each. */
async function resolveConflicts(paths: readonly ConflictPath[]): Promise<void> {
  const changes: Record<string, string | null> = {};
  for (const conflict of paths) changes[conflict.path] = conflict.actual;
  await applyRemote(changes, { force: true });
}

/** Reads of changed files, tried again while the server fails or the connection drops. */
const remoteRead = createFileReader({ transient: (error) => isArtifactError(error, 'unavailable') });

const takeRemote = createRemoteChanges({
  store: useFiles,
  read: (path) => remoteRead(() => session().artifact.readText(path)),
  projectPath,
  isGenerated,
  isEager,
  merged: (path) => {
    if (path !== INDEX) toast.add({ title: `Merged changes to ${path}`, description: 'Your edits and the ones made elsewhere touched different parts; both are kept.' });
  },
  // A version opened while the files were being read: the changes wait until it closes.
  paused: () => useFiles.getState().preview !== null,
  hold: (changes) => {
    held = { ...(held ?? {}), ...changes };
  },
});

/**
 * Applies changes made elsewhere. `changes` maps artifact paths to their new
 * hash (`null`: deleted). Changes we already have are skipped.
 */
export async function applyRemote(changes: Record<string, string | null>, options: { force?: boolean } = {}): Promise<void> {
  // While a version is previewed, changes wait until the preview ends.
  if (useFiles.getState().preview !== null) {
    held = { ...(held ?? {}), ...changes };
    return;
  }
  // The news of our own save can come before the save's answer: the listing has the new hashes only once that answer
  // is in, so wait for it. Otherwise our own write reads as made elsewhere and replaces an edit made since it went out
  // (one that undid it back to the text before reads as no change at all). A conflict inside a save comes here with
  // `force` and must not wait for itself.
  if (!options.force) while (saving) await saving;
  await takeRemote(changes, options);
  // A changed index may switch the page to read-only ("off" / "code").
  const state = useFiles.getState();
  const mode = editingModeOf(state.server[INDEX]);
  // Edit access taken away is not given back by an index that allows editing again.
  if (canEditNow() && mode !== state.readOnlyReason) {
    useFiles.setState({ readOnly: mode !== null, readOnlyReason: mode, save: mode ? 'readonly' : 'saved' });
  }
  schedule();
}

/**
 * The change stream started again after it was down: the changes it carried
 * meanwhile were not heard. Compares the host's listing with what this tab
 * holds and takes the difference like announced changes.
 */
async function catchUp(): Promise<void> {
  // A save that has written but not answered still holds the old hashes here.
  while (saving) await saving;
  let listing: Awaited<ReturnType<ReturnType<typeof session>['artifact']['list']>>;
  try {
    listing = await session().artifact.list();
  } catch {
    return; // Still unreachable: the next start of the stream tries again.
  }
  const state = useFiles.getState();
  const ours = state.preview !== null && stashed ? stashed.listing : state.listing;
  const changes = listingChanges(listing, ours, projectPath, artifactPath);
  if (Object.keys(changes).length) await applyRemote(changes);
}

/* -------------------------------------------------------------------------- */
/* Previewing a version                                                        */
/* -------------------------------------------------------------------------- */

/** The working state while a version is previewed. */
let stashed: Pick<FilesState, 'listing' | 'server' | 'texts' | 'readOnly' | 'save' | 'undo' | 'redo' | 'conflicts'> | null = null;
/** Remote changes that arrived during a preview. */
let held: Record<string, string | null> | null = null;

/**
 * Shows version `n` read-only: saves first, then swaps the store's files
 * for the version's (every view reads them as usual). Rejects when the
 * version cannot be read.
 */
export async function enterPreview(n: number): Promise<void> {
  const history = session().history;
  if (!history) return;
  if (useFiles.getState().preview === null) await flush();
  const raw = await history.files(n);
  const listing: Record<string, ListedFile> = {};
  for (const [path, entry] of Object.entries(raw)) {
    const project = projectPath(path);
    if (project) listing[project] = { hash: entry.sha256, size: entry.size };
  }
  const server: Record<string, string> = {};
  await Promise.all(
    Object.keys(listing)
      .filter(isEager)
      .map(async (path) => {
        try {
          server[path] = await history.read(n, artifactPath(path));
        } catch {
          // A file the version lists but cannot serve shows as not loaded.
        }
      }),
  );
  const state = useFiles.getState();
  if (state.preview === null) {
    stashed = { listing: state.listing, server: state.server, texts: state.texts, readOnly: state.readOnly, save: state.save, undo: state.undo, redo: state.redo, conflicts: state.conflicts };
  }
  const texts: Record<string, string> = {};
  for (const [path, text] of Object.entries(server)) texts[path] = fromDisk(path, text);
  useFiles.setState({ preview: n, listing, server, texts, readOnly: true, save: 'readonly', undo: [], redo: [], conflicts: [] });
}

/** Back to the current files; changes that arrived meanwhile are applied. */
export async function exitPreview(): Promise<void> {
  if (useFiles.getState().preview === null || !stashed) return;
  // Fail closed: edit access taken away while the version was open (or being opened) is not given back by the state
  // kept from before it.
  useFiles.setState({ ...stashed, preview: null, ...(canEditNow() ? {} : { readOnly: true, save: 'readonly' as const }) });
  stashed = null;
  const changes = held;
  held = null;
  if (changes) await applyRemote(changes);
}

/* -------------------------------------------------------------------------- */
/* Conflict choices                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Copies made by Keep as copy that the server does not have yet. The copy is only in the working copy until a save
 * carries it, so it is confirmed as saved only by that save's answer; until then the viewer is told it waits to save,
 * and why it did not save when the save fails.
 */
const pendingCopies = new Map<string, { toldOffline: boolean }>();

/** The working copy's texts, also while a version is previewed (the preview's texts are the version's). */
function workingTexts(): FilesState['texts'] {
  const state = useFiles.getState();
  return state.preview !== null && stashed ? stashed.texts : state.texts;
}

/** Forgets the pending copies the viewer deleted before they saved: they are neither saved nor waiting to be. */
function forgetDeletedCopies(): void {
  const texts = workingTexts();
  for (const copy of [...pendingCopies.keys()]) if (typeof texts[copy] !== 'string') pendingCopies.delete(copy);
}

/**
 * Confirms each pending copy that a save's answer now holds, with a real hash (an answer without one does not show
 * the server has it); forgets those the viewer deleted before they saved.
 */
function confirmCopies(ack: Record<string, AckFile>): void {
  for (const copy of [...pendingCopies.keys()]) {
    const saved = ack[copy];
    if (saved && typeof saved.hash === 'string' && saved.hash !== '' && typeof saved.text === 'string') {
      pendingCopies.delete(copy);
      toast.add({ title: 'Your version was saved as a copy', description: copy });
    }
  }
  forgetDeletedCopies();
}

const conflictEffects: ConflictEffects = {
  schedule: () => schedule(0),
  savedCopy: (copy) => {
    pendingCopies.set(copy, { toldOffline: false });
    toast.add({ title: 'Your version was kept as a copy', description: `${copy} is not saved yet; it saves in a moment.` });
    schedule(0);
  },
};

export { takeTheirs };

/** Keeps ours: the next save overwrites theirs. */
export function keepMine(path: string): void {
  keepMineIn(path, conflictEffects);
}

/** Saves ours next to theirs (`name-mine.ext`) and takes theirs. */
export function saveMineAsCopy(path: string): void {
  saveMineAsCopyIn(path, conflictEffects);
}

/* -------------------------------------------------------------------------- */
/* Binary files                                                                */
/* -------------------------------------------------------------------------- */

/** Base64 of bytes. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Writes uploaded files into the project (fonts, assets kept as files). Not undoable. */
export async function writeFiles(files: { path: string; data: Blob; createOnly?: boolean }[]): Promise<boolean> {
  const state = useFiles.getState();
  if (state.readOnly || !files.length) return false;
  const payloads = await Promise.all(
    files.map(async (file) => ({
      file,
      content: toBase64(new Uint8Array(await file.data.arrayBuffer())),
      ...(isTextPath(file.path) ? { text: await file.data.text() } : {}),
    })),
  );
  const latest = useFiles.getState();
  if (latest.readOnly) return false;
  const batch: PublishBatch = {};
  for (const { file, content } of payloads) {
    if (file.createOnly && file.path in latest.listing) {
      toast.add({ title: 'Upload failed', description: `${file.path} already exists.` });
      return false;
    }
    batch[artifactPath(file.path)] = {
      content,
      encoding: 'base64',
      ifMatch: file.createOnly ? null : (latest.listing[file.path]?.hash ?? null),
    };
  }
  try {
    const result = await session().artifact.publish(batch);
    const ack: Record<string, AckFile> = {};
    for (const { file, text } of payloads) {
      const hash = result.hashes[artifactPath(file.path)];
      if (hash) ack[file.path] = { hash, size: file.data.size, ...(text !== undefined ? { text } : {}) };
    }
    useFiles.getState().acknowledge(ack);
    return true;
  } catch (error) {
    toast.add({ title: 'Upload failed', description: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Apply folder moves and their index metadata in one publish, so a failed move leaves the group intact. */
export async function publishAssetMove(moves: Map<string, string>, index: Record<string, unknown>): Promise<boolean> {
  const state = useFiles.getState();
  if (state.readOnly || isDirty(state)) return false;
  const indexText = JSON.stringify(index, null, 2) + '\n';
  const batch: PublishBatch = { [artifactPath(INDEX)]: { content: indexText, ifMatch: state.listing[INDEX]!.hash } };
  try {
    for (const [from, to] of moves) {
      if (!state.listing[from] || state.listing[to]) throw new Error(`Cannot move ${from} to ${to}.`);
      const bytes = await session().artifact.readBytes(artifactPath(from));
      batch[artifactPath(to)] = { content: toBase64(bytes), encoding: 'base64', ifMatch: null };
      batch[artifactPath(from)] = null;
    }
    const latest = useFiles.getState();
    if (latest.readOnly || isDirty(latest) || [...moves.keys()].some((from) => latest.listing[from]?.hash !== state.listing[from]?.hash)) {
      throw new Error('Files changed during the move. Try again after they sync.');
    }
    const { hashes } = await session().artifact.publish(batch);
    const ack: Record<string, AckFile> = { [INDEX]: { text: indexText, hash: hashes[artifactPath(INDEX)]! } };
    for (const [from, to] of moves) {
      const text = state.server[from];
      ack[from] = { hash: null };
      ack[to] = { hash: hashes[artifactPath(to)]!, size: state.listing[from]!.size, ...(text === undefined ? {} : { text }) };
    }
    useFiles.getState().acknowledge(ack);
    return true;
  } catch (error) {
    toast.add({ title: 'Could not move the assets', description: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/** Moves a file (rename, or archive into `archived/`). Not undoable. */
export async function moveFile(from: string, to: string): Promise<boolean> {
  const state = useFiles.getState();
  const entry = state.listing[from];
  if (state.readOnly || !entry || to in state.listing) return false;
  try {
    const bytes = await session().artifact.readBytes(artifactPath(from));
    const result = await session().artifact.publish({
      [artifactPath(to)]: { content: toBase64(bytes), encoding: 'base64', ifMatch: null },
      [artifactPath(from)]: null,
    });
    const text = state.server[from];
    const hash = result.hashes[artifactPath(to)] ?? '';
    useFiles.getState().acknowledge({
      [from]: { hash: null, adopt: true },
      [to]: text === undefined ? { hash, size: entry.size } : { text, hash, adopt: true },
    });
    return true;
  } catch (error) {
    toast.add({ title: `Could not move ${from}`, description: error instanceof Error ? error.message : String(error) });
    return false;
  }
}

/**
 * Deletes project files at once (binary or text; the history keeps them).
 * Generated files and the index are left alone. Returns the paths deleted.
 */
export async function deleteFiles(paths: readonly string[]): Promise<string[]> {
  // A save on its way may be carrying one of these files: its answer would bring a file deleted only here back, so
  // the delete waits for it and then deletes what the server holds.
  while (saving) await saving;
  const state = useFiles.getState();
  if (state.readOnly) return [];
  const doomed = paths.filter((path) => path !== INDEX && !isGenerated(path) && (path in state.listing || typeof state.texts[path] === 'string'));
  if (!doomed.length) return [];
  const batch: PublishBatch = {};
  for (const path of doomed) if (path in state.listing) batch[artifactPath(path)] = null;
  try {
    if (Object.keys(batch).length) await session().artifact.publish(batch);
    const acknowledged: Parameters<FilesState['acknowledge']>[0] = {};
    for (const path of doomed) acknowledged[path] = { hash: null, adopt: true };
    useFiles.getState().acknowledge(acknowledged);
    // A file never saved only lived in the working copy.
    const texts = { ...useFiles.getState().texts };
    for (const path of doomed) if (!(path in state.listing)) delete texts[path];
    useFiles.setState({ texts });
    // A copy kept by Keep as copy and deleted now no longer waits to save.
    for (const path of doomed) pendingCopies.delete(path);
    return doomed;
  } catch (error) {
    toast.add({ title: 'Could not delete', description: error instanceof Error ? error.message : String(error) });
    return [];
  }
}
