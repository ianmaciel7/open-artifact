import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { createLineIndex, type OwnRowOrder } from '../src/model/line-ids.ts';
import type { CellId, WorkbookReads } from '../src/model/workbook.ts';
// The real Sheets selection and comment modules transitively import React components.
// Node's built-in TypeScript loader does not read TSX; compile it with the workspace's
// existing esbuild dependency for these imports only, without replacing any modules.
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      return {
        format: 'module',
        source: transformSync(readFileSync(new URL(url), 'utf8'), {
          loader: 'tsx', format: 'esm', jsx: 'automatic', target: 'es2022',
        }).code,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
const [
  { isActiveCellInComment, openCommentCountBySheet },
  { commentSelectionAsSeen, selectedCommentAreaAsSeen, selectedAreaAsSeen, selectionInRowOrder },
] = await Promise.all([
  import('../src/comments/comment-state.ts'),
  import('../src/presence/selections.ts'),
]).finally(() => hooks.deregister());

const cell = (row: number, column = 0): CellId => ({ sheetId: 's', rowId: 'r.' + row, columnId: 'c.' + column });
const anchor = { activeCell: cell(0), selectionCorner: cell(1, 1) };
const comment = { handle: 'thread', cells: anchor, isOpen: false, isResolved: false };
const area = { topRowIndex: 0, leftColumnIndex: 0, rowCount: 2, columnCount: 2 };
const index = (rows: number[]) => createLineIndex(rows.map(first => ({ base: 'r', first, count: 1 })));
function readsFor(rows: number[], ownOrder = true): WorkbookReads {
  const stored = createLineIndex([{ base: 'r', first: 0, count: 4 }]);
  const seen = index(rows);
  const ownRowOrder: OwnRowOrder | null = ownOrder ? { firstIndex: 0, count: 4, stored, seen } : null;
  return {
    listSheets: () => [{ sheetId: 's', rowCount: 4, columnCount: 4, ownRowOrder }],
    positionOfCell: (id: CellId) => {
      const rowIndex = seen.indexOf(id.rowId);
      const columnIndex = Number(id.columnId.slice(2));
      return id.sheetId !== 's' || rowIndex === null || !Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex > 3
        ? null
        : { rowIndex, columnIndex };
    },
    mergedAreasIn: () => [],
  } as unknown as WorkbookReads;
}

test('comments are not silently moved to their first cell when a personal sort separates their rows', () => {
  const reordered = readsFor([0, 2, 1, 3]);
  assert.equal(isActiveCellInComment(comment, { activeCell: cell(0) }, reordered), false);
  assert.equal(isActiveCellInComment(comment, { activeCell: cell(2) }, reordered), false);
  assert.equal(openCommentCountBySheet({ comments: [comment] }, reordered).has('s'), false);
  assert.equal(selectedCommentAreaAsSeen(anchor, reordered), null);
  assert.equal(commentSelectionAsSeen(anchor, reordered), null);
  // General collaborative selection retains its established first-cell fallback.
  assert.deepEqual(selectionInRowOrder('seen', anchor, reordered), { activeCell: cell(0), selectionCorner: cell(0) });
  assert.deepEqual(selectedAreaAsSeen(anchor, reordered), { ...area, rowCount: 1, columnCount: 1 });
  assert.equal(selectedCommentAreaAsSeen(anchor, reordered), null, 'shared selection cache must not contaminate the strict one');
});

test('contiguous, reversed, unfiltered and single-cell comments remain exact; restoring row order restores the marker', () => {
  const original = readsFor([0, 1, 2, 3], false);
  const reordered = readsFor([0, 2, 1, 3]);
  const swapped = readsFor([1, 0, 2, 3]);
  assert.deepEqual(selectedCommentAreaAsSeen(anchor, original), area);
  assert.equal(selectedCommentAreaAsSeen(anchor, reordered), null);
  assert.deepEqual(selectedCommentAreaAsSeen(anchor, swapped), area);
  assert.deepEqual(selectedCommentAreaAsSeen(anchor, original), area);
  assert.equal(isActiveCellInComment(comment, { activeCell: cell(1, 1) }, swapped), true);
  assert.equal(openCommentCountBySheet({ comments: [comment] }, swapped).get('s'), 1);
  assert.equal(openCommentCountBySheet({ comments: [{ ...comment, isResolved: true }] }, swapped).has('s'), false);
  const single = { activeCell: cell(0), selectionCorner: cell(0) };
  assert.deepEqual(selectedCommentAreaAsSeen(single, reordered), { ...area, rowCount: 1, columnCount: 1 });
  assert.deepEqual(anchor, { activeCell: cell(0), selectionCorner: cell(1, 1) });
});

test('each permutation of four rows resolves a stored interval only when all its rows stay together', () => {
  function permutations(rows: number[]): number[][] {
    if (!rows.length) return [[]];
    return rows.flatMap((row, index) =>
      permutations(rows.filter((_, other) => other !== index)).map(rest => [row, ...rest]),
    );
  }
  for (const rows of permutations([0, 1, 2, 3])) {
    const reads = readsFor(rows);
    for (let first = 0; first < 4; first += 1) {
      for (let last = 0; last < 4; last += 1) {
        const corners = { activeCell: cell(first), selectionCorner: cell(last, 1) };
        const count = Math.abs(last - first) + 1;
        const positions = Array.from({ length: count }, (_, n) => rows.indexOf(Math.min(first, last) + n)).sort((a, b) => a - b);
        const topRowIndex = positions[0]!;
        const contiguous = positions.at(-1)! - topRowIndex + 1 === count;
        const context = JSON.stringify({ rows, first, last });
        assert.deepEqual(selectedCommentAreaAsSeen(corners, reads), contiguous ? { ...area, topRowIndex, rowCount: count } : null, context);
        if (!contiguous) assert.deepEqual(selectionInRowOrder('seen', corners, reads), { activeCell: cell(first), selectionCorner: cell(first) }, context);
      }
    }
  }
});
