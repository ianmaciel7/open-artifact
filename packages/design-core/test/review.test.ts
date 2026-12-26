import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  boardFingerprint,
  boardReviewState,
  checkDesignProject,
  emptyCanvas,
  normalizeCanvas,
  readBoardReview,
  serializeCanvas,
  setBoardReview,
  withoutReview,
  type Canvas,
} from '../src/index.ts';

const SOURCE = '<!doctype html><title>Cart</title><x-dc><div>Cart</div></x-dc>';

function canvasWith(): Canvas {
  const canvas = emptyCanvas('T');
  canvas.boards['A.dc.html'] = { x: 0, y: 0, w: 400, h: 300 };
  canvas.order = ['A.dc.html'];
  return canvas;
}

const NOW = new Date('2026-12-24T10:00:00.000Z');

describe('artboard review status', () => {
  it('has no status until one is set', () => {
    const canvas = canvasWith();
    assert.equal(readBoardReview(canvas.boards['A.dc.html']), null);
    assert.equal(boardReviewState(canvas.boards['A.dc.html'], SOURCE), 'none');
    assert.equal(boardReviewState(undefined, SOURCE), 'none');
  });

  it('marks an artboard ready for review, and clears it by removing the key', () => {
    const ready = setBoardReview(canvasWith(), 'A.dc.html', 'ready', SOURCE, NOW);
    assert.deepEqual(ready.boards['A.dc.html']!.review, { status: 'ready', at: '2026-12-24T10:00:00Z' });
    assert.equal(boardReviewState(ready.boards['A.dc.html'], SOURCE), 'ready');
    const cleared = setBoardReview(ready, 'A.dc.html', null, SOURCE, NOW);
    assert.equal('review' in cleared.boards['A.dc.html']!, false);
    assert.equal(boardReviewState(cleared.boards['A.dc.html'], SOURCE), 'none');
  });

  it('returns the same canvas when nothing changes or the artboard is unknown', () => {
    const canvas = canvasWith();
    assert.equal(setBoardReview(canvas, 'A.dc.html', null, SOURCE, NOW), canvas);
    assert.equal(setBoardReview(canvas, 'Missing.dc.html', 'ready', SOURCE, NOW), canvas);
  });

  it('records what was approved, so a later edit shows as changed since', () => {
    const approved = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW);
    const review = approved.boards['A.dc.html']!.review as Record<string, unknown>;
    assert.equal(review.status, 'approved');
    assert.equal(review.at, '2026-12-24T10:00:00Z');
    assert.equal(review.fingerprint, boardFingerprint(SOURCE));
    assert.equal(boardReviewState(approved.boards['A.dc.html'], SOURCE), 'approved');
    assert.equal(boardReviewState(approved.boards['A.dc.html'], SOURCE.replace('Cart</div>', 'Basket</div>')), 'changed');
  });

  it('does not count line endings as a change', () => {
    const approved = setBoardReview(canvasWith(), 'A.dc.html', 'approved', 'a\nb\n', NOW);
    assert.equal(boardReviewState(approved.boards['A.dc.html'], 'a\r\nb\r\n'), 'approved');
  });

  it('never shows an approval it cannot match to the artboard as approved', () => {
    // Written by hand, without the fingerprint the editor records.
    assert.equal(boardReviewState({ x: 0, y: 0, w: 40, h: 40, review: { status: 'approved' } }, SOURCE), 'changed');
    // The file could not be read.
    const approved = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW);
    assert.equal(boardReviewState(approved.boards['A.dc.html'], undefined), 'changed');
  });

  it('refuses an approval without the artboard it approves', () => {
    assert.throws(() => setBoardReview(canvasWith(), 'A.dc.html', 'approved', undefined, NOW), /approve/i);
  });

  it('reads an unknown status as none', () => {
    const entry = { x: 0, y: 0, w: 40, h: 40, review: { status: 'shipped' } };
    assert.equal(readBoardReview(entry), null);
    assert.equal(boardReviewState(entry, SOURCE), 'none');
    assert.equal(readBoardReview({ x: 0, y: 0, w: 40, h: 40, review: 'ready' }), null);
  });

  it('survives a save and reload of the canvas', () => {
    const approved = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW);
    const reloaded = normalizeCanvas(JSON.parse(serializeCanvas(approved)));
    assert.equal(boardReviewState(reloaded.boards['A.dc.html'], SOURCE), 'approved');
  });

  it('leaves copies without a status', () => {
    const entry = setBoardReview(canvasWith(), 'A.dc.html', 'ready', SOURCE, NOW).boards['A.dc.html']!;
    assert.equal('review' in withoutReview(entry), false);
    const plain = { x: 0, y: 0, w: 40, h: 40 };
    assert.equal(withoutReview(plain), plain);
  });

  it('the fingerprint is stable and differs for different files', () => {
    assert.match(boardFingerprint(SOURCE), /^[0-9a-f]{14}$/);
    assert.equal(boardFingerprint(SOURCE), boardFingerprint(SOURCE));
    assert.notEqual(boardFingerprint(SOURCE), boardFingerprint(SOURCE + ' '));
  });
});

describe('check: artboard review status', () => {
  const project = (review: unknown, source = SOURCE): Map<string, string> => {
    const canvas = canvasWith();
    (canvas.boards['A.dc.html'] as Record<string, unknown>).review = review;
    return new Map([['canvas.json', serializeCanvas(canvas)], ['A.dc.html', source]]);
  };
  const reviewFindings = (files: Map<string, string>) =>
    checkDesignProject(files).filter((finding) => finding.file === 'canvas.json' && /review|approv/i.test(finding.message));

  it('accepts ready for review, as an agent writes it', () => {
    assert.deepEqual(reviewFindings(project({ status: 'ready' })), []);
  });

  it('accepts an approval that still matches its artboard', () => {
    const review = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW).boards['A.dc.html']!.review;
    assert.deepEqual(reviewFindings(project(review)), []);
  });

  it('says when an approved artboard changed since it was approved', () => {
    const review = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW).boards['A.dc.html']!.review;
    const findings = reviewFindings(project(review, SOURCE.replace('Cart</div>', 'Basket</div>')));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'warning');
    assert.match(findings[0]!.message, /Board "A\.dc\.html" changed since it was approved/);
  });

  it('says an approval cannot be verified when its artboard file is missing', () => {
    const review = setBoardReview(canvasWith(), 'A.dc.html', 'approved', SOURCE, NOW).boards['A.dc.html']!.review;
    const files = project(review);
    files.delete('A.dc.html');
    const findings = reviewFindings(files);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'warning');
    assert.match(findings[0]!.message, /approval cannot be verified/);
    assert.ok(checkDesignProject(files).some((finding) => finding.level === 'error' && /has no file/.test(finding.message)));
  });

  it('says an approval written by hand is not one', () => {
    const findings = reviewFindings(project({ status: 'approved' }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'warning');
    assert.match(findings[0]!.message, /only a person approves/);
  });

  it('names a review that is not one', () => {
    const findings = reviewFindings(project({ status: 'done' }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /review status must be "ready" or "approved"/);
    assert.equal(reviewFindings(project('ready'))[0]!.level, 'error');
  });
});
