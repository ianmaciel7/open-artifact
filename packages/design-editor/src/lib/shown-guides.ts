/** Which layout guides are drawn over an artboard: its own that are on, or, while every grid is shown at once, all of them. */

import type { BoardEntry, BoardGuide } from '@openartifactsai/design-core';

/** The columns an artboard without guides shows while every grid is shown: those of a page's Inspect mode, by its width. */
export function defaultColumns(width: number): BoardGuide {
  // Below a phone's width the room between the columns shrinks with it, so that the columns are still there.
  const [count, room] = width >= 1024 ? [12, 24] : width >= 600 ? [8, 16] : [4, Math.min(16, width / 20)];
  return { kind: 'columns', count, gutter: room, margin: room, align: 'stretch' };
}

/** `all`: the person shows every artboard's grid (⇧G). Nothing of it is kept in the artboard's entry. */
export function shownGuides(entry: Pick<BoardEntry, 'w' | 'guides' | 'frameless'>, all: boolean): readonly BoardGuide[] {
  const own = entry.guides ?? [];
  if (!all) return own.filter((guide) => !guide.hidden);
  if (own.length) return own;
  // A loose element on the canvas is not a page with columns.
  return entry.frameless ? [] : [defaultColumns(entry.w)];
}
