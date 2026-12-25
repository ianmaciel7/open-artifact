/**
 * The conflict bar's three choices, on the files store. `services/sync.ts`
 * wires them to the autosave and the toasts.
 */

import { useFiles } from '../state/files.ts';

/** What a choice needs from the rest of the editor. */
export interface ConflictEffects {
  /** Saves soon (after Keep mine). */
  schedule(): void;
  /**
   * Tells the viewer where their version went (after Keep as copy). The copy is only in the working copy then: it
   * is saved by the next save, which confirms it.
   */
  savedCopy(path: string): void;
}

/**
 * Can ours still be kept? Not while the page is read-only (write access was
 * lost, editing is off) or a version is previewed: nothing of ours could be
 * saved, so Keep mine and Keep as copy leave the conflict, and ours, as they are.
 */
export function canKeepMine(state: { readOnly: boolean; preview: number | null } = useFiles.getState()): boolean {
  return !state.readOnly && state.preview === null;
}

/** Takes their version and drops ours. */
export function takeTheirs(path: string): void {
  const state = useFiles.getState();
  const conflict = state.conflicts.find((c) => c.path === path);
  if (!conflict) return;
  state.acknowledge({ [path]: conflict.theirs === null ? { hash: null, adopt: true } : { text: conflict.theirs, hash: conflict.theirsHash, adopt: true } });
  state.resolveConflict(path);
}

/** Keeps ours: the next save overwrites theirs. */
export function keepMine(path: string, effects: ConflictEffects): void {
  const state = useFiles.getState();
  const conflict = state.conflicts.find((c) => c.path === path);
  if (!conflict || !canKeepMine(state)) return;
  state.acknowledge({ [path]: conflict.theirs === null ? { hash: null } : { text: conflict.theirs, hash: conflict.theirsHash } });
  // A deleted file comes back: make sure the working copy is still ours.
  if (conflict.mine !== null) useFiles.setState({ texts: { ...useFiles.getState().texts, [path]: conflict.mine } });
  state.resolveConflict(path);
  effects.schedule();
}

/**
 * Saves ours next to theirs (`name-mine.ext`) and takes theirs. Theirs is
 * taken only once the copy is really in the working copy: when it cannot be
 * staged, ours stays and so does the conflict.
 */
export function saveMineAsCopy(path: string, effects: ConflictEffects): void {
  const state = useFiles.getState();
  const conflict = state.conflicts.find((c) => c.path === path);
  if (!conflict || conflict.mine === null || !canKeepMine(state)) return;
  const dot = path.lastIndexOf('.');
  const stem = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path;
  const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : '';
  let copy = `${stem}-mine${ext}`;
  for (let n = 2; copy in state.listing || typeof state.texts[copy] === 'string'; n++) copy = `${stem}-mine-${n}${ext}`;
  useFiles.getState().edit({ [copy]: conflict.mine });
  if (useFiles.getState().texts[copy] !== conflict.mine) return;
  takeTheirs(path);
  effects.savedCopy(copy);
}
