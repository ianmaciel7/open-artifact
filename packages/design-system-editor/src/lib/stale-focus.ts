/**
 * A selected component is known by its name only (the files hold no fixed
 * id). When that name leaves the catalog, because the component was renamed
 * or deleted, the selection clears: it is never moved to another component by
 * its place in the list or by a similar name, and a component that takes the
 * old name later is not selected.
 */

import type { ComponentInfo } from '@openartifactsai/design-system-core';
import { useView, type Focus } from '../state/view.ts';

/** The selection as it stands with this catalog: a component's only while one has exactly its name. */
export function liveFocus(focus: Focus | null, components: readonly Pick<ComponentInfo, 'name'>[]): Focus | null {
  if (focus?.kind !== 'component') return focus;
  return components.some((component) => component.name === focus.name) ? focus : null;
}

/** Clears the page's selection when its component is no longer in the catalog. */
export function pruneFocus(components: readonly Pick<ComponentInfo, 'name'>[]): void {
  const { focus, setFocus } = useView.getState();
  if (focus && !liveFocus(focus, components)) setFocus(null);
}
