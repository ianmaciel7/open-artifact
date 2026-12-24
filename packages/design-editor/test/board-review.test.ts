import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reviewMark, reviewMenu } from '../src/lib/board-review.ts';

describe('artboard review menu', () => {
  it('offers ready for review and approve when there is no status', () => {
    assert.deepEqual(reviewMenu('none').map((item) => [item.status, item.label]), [
      ['ready', 'Mark ready for review'],
      ['approved', 'Approve'],
    ]);
  });

  it('offers approve and clear once it is ready for review', () => {
    assert.deepEqual(reviewMenu('ready').map((item) => [item.status, item.label]), [
      ['approved', 'Approve'],
      [null, 'Clear review status'],
    ]);
  });

  it('offers to ask for another review or clear an approval', () => {
    assert.deepEqual(reviewMenu('approved').map((item) => [item.status, item.label]), [
      ['ready', 'Mark ready for review'],
      [null, 'Clear review status'],
    ]);
  });

  it('offers to approve again after a change', () => {
    assert.deepEqual(reviewMenu('changed').map((item) => [item.status, item.label]), [
      ['approved', 'Approve again'],
      ['ready', 'Mark ready for review'],
      [null, 'Clear review status'],
    ]);
  });
});

describe('artboard review mark', () => {
  it('shows nothing without a status', () => {
    assert.equal(reviewMark('none'), null);
  });

  it('names each status beside the title', () => {
    assert.deepEqual(reviewMark('ready'), { label: 'Ready for review', tone: 'pending' });
    assert.deepEqual(reviewMark('approved'), { label: 'Approved', tone: 'approved' });
    // An edit after the approval never keeps it looking approved.
    assert.deepEqual(reviewMark('changed'), { label: 'Changed since approved', tone: 'changed' });
  });
});
