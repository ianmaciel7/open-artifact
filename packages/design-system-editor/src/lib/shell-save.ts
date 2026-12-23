/**
 * The save state this page reports to a Shell framing it, and its Save now
 * action. With `save_now` declared the Shell shows Saving… and
 * Reconnecting… (an autosave that failed and is being tried again), and
 * Save now in its title menu (or its retry, for edits it reports unsaved)
 * saves at once instead of waiting out the back-off.
 * Pure (no session, no DOM).
 */

import type { ChromeReport } from '@openartifactsai/runtime';
import { dirtyPaths, type FilesState, type SaveState } from '../state/files.ts';

/** A page action the Shell offers. */
type ChromeAction = NonNullable<ChromeReport['actions']>[number];

/**
 * The Shell's save state of ours. Edits waiting for their save are `saving`; edits held back by a conflict could not
 * be saved (`unsaved`).
 */
export function shellSaved(save: SaveState, conflicted = false): NonNullable<ChromeReport['saved']> {
  switch (save) {
    case 'saved':
      return 'saved';
    case 'saving':
      return 'saving';
    case 'dirty':
      return conflicted ? 'unsaved' : 'saving';
    case 'offline':
      return 'reconnecting';
    case 'readonly':
      return 'readonly';
  }
}

/**
 * Save now: it can run while an edit waits that a save would write (not one
 * left in the conflict bar, which waits for the viewer's choice).
 */
export function saveNowAction(state: Pick<FilesState, 'texts' | 'server' | 'listing' | 'conflicts' | 'readOnly'>): ChromeAction {
  const conflicted = new Set(state.conflicts.map((c) => c.path));
  const writable = !state.readOnly && dirtyPaths(state).some((path) => !conflicted.has(path));
  return { id: 'save_now', disabled: !writable };
}
