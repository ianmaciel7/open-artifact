import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { previewFrameState, previewMarkup } from '../src/lib/preview-frame-state.ts';

describe('previewMarkup', () => {
  it('drops the card marker on line 1', () => {
    assert.equal(previewMarkup('<!-- @dsCard group="Actions" height=80 -->\n<button>Go</button>'), '<button>Go</button>');
  });

  it('keeps markup without a marker', () => {
    assert.equal(previewMarkup('<button>Go</button>'), '<button>Go</button>');
  });
});

describe('previewFrameState', () => {
  it('has no preview when the file is missing', () => {
    assert.deepEqual(previewFrameState(undefined, true, 120, 700), { hasPreview: false, shouldMount: false, rowHeight: 120 });
  });

  it('has no preview when the file is empty or only whitespace', () => {
    assert.deepEqual(previewFrameState('', true, 120, 700), { hasPreview: false, shouldMount: false, rowHeight: 120 });
    assert.deepEqual(previewFrameState(' \n\t ', true, 120, 700), { hasPreview: false, shouldMount: false, rowHeight: 120 });
  });

  it('has no preview when the file holds only the card marker', () => {
    assert.deepEqual(previewFrameState('<!-- @dsCard group="Actions" height=80 -->\n', true, 80, 700), { hasPreview: false, shouldMount: false, rowHeight: 80 });
  });

  it('waits to mount until the card is near, keeping a height it already measured', () => {
    assert.deepEqual(previewFrameState('<div>Button</div>', false, 120, 0), { hasPreview: true, shouldMount: false, rowHeight: 120 });
    assert.deepEqual(previewFrameState('<div>Button</div>', false, 120, 700), { hasPreview: true, shouldMount: false, rowHeight: 700 });
  });

  it('grows to the content, never below the minimum', () => {
    assert.deepEqual(previewFrameState('<div>Button</div>', true, 120, 700), { hasPreview: true, shouldMount: true, rowHeight: 700 });
    assert.deepEqual(previewFrameState('<div>Button</div>', true, 200, 80), { hasPreview: true, shouldMount: true, rowHeight: 200 });
  });
});
