import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyOverflow, type OverflowMeasurement } from '../src/lib/layout-overflow.ts';

const measurement: OverflowMeasurement = {
  clientWidth: 100, clientHeight: 100, scrollWidth: 100, scrollHeight: 100,
  overflowX: 'visible', overflowY: 'auto',
};

describe('layout overflow evidence', () => {
  it('ignores fitting content and rounding tolerance', () => {
    assert.deepEqual(classifyOverflow({ ...measurement, scrollWidth: 101 }), []);
  });
  it('distinguishes visible overflow from scrollable content', () => {
    assert.deepEqual(classifyOverflow({ ...measurement, scrollWidth: 120, scrollHeight: 150 }), [
      { axis: 'x', excess: 20, behavior: 'visible' },
      { axis: 'y', excess: 50, behavior: 'scrollable' },
    ]);
  });
  it('classifies clipping without declaring a defect', () => {
    for (const overflowX of ['hidden', 'clip']) {
      assert.deepEqual(classifyOverflow({ ...measurement, scrollWidth: 120, overflowX }), [
        { axis: 'x', excess: 20, behavior: 'clipped' },
      ]);
    }
  });
  it('skips unavailable geometry and rejects invalid tolerance', () => {
    assert.deepEqual(classifyOverflow({ ...measurement, clientWidth: 0, scrollWidth: 120, clientHeight: NaN }), []);
    assert.throws(() => classifyOverflow(measurement, -1), RangeError);
  });
});
