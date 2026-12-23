/**
 * The list behind Switch artifact. One read at a time, and a read that started before an artifact changed (a rename,
 * here or elsewhere) is not shown: with the menu open it is read again, however many changes came in meanwhile.
 */

import { api } from '../lib/api.ts';
import { useShell } from './store.ts';

let reading: Promise<void> | undefined;
let stale = false;

/** Reads every artifact. A failed read leaves no list and says so (`libraryFailed`): opening the menu reads again. */
export function loadLibrary(): Promise<void> {
  reading ??= read().finally(() => {
    reading = undefined;
    // A change that came in after the answer was taken, with the menu still open.
    if (stale && useShell.getState().menuOpen) void loadLibrary();
  });
  return reading;
}

async function read(): Promise<void> {
  do {
    stale = false;
    useShell.getState().setLibraryFailed(false);
    try {
      const library = await api.artifacts();
      if (!stale) return useShell.getState().setLibrary(library);
    } catch {
      if (stale) continue;
      // A type server's own Shell has no list to read: its menu shows none, as before.
      if (useShell.getState().boot?.typeServer) return useShell.getState().setLibrary([]);
      if (!useShell.getState().library) useShell.getState().setLibraryFailed(true);
      return;
    }
  } while (useShell.getState().menuOpen);
}

/** An artifact changed: the list on screen may name it wrongly. */
export function forgetLibrary(): void {
  stale = true;
  useShell.getState().setLibrary(null);
  useShell.getState().setLibraryFailed(false);
  if (useShell.getState().menuOpen) void loadLibrary();
}
