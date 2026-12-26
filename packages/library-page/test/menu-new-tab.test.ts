/**
 * Unit tests for NewTabItem's deferred close/focus timer cleanup helper.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDeferredClose } from '../src/components/deferred-close.ts';

type TimerId = ReturnType<typeof setTimeout>;

function makeFakeTimers() {
  let nextId = 1;
  const scheduled = new Map<TimerId, () => void>();
  const cleared: TimerId[] = [];
  const setTimer = (fn: () => void): TimerId => {
    const id = nextId++ as unknown as TimerId;
    scheduled.set(id, fn);
    return id;
  };
  const clearTimer = (id: TimerId): void => {
    cleared.push(id);
    scheduled.delete(id);
  };
  return { setTimer, clearTimer, scheduled, cleared };
}

describe('createDeferredClose', () => {
  it('runs the scheduled close and focus action asynchronously', async () => {
    const events: string[] = [];
    const deferred = createDeferredClose();
    let done!: () => void;
    const finished = new Promise<void>((resolve) => {
      done = resolve;
    });

    const onClose = () => events.push('close');
    const anchor = {
      focus(options?: { preventScroll?: boolean }) {
        events.push(`focus:${Boolean(options?.preventScroll)}`);
      },
    };

    deferred.schedule(() => {
      onClose();
      anchor.focus({ preventScroll: true });
      done();
    });

    assert.deepEqual(events, []);
    await finished;
    assert.deepEqual(events, ['close', 'focus:true']);
  });

  it('prevents execution and calls clearTimer when cancelled before firing', () => {
    const fake = makeFakeTimers();
    const deferred = createDeferredClose(fake.setTimer, fake.clearTimer);
    let ran = 0;

    deferred.schedule(() => {
      ran++;
    });
    assert.equal(fake.scheduled.size, 1);
    const [id] = [...fake.scheduled.keys()];

    deferred.cancel();
    assert.deepEqual(fake.cleared, [id]);
    assert.equal(fake.scheduled.size, 0);
    assert.equal(ran, 0);

    // Calling cancel() again when nothing is pending is a no-op.
    deferred.cancel();
    assert.deepEqual(fake.cleared, [id]);
  });

  it('cancels the first callback when a second action is scheduled', () => {
    const fake = makeFakeTimers();
    const deferred = createDeferredClose(fake.setTimer, fake.clearTimer);
    const calls: string[] = [];

    deferred.schedule(() => calls.push('first'));
    const [firstId] = [...fake.scheduled.keys()];

    deferred.schedule(() => calls.push('second'));
    const activeIds = [...fake.scheduled.keys()];
    assert.deepEqual(fake.cleared, [firstId]);
    assert.equal(activeIds.length, 1);

    const secondCb = fake.scheduled.get(activeIds[0]!)!;
    secondCb();
    assert.deepEqual(calls, ['second']);
  });

  it('ignores a stale timer callback executed after cancel via token guard', () => {
    const fake = makeFakeTimers();
    const deferred = createDeferredClose(fake.setTimer, fake.clearTimer);
    let ran = 0;

    deferred.schedule(() => {
      ran++;
    });
    const [firstId, firstCb] = [...fake.scheduled.entries()][0]!;

    deferred.cancel();
    assert.deepEqual(fake.cleared, [firstId]);

    // Simulate a timer callback that still fires after clearTimer.
    firstCb();
    assert.equal(ran, 0);

    // Scheduling a newer timer and firing the stale one must neither run the stale
    // callback nor drop the active timer handle before cancel().
    deferred.schedule(() => {
      ran += 10;
    });
    const [secondId] = [...fake.scheduled.keys()];
    firstCb();
    assert.equal(ran, 0);

    deferred.cancel();
    assert.deepEqual(fake.cleared, [firstId, secondId]);
    assert.equal(ran, 0);
  });
});
