/**
 * Version history for any editor: the `history` capability, the panel's
 * open state, a read-only preview of a past version, two versions side by
 * side, and restores (whole, or some files of it).
 *
 * Editor-agnostic: what a preview
 * holds (`P`) and how it is read from a version is the editor's
 * {@link HistoryAdapter}. Restores go through the host, which writes the
 * files the way a page would; the editor's sync merges them in like any
 * other change.
 */

import type { HistoryCapability, HistoryVersion } from '@openartifactsai/runtime';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

/** What an editor tells history. `P` is its loaded preview of one version. */
export interface HistoryAdapter<P> {
  /** Shows a short message (a toast); default: nothing. */
  notify?(message: { title: string; description?: string }): void;
  /** Reads what the editor draws of version `n` (its files through `history.files`/`read`). */
  loadPreview(history: HistoryCapability, n: number): Promise<P>;
  /** What the document is called in messages (default `document`). */
  noun?: string;
  /**
   * Called before a restore and awaited: writes edits still on their way to
   * the files, so they don't land on top of the restored version afterwards.
   * A failure doesn't stop the restore.
   */
  settle?(): Promise<void>;
}

/** The versions side by side: the older one, and the newer one. */
export interface ComparedVersions {
  before: number;
  after: number;
}

/** A version loaded for one side of a comparison. */
export interface LoadedVersion<P> {
  n: number;
  preview: P;
}

/** The history store. */
export interface HistoryState<P> {
  available: boolean;
  open: boolean;
  /** The version previewed (`null`: the current files). */
  previewing: number | null;
  preview: P | null;
  /** The versions side by side (`null`: none). Never at the same time as a preview. */
  comparing: ComparedVersions | null;
  /** What was last read for them: a side whose `n` is not the one in `comparing` is still loading. */
  compared: { before: LoadedVersion<P>; after: LoadedVersion<P> } | null;
  /** The version of the pair that could not be read (`error` says why). */
  unread: number | null;
  /** The kept versions, newest first. */
  versions: HistoryVersion[];
  loading: boolean;
  error: string | null;
  canRestore: boolean;
  setOpen(open: boolean): void;
}

/** One editor's history. */
export interface HistoryController<P> {
  readonly store: UseBoundStore<StoreApi<HistoryState<P>>>;
  start(capability: HistoryCapability | null): void;
  capability(): HistoryCapability | null;
  /** Opens or closes the panel. */
  toggle(open?: boolean): void;
  /** Shows version `n` read-only (`null`: back to the current files). */
  preview(n: number | null): Promise<void>;
  /** Shows two versions side by side (`null`: back to the current files). Only reads: nothing is written or restored. */
  compare(versions: ComparedVersions | null): Promise<void>;
  /** Restores the whole of version `n`. */
  restore(n: number): Promise<void>;
  /** Restores some artifact paths of version `n`; resolves to the paths that changed, or `null` when it failed. */
  restorePaths(n: number, paths: string[], what: string): Promise<string[] | null>;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Creates an editor's history. */
export function createHistory<P>(adapter: HistoryAdapter<P>): HistoryController<P> {
  const noun = adapter.noun ?? 'document';
  const notify = (message: { title: string; description?: string }): void => adapter.notify?.(message);
  let capability: HistoryCapability | null = null;
  let request = 0;
  // The newest version still grows (its author's next writes join it): a comparison reads it again when it does.
  let rereading: Promise<void> | null = null;
  let again = false;
  let fresher: LoadedVersion<P> | null = null;

  const nothingShown = { previewing: null, preview: null, comparing: null, compared: null, unread: null, loading: false, error: null };

  const store = create<HistoryState<P>>()((set) => ({
    available: false,
    open: false,
    ...nothingShown,
    versions: [],
    canRestore: false,
    setOpen(open) {
      if (!open) request++;
      set(open ? { open } : { open, ...nothingShown });
    },
  }));

  /** Reads the newer side again, leaving what shows in place until it is there (and when it cannot be read now). */
  const rereadNewer = async (): Promise<void> => {
    const { comparing } = store.getState();
    if (!comparing || !capability) return;
    const [pair, n] = [request, comparing.after];
    try {
      const preview = await adapter.loadPreview(capability, n);
      if (pair !== request) return;
      fresher = { n, preview };
      const { compared, unread } = store.getState();
      if (compared) store.setState({ compared: { ...compared, after: fresher } });
      // It could not be read before (a file half written): the pair is read again.
      else if (unread === n) await controller.compare(comparing);
    } catch {
      // the next change reads it again
    }
  };

  /** One reading at a time, and one more when it changed meanwhile: writes that keep coming do not hold it back. */
  const follow = (): void => {
    again = true;
    rereading ??= (async () => {
      while (again) {
        again = false;
        await rereadNewer();
      }
      rereading = null;
    })();
  };

  const controller: HistoryController<P> = {
    store,
    start(found) {
      capability = found;
      if (!found) return;
      store.setState({ available: true });
      const refresh = (): void => {
        found.list().then(
          (listing) => store.setState({ canRestore: listing.canRestore, versions: listing.versions ?? [] }),
          () => undefined,
        );
      };
      refresh();
      found.onChange((event) => {
        refresh();
        // Another version than the one shown there: what it holds is as it was.
        if (typeof event?.n !== 'number' || event.n === store.getState().comparing?.after) follow();
      });
    },
    capability: () => capability,
    toggle(open) {
      const state = store.getState();
      if (!state.available) return;
      state.setOpen(open ?? !state.open);
    },
    async preview(n) {
      const id = ++request;
      if (n === null || !capability) {
        store.setState(nothingShown);
        return;
      }
      // Without what showed before: under this version's number it would be taken for it.
      store.setState({ ...nothingShown, previewing: n, loading: true });
      try {
        const preview = await adapter.loadPreview(capability, n);
        if (id === request) store.setState({ preview, loading: false });
      } catch (error) {
        if (id === request) store.setState({ loading: false, error: message(error) });
      }
    },
    async compare(versions) {
      const id = ++request;
      if (!versions || !capability) {
        store.setState(nothingShown);
        return;
      }
      const { before, after } = versions;
      fresher = null;
      store.setState({ comparing: { before, after }, previewing: null, preview: null, unread: null, loading: true, error: null });
      const [older, newer] = await Promise.allSettled([adapter.loadPreview(capability, before), adapter.loadPreview(capability, after)]);
      if (id !== request) return;
      const failed = older.status === 'rejected' ? { n: before, reason: older.reason as unknown } : newer.status === 'rejected' && !fresher ? { n: after, reason: newer.reason as unknown } : null;
      if (failed) return store.setState({ compared: null, unread: failed.n, loading: false, error: message(failed.reason) });
      if (older.status !== 'fulfilled') return;
      const latest = fresher ?? (newer.status === 'fulfilled' ? { n: after, preview: newer.value } : null);
      if (latest) store.setState({ compared: { before: { n: before, preview: older.value }, after: latest }, loading: false });
    },
    async restore(n) {
      if (!capability) return;
      await adapter.settle?.().catch(() => undefined);
      try {
        const result = await capability.restore(n);
        notify({ title: result.changed.length ? `Restored version ${n}` : `The ${noun} already matches version ${n}` });
        await controller.preview(null);
      } catch (error) {
        notify({ title: 'The version could not be restored', description: message(error) });
      }
    },
    async restorePaths(n, paths, what) {
      if (!capability) return null;
      await adapter.settle?.().catch(() => undefined);
      try {
        return (await capability.restore(n, paths)).changed;
      } catch (error) {
        notify({ title: `${what} could not be restored`, description: message(error) });
        return null;
      }
    },
  };
  return controller;
}
