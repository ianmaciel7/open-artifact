import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createDragSettle, isDragCancellation } from '../src/drag-settle.ts';

describe('createDragSettle', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  it('runs at 200 ms when no new drag starts', () => {
    const clear = mock.fn();
    createDragSettle().schedule(clear, 200);
    mock.timers.tick(199);
    assert.equal(clear.mock.callCount(), 0);
    mock.timers.tick(1);
    assert.equal(clear.mock.callCount(), 1);
  });

  it('does not run when cancelled at 50 ms', () => {
    const clear = mock.fn();
    const settle = createDragSettle();
    settle.schedule(clear, 200);
    mock.timers.tick(50);
    settle.cancel();
    mock.timers.tick(1000);
    assert.equal(clear.mock.callCount(), 0);
  });

  it('keeps a new drag of the same tab when it starts before the last one settled', () => {
    let dragId: string | null = null;
    const settle = createDragSettle();
    const start = (id: string) => settle.begin(() => (dragId = id));
    // The cleanup `TabStrip` schedules at the end of a drag: it clears the state of the tab it dragged.
    const end = (id: string) => settle.schedule(() => (dragId = dragId === id ? null : dragId), 200);
    start('a');
    end('a');
    mock.timers.tick(50);
    start('a');
    mock.timers.tick(1000);
    assert.equal(dragId, 'a');
  });

  it('runs only the last of two scheduled, once', () => {
    const first = mock.fn();
    const second = mock.fn();
    const settle = createDragSettle();
    settle.schedule(first, 200);
    mock.timers.tick(50);
    settle.schedule(second, 200);
    mock.timers.tick(150);
    assert.equal(first.mock.callCount(), 0);
    assert.equal(second.mock.callCount(), 0);
    mock.timers.tick(1000);
    assert.equal(first.mock.callCount(), 0);
    assert.equal(second.mock.callCount(), 1);
  });

  it('runs with no delay (reduced motion)', () => {
    const clear = mock.fn();
    createDragSettle().schedule(clear, 0);
    mock.timers.tick(0);
    assert.equal(clear.mock.callCount(), 1);
  });
});


describe('isDragCancellation', () => {
  it('ignores cancellation of another pointer while keeping the active drag', () => {
    assert.equal(isDragCancellation(11, { type: 'pointercancel', pointerId: 12 }), false);
    assert.equal(isDragCancellation(11, { type: 'pointercancel', pointerId: 11 }), true);
  });
  it('still cancels on window blur, and refuses missing pointer identity', () => {
    assert.equal(isDragCancellation(11, { type: 'blur' }), true);
    assert.equal(isDragCancellation(11, { type: 'pointercancel' }), false);
    assert.equal(isDragCancellation(11, { type: 'pointerup', pointerId: 11 }), false);
  });
});
