import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isComparedSideReady } from '../src/collab/compare-guard.ts';

function pair(before: number, after: number) {
  return {
    before: { n: before, preview: `v${before}` },
    after: { n: after, preview: `v${after}` },
  };
}

describe('isComparedSideReady', () => {
  it('returns false for both sides when compared is null', () => {
    const comparing = { before: 2, after: 3 };
    assert.equal(isComparedSideReady(comparing, null, 'before'), false);
    assert.equal(isComparedSideReady(comparing, null, 'after'), false);
  });

  it('returns true for both sides when the pair matches', () => {
    const comparing = { before: 2, after: 3 };
    const compared = pair(2, 3);
    assert.equal(isComparedSideReady(comparing, compared, 'before'), true);
    assert.equal(isComparedSideReady(comparing, compared, 'after'), true);
  });

  it('returns false for both sides when before is stale', () => {
    const comparing = { before: 2, after: 3 };
    const compared = pair(1, 3);
    assert.equal(isComparedSideReady(comparing, compared, 'before'), false);
    assert.equal(isComparedSideReady(comparing, compared, 'after'), false);
  });

  it('returns false for both sides when after is stale', () => {
    const comparing = { before: 1, after: 3 };
    const compared = pair(1, 2);
    assert.equal(isComparedSideReady(comparing, compared, 'before'), false);
    assert.equal(isComparedSideReady(comparing, compared, 'after'), false);
  });

  it('returns false for both sides when both sides are stale', () => {
    const comparing = { before: 3, after: 4 };
    const compared = pair(1, 2);
    assert.equal(isComparedSideReady(comparing, compared, 'before'), false);
    assert.equal(isComparedSideReady(comparing, compared, 'after'), false);
  });
});
