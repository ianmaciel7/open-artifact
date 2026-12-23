import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createDragSettle } from '../src/drag-settle.ts';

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
