/**
 * The `snapshot` action's `board` argument, for a Design: one artboard alone. The camera opens the editor on the
 * artboard's readable place link (`#artboard-<name>`, packages/design-editor/src/lib/place-link.ts), which turns to its
 * page, selects it and fits it in view, and takes the rect of the artboard's element on the canvas as its `area`.
 */

import { parseCanvas } from '@openartifactsai/design-core';

/** A `board` that names no artboard, or one that cannot be linked to; its message says what to change. */
export class SnapshotBoardError extends Error {}

/** Longest artboard path taken, characters. */
const MAX_BOARD = 512;
/** Artboards named in the message of an unknown one. */
const LISTED = 12;

/**
 * An artboard path's name in a place link: in lower case without `.dc.html`, each run of other characters one `-`.
 * The editor's `placeSlug` (place-link.ts); the type server does not import the editor, and
 * test/snapshot-board.test.ts checks the link it gives against the editor's own reading of it.
 */
function placeSlug(text: string): string {
  return text.toLowerCase().replace(/\.dc\.html$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** What the camera needs for one artboard: its path, the hash that opens the editor on it, and its rect there. */
export interface BoardShot {
  board: string;
  hash: string;
  /** A page expression: the artboard's rect in the viewport, `{x, y, width, height}`, or `null` while it is not drawn. */
  area: string;
}

/**
 * The artboard `value` names in the canvas index `canvasText` (`project/canvas.json`): a path under `project/` as the
 * index keys it (`Main.dc.html`), or the same without `.dc.html` (`Main`). Throws {@link SnapshotBoardError} for a
 * value that is not such a path, an artboard the index does not have, or one whose link would open another.
 */
export function boardShotOf(canvasText: string | null, value: unknown): BoardShot {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_BOARD) {
    throw new SnapshotBoardError(`board is the path of one artboard under project/ (Main.dc.html), at most ${MAX_BOARD} characters.`);
  }
  if (canvasText === null) throw new SnapshotBoardError('this design has no project/canvas.json yet, so it has no artboards.');
  const { canvas, error } = parseCanvas(canvasText);
  if (error) throw new SnapshotBoardError(`project/canvas.json does not parse (${error}): fix it, then take the snapshot.`);
  const paths = Object.keys(canvas.boards);
  const named = value.replace(/^\.?\/?project\//, '');
  const board = [named, `${named}.dc.html`].find((path) => Object.hasOwn(canvas.boards, path));
  if (!board) {
    const listed = paths.slice(0, LISTED).join(', ');
    const more = paths.length > LISTED ? `, and ${paths.length - LISTED} more` : '';
    throw new SnapshotBoardError(
      paths.length
        ? `no artboard ${JSON.stringify(value)} in project/canvas.json. Its artboards: ${listed}${more}.`
        : `no artboard ${JSON.stringify(value)}: project/canvas.json has no artboards.`,
    );
  }
  const slug = placeSlug(board);
  // The editor opens nothing for a name that fits several artboards (or none): say so rather than photograph the canvas.
  const twins = paths.filter((path) => path !== board && placeSlug(path) === slug);
  if (!slug || twins.length) {
    throw new SnapshotBoardError(
      twins.length
        ? `${board} cannot be photographed alone: its link name "${slug}" also fits ${twins.join(', ')}. Rename one of them.`
        : `${board} cannot be photographed alone: its path has no letters or digits to link to. Rename it.`,
    );
  }
  return { board, hash: `#artboard-${slug}`, area: boardArea(board) };
}

/**
 * The page expression for the rect of artboard `board` on the Design canvas, as the camera's `area` takes it. The
 * artboard's body is a `div[data-board]` (components/Canvas.tsx): in the camera-transformed layer of the DOM canvas,
 * or, with the WebGL engine, a live board placed over its hole (`data-live-board`, shown with `data-live-visible`).
 * An artboard the engine draws only as a picture has no such element; a selected one runs live, so it comes.
 */
export function boardArea(board: string): string {
  return `(() => {
  const found = [...document.querySelectorAll('div[data-board]')].filter((el) => el.getAttribute('data-board') === ${JSON.stringify(board)}
    && (!el.hasAttribute('data-live-board') || el.hasAttribute('data-live-visible')));
  if (found.length !== 1) return null;
  const r = found[0].getBoundingClientRect();
  return r.width >= 2 && r.height >= 2 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
})()`;
}
