/** A site's home page's own state: the app that frames it, the trash, an upload and the folder Share dialog. */

import { create } from 'zustand';
import type { HomeHost } from './host.ts';
import type { TrashedView } from './trash.ts';
import type { Said, UploadEvent, UploadState } from './upload.ts';
import { uploadStep } from './upload.ts';

/** How the last Restore or Delete forever went, said in the Trash section. */
export interface TrashNote {
  tone: 'success' | 'danger';
  said: Said;
}

/** State of the home page. */
export interface HomeState {
  /** The embedding host, once it said hello. */
  host: HomeHost | null;
  /** The trash (Settings → Trash); `null` until loaded. */
  trash: TrashedView[] | null;
  /** Why the trash could not be read ('' when it could). */
  trashError: string;
  /** How the last Restore or Delete forever went. */
  trashNote: TrashNote | null;
  /** The host said it cannot delete for good (501): "Delete forever" is not offered any more. */
  purgeUnsupported: boolean;
  /** The trashed artifact the "Delete forever" confirmation is about, while it is open. */
  purging: { id: string; title: string } | null;
  /** The Empty trash confirmation, while it is open: how many the preview found, and its plan. */
  emptying: { count: number; plan: string } | null;
  /** An Empty trash preview or deletion is under way (the button waits). */
  emptyBusy: boolean;
  /** The upload of a zip. */
  upload: UploadState;
  /** The library folder whose Share dialog is open (the library page asked for it). */
  sharingFolder: SharingFolder | null;
}

/** A folder as its Share dialog starts: its id, its name, and the person's role on it. */
export interface SharingFolder {
  id: string;
  name: string;
  role?: 'owner' | 'editor' | 'commenter' | 'viewer';
}

/** Changes to the home page's state. */
export interface HomeActions {
  setHost(host: HomeHost | null): void;
  setTrash(trash: TrashedView[] | null): void;
  setTrashError(error: string): void;
  setTrashNote(note: TrashNote | null): void;
  setPurgeUnsupported(): void;
  setPurging(purging: HomeState['purging']): void;
  setEmptying(emptying: HomeState['emptying']): void;
  setEmptyBusy(busy: boolean): void;
  uploadEvent(event: UploadEvent): void;
  setSharingFolder(folder: SharingFolder | null): void;
}

/** The home page's store. */
export const useHome = create<HomeState & HomeActions>()((set) => ({
  host: null,
  trash: null,
  trashError: '',
  trashNote: null,
  purgeUnsupported: false,
  purging: null,
  emptying: null,
  emptyBusy: false,
  upload: { kind: 'idle' },
  sharingFolder: null,

  setHost: (host) => set({ host }),
  setTrash: (trash) => set({ trash, trashError: '' }),
  setTrashError: (trashError) => set({ trashError }),
  setTrashNote: (trashNote) => set({ trashNote }),
  setPurgeUnsupported: () => set({ purgeUnsupported: true }),
  setPurging: (purging) => set({ purging }),
  setEmptying: (emptying) => set({ emptying }),
  setEmptyBusy: (emptyBusy) => set({ emptyBusy }),
  uploadEvent: (event) => set((state) => ({ upload: uploadStep(state.upload, event) })),
  setSharingFolder: (sharingFolder) => set({ sharingFolder }),
}));
