import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardReviewState, type BoardReviewStatus, type Canvas } from '@openartifactsai/design-core';
import { applyArtboardReview, type ReviewDocument } from '../src/lib/review-command.ts';

const PATH = 'A.dc.html';
const SOURCE = '<x-dc>Example</x-dc>';
const LABEL = 'Review status';

function fixture(options: { readOnly?: boolean; canvasError?: string; missing?: boolean; unloaded?: boolean; refused?: boolean } = {}) {
  let canvas = { boards: options.missing ? {} : { [PATH]: { x: 0, y: 0, w: 400, h: 300 } } } as Canvas;
  const labels: (string | undefined)[] = [];
  const getDocument = (): ReviewDocument => ({
    readOnly: !!options.readOnly,
    canvasError: options.canvasError ?? null,
    canvas,
    boards: options.unloaded ? {} : { [PATH]: { source: SOURCE } },
    updateCanvas(recipe, label) {
      if (options.readOnly || options.canvasError || options.refused) return;
      const next = recipe(canvas);
      if (next !== canvas) {
        canvas = next;
        labels.push(label);
      }
    },
  });
  const apply = (status: BoardReviewStatus | null) => applyArtboardReview(getDocument, PATH, status, LABEL);
  return { apply, getDocument, labels };
}

describe('artboard review command outcome', () => {
  it('reports only changes that made one local undo step', () => {
    const f = fixture();
    assert.equal(f.apply('ready'), 'changed');
    assert.equal(boardReviewState(f.getDocument().canvas.boards[PATH], SOURCE), 'ready');
    assert.equal(f.apply('ready'), 'unchanged');
    assert.equal(f.apply('approved'), 'changed');
    assert.equal(boardReviewState(f.getDocument().canvas.boards[PATH], SOURCE), 'approved');
    assert.equal(f.apply('approved'), 'unchanged');
    assert.equal(f.apply(null), 'changed');
    assert.equal(boardReviewState(f.getDocument().canvas.boards[PATH], SOURCE), 'none');
    assert.equal(f.apply(null), 'unchanged');
    assert.deepEqual(f.labels, [LABEL, LABEL, LABEL]);
  });

  it('does not report success when the read-only or malformed canvas refuses the update', () => {
    for (const [options, expected] of [
      [{ readOnly: true }, 'read-only'],
      [{ canvasError: 'parse failed' }, 'unavailable-canvas'],
      [{ refused: true }, 'unchanged'],
    ] as const) {
      const f = fixture(options);
      const before = f.getDocument().canvas;
      assert.equal(f.apply('approved'), expected);
      assert.equal(f.getDocument().canvas, before);
      assert.deepEqual(f.labels, []);
    }
  });

  it('does not mark a disappeared artboard even when its source is still cached', () => {
    const f = fixture({ missing: true });
    for (const status of ['ready', 'approved', null] as const) assert.equal(f.apply(status), 'missing-artboard');
    assert.deepEqual(f.labels, []);
  });

  it('still refuses to approve unloaded HTML, but marking ready needs only the canvas entry', () => {
    const f = fixture({ unloaded: true });
    assert.equal(f.apply('approved'), 'unloaded-artboard');
    assert.equal(f.apply('ready'), 'changed');
    assert.deepEqual(f.labels, [LABEL]);
  });
});
