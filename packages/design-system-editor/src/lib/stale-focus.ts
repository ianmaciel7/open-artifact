/**
 * A selected component is known by its name only (the files hold no fixed
 * id). When that name leaves the catalog, because the component was renamed
 * or deleted, the selection clears: it is never moved to another component by
 * its place in the list or by a similar name.
 *
 * The check always reads the catalog the files store holds now, never one
 * captured earlier: the store's own updates (an edit, a remote change, a
 * save's answer) prune the selection as they happen, and the agent's view
 * context and "Send to agent" check again when they read it. One limit
 * follows from the name being the identity: a single change that removes a
 * component and gives its name to another one (rename `Button` away and
 * `Toggle` to `Button` at once) cannot be told apart from no change, and the
 * selection stays.
 */

import type { ComponentInfo } from '@openartifactsai/design-system-core';
import { useFiles } from '../state/files.ts';
import { deriveModel } from '../state/model.ts';
import { useView, type Focus } from '../state/view.ts';

/** The selection as it stands with this catalog: a component's only while one has exactly its name. */
export function liveFocus(focus: Focus | null, components: readonly Pick<ComponentInfo, 'name'>[]): Focus | null {
  if (focus?.kind !== 'component') return focus;
  return components.some((component) => component.name === focus.name) ? focus : null;
}

/** The components the files store holds right now (the cover excluded, as the page lists them). */
export function currentComponents(): ComponentInfo[] {
  return deriveModel(useFiles.getState()).components;
}

/**
 * The page's selection checked against the catalog as it is now. Before the
 * files are loaded there is no catalog to check against, so it is returned as is.
 */
export function currentFocus(): Focus | null {
  const { focus } = useView.getState();
  if (useFiles.getState().status !== 'ready') return focus;
  return liveFocus(focus, currentComponents());
}

/** Clears the page's selection when its component is no longer in the current catalog. */
export function pruneFocus(): void {
  if (useFiles.getState().status !== 'ready') return;
  const { focus, setFocus } = useView.getState();
  if (focus && !liveFocus(focus, currentComponents())) setFocus(null);
}

/**
 * Prunes the selection whenever the files store's catalog changes or the
 * selection does, in the same update (not after a render). Returns the
 * unsubscribe.
 */
export function watchStaleFocus(): () => void {
  pruneFocus();
  const files = useFiles.subscribe((state, before) => {
    if (state.texts !== before.texts || state.listing !== before.listing || state.status !== before.status) pruneFocus();
  });
  const view = useView.subscribe((state, before) => {
    if (state.focus !== before.focus) pruneFocus();
  });
  return () => {
    files();
    view();
  };
}
