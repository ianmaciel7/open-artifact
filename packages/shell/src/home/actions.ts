/**
 * What a site's home page does besides the library page's own: the trash (Settings → Trash: list, Restore, Delete
 * forever, each result a line in the section) and uploading an archive.
 */

import { api, ApiError, errorText } from '../lib/api.ts';
import { homeBoot } from './host.ts';
import { latestLoads } from './model.ts';
import { useHome } from './store.ts';
import { emptyTrashNote, purgeOutcome } from './trash.ts';
import type { TrashEmptyPreview, TrashEmptyResult } from '@openartifactsai/protocol';
import { failureOfAnswer, importedId, pickArchive, tooLargeToSend, uploadBusy, uploadFailure, uploadTarget } from './upload.ts';

/** The Shell's address of an artifact. */
export const shellHref = (id: string): string => `/a/${encodeURIComponent(id)}`;

/** The trash's loads: only the one started last is shown (a list read before a move never replaces one read after it). */
const trashLoads = latestLoads();

/** Loads the trash. */
export async function loadTrash(): Promise<void> {
  await trashLoads.run(
    () => api.trashed(),
    (trash) => useHome.getState().setTrash(trash),
    (error) => useHome.getState().setTrashError(errorText(error)),
  );
}

/** Takes an artifact out of the trash; it is back in the list (`restored` reads the library page's list again). */
export async function restoreTrashed(item: { id: string; title: string }, restored: () => void): Promise<void> {
  const store = useHome.getState();
  const before = store.trash;
  const optimistic = before?.filter((a) => a.id !== item.id);
  if (optimistic) store.setTrash(optimistic);
  store.setTrashNote(null);
  try {
    await api.restore(item.id);
    const trash = useHome.getState().trash;
    if (trash) useHome.getState().setTrash(trash.filter((a) => a.id !== item.id));
    useHome.getState().setTrashNote({ tone: 'success', said: { key: 'restoredTitle', vars: { title: item.title } } });
    restored();
    await loadTrash();
  } catch (error) {
    // Do not roll another mutation or a fresh list back to this request's old snapshot.
    if (before && useHome.getState().trash === optimistic) useHome.getState().setTrash(before);
    useHome.getState().setTrashNote({ tone: 'danger', said: { key: 'couldNotRestore', vars: { error: errorText(error) } } });
    void loadTrash();
  }
}

/**
/**
 * "Empty trash": asks the host what it would delete (a preview, nothing deleted), then opens the confirmation with that
 * count and plan. An empty trash says so; a host that cannot delete for good (501) stops offering it.
 */
export async function startEmptyTrash(): Promise<void> {
  const store = useHome.getState();
  if (store.emptyBusy) return;
  store.setTrashNote(null);
  store.setEmptyBusy(true);
  try {
    const preview = (await api.emptyTrash()) as TrashEmptyPreview;
    if (!preview.count) {
      useHome.getState().setTrashNote({ tone: 'success', said: { key: 'trashNothingToEmpty' } });
      void loadTrash();
    } else useHome.getState().setEmptying({ count: preview.count, plan: preview.plan });
  } catch (error) {
    emptyFailed(error);
  } finally {
    useHome.getState().setEmptyBusy(false);
  }
}

/** The confirmation said yes: deletes exactly what the preview listed, says how it went (each one kept by name). */
export async function confirmEmptyTrash(restored: () => void): Promise<void> {
  const store = useHome.getState();
  const emptying = store.emptying;
  if (!emptying || store.emptyBusy) return;
  store.setEmptying(null);
  store.setEmptyBusy(true);
  try {
    const result = (await api.emptyTrash(emptying.plan)) as TrashEmptyResult;
    useHome.getState().setTrashNote(emptyTrashNote(result));
    // What was kept because it was put back is in the library again.
    if (result.results.some((r) => r.status === 'conflict')) restored();
  } catch (error) {
    emptyFailed(error);
  } finally {
    useHome.getState().setEmptyBusy(false);
    void loadTrash();
  }
}

function emptyFailed(error: unknown): void {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 501) useHome.getState().setPurgeUnsupported();
  else useHome.getState().setTrashNote({ tone: 'danger', said: { key: 'couldNotEmptyTrash', vars: { error: errorText(error) } } });
}

/**
 * Deletes a trashed artifact for good (its owner, after the confirmation). A host that cannot (501) is not asked again:
 * "Delete forever" goes away and nothing claims it was deleted.
 */
export async function purgeTrashed(item: { id: string; title: string }): Promise<void> {
  useHome.getState().setTrashNote(null);
  try {
    await api.purge(item.id);
    const trash = useHome.getState().trash;
    if (trash) useHome.getState().setTrash(trash.filter((a) => a.id !== item.id));
    useHome.getState().setTrashNote({ tone: 'success', said: { key: 'purged', vars: { title: item.title } } });
    // Start an authoritative read now, invalidating loads that began before the confirmed deletion.
    void loadTrash();
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const outcome = purgeOutcome(status, errorText(error));
    if (outcome.unsupported) useHome.getState().setPurgeUnsupported();
    else useHome.getState().setTrashNote({ tone: 'danger', said: outcome.said });
    void loadTrash();
  }
}

/** Where an uploaded archive goes (same-origin). */
export const IMPORT_URL = '/api/open-artifacts.artifacts.import';

/**
 * Sends a native archive to the host with upload progress (XHR: a fetch cannot report how far a request body is), then opens the
 * new artifact. An unsupported archive format is refused here; the host's refusals are said in plain words.
 */
export function uploadFiles(files: readonly File[], folderId: string | null): void {
  const store = useHome.getState();
  if (uploadBusy(store.upload)) return;
  const picked = pickArchive(files, homeBoot.cloud?.limits?.importTarGz === true);
  if (!picked) return;
  if ('said' in picked) {
    const name = files[0]?.name ?? '';
    store.uploadEvent({ type: 'start', name, size: 0 });
    store.uploadEvent({ type: 'failed', said: picked.said });
    return;
  }
  const file = picked.file;
  store.uploadEvent({ type: 'start', name: file.name, size: file.size });
  // Over the site's limit: said now, not after sending it all for a 413.
  const limits = homeBoot.cloud?.limits;
  const maxBytes = picked.contentType === 'application/gzip' ? limits?.importTarGzBytes ?? limits?.importBytes : limits?.importBytes;
  const tooLarge = tooLargeToSend(file.size, maxBytes);
  if (tooLarge) {
    store.uploadEvent({ type: 'failed', said: tooLarge });
    return;
  }
  const target = uploadTarget(IMPORT_URL, folderId, homeBoot.cloud?.limits?.importToFolder === true);
  if ('said' in target) {
    store.uploadEvent({ type: 'failed', said: target.said });
    return;
  }
  const xhr = new XMLHttpRequest();
  xhr.open('POST', target.url);
  xhr.setRequestHeader('Content-Type', picked.contentType);
  xhr.upload.onprogress = (event) => useHome.getState().uploadEvent({ type: 'progress', loaded: event.loaded, total: event.lengthComputable ? event.total : 0 });
  xhr.upload.onload = () => useHome.getState().uploadEvent({ type: 'sent' });
  xhr.onload = () => {
    const success = xhr.status === 201 || xhr.status === 200;
    const id = success ? importedId(xhr.responseText, folderId ?? undefined) : null;
    if (id) {
      useHome.getState().uploadEvent({ type: 'done', id });
      location.href = shellHref(id);
      return;
    }
    const said = success && folderId !== null
      ? { key: 'uploadFolderUnconfirmed' as const }
      : uploadFailure(failureOfAnswer(xhr.status, xhr.responseText), picked.contentType);
    useHome.getState().uploadEvent({ type: 'failed', said });
  };
  xhr.onerror = () => useHome.getState().uploadEvent({ type: 'failed', said: uploadFailure({ status: 0, code: 'connect_failed', message: '' }) });
  xhr.send(file);
}
