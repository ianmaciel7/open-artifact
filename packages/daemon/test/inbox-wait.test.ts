import { held } from './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InboxMessage } from '@openartifactsai/protocol';
import { Inbox } from '../src/inbox.ts';

function spyAbortSignal(): {
  controller: AbortController;
  added: Array<EventListenerOrEventListenerObject>;
  removed: Array<EventListenerOrEventListenerObject>;
} {
  const controller = new AbortController();
  const { signal } = controller;
  const realAdd = signal.addEventListener.bind(signal);
  const realRemove = signal.removeEventListener.bind(signal);
  const added: Array<EventListenerOrEventListenerObject> = [];
  const removed: Array<EventListenerOrEventListenerObject> = [];
  signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
    if (type === 'abort' && listener) added.push(listener);
    realAdd(type, listener, options);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
    if (type === 'abort' && listener) removed.push(listener);
    realRemove(type, listener, options);
  }) as typeof signal.removeEventListener;
  return { controller, added, removed };
}

test('inbox.wait: pre-aborted signal returns [] without consuming queued messages', async () => {
  const inbox = new Inbox();
  const key = 'wait-pre-aborted';
  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'queued-1' }), { taken: false });
  const controller = new AbortController();
  controller.abort();

  assert.deepEqual(await inbox.wait(key, 5000, controller.signal), []);
  assert.equal(inbox.waiting(key), false);
  assert.deepEqual(
    inbox.peek(key).map((m) => m.text),
    ['queued-1'],
    'queued message stays on disk',
  );
  // Drain so this key does not leak into other tests sharing TEST_HOME.
  assert.equal(inbox.take(key).length, 1);
});

test('inbox.wait: aborting after append delivery does not drop a subsequent waiter', async () => {
  const inbox = new Inbox();
  const key = 'wait-stale-after-append';
  const controllerA = new AbortController();
  const waiterA = inbox.wait(key, 5000, controllerA.signal);
  assert.equal(inbox.waiting(key), true);

  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'msg-a' }), { taken: true });
  assert.deepEqual(
    (await waiterA).map((m) => m.text),
    ['msg-a'],
  );

  const waiterB = inbox.wait(key, 5000);
  assert.equal(inbox.waiting(key), true);
  controllerA.abort();
  assert.equal(inbox.waiting(key), true, 'stale abort must not remove waiter B');

  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'msg-b' }), { taken: true });
  assert.deepEqual(
    (await waiterB).map((m) => m.text),
    ['msg-b'],
  );
  assert.equal(inbox.waiting(key), false);
});

test('inbox.wait: aborting after timeout does not drop a subsequent waiter', async () => {
  const inbox = new Inbox();
  const key = 'wait-stale-after-timeout';
  const controllerA = new AbortController();
  const waiterA = inbox.wait(key, 20, controllerA.signal);
  assert.deepEqual(await held(waiterA), []);

  const waiterB = inbox.wait(key, 5000);
  assert.equal(inbox.waiting(key), true);
  controllerA.abort();
  assert.equal(inbox.waiting(key), true, 'stale abort after timeout must not remove waiter B');

  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'msg-b' }), { taken: true });
  assert.deepEqual(
    (await waiterB).map((m) => m.text),
    ['msg-b'],
  );
  assert.equal(inbox.waiting(key), false);
});

test('inbox.wait: aborting after giveBack delivery does not drop a subsequent waiter', async () => {
  const inbox = new Inbox();
  const key = 'wait-stale-after-giveback';
  const controllerA = new AbortController();
  const waiterA = inbox.wait(key, 5000, controllerA.signal);
  const returned: InboxMessage[] = [{ kind: 'wake', text: 'returned-a', at: new Date().toISOString() }];
  inbox.giveBack(key, returned);
  assert.deepEqual(
    (await waiterA).map((m) => m.text),
    ['returned-a'],
  );

  const waiterB = inbox.wait(key, 5000);
  assert.equal(inbox.waiting(key), true);
  controllerA.abort();
  assert.equal(inbox.waiting(key), true, 'stale abort after giveBack must not remove waiter B');

  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'msg-b' }), { taken: true });
  assert.deepEqual(
    (await waiterB).map((m) => m.text),
    ['msg-b'],
  );
  assert.equal(inbox.waiting(key), false);
});

test('inbox.wait: aborting one concurrent waiter leaves the other waiter intact', async () => {
  const inbox = new Inbox();
  const key = 'wait-concurrent';
  const controllerA = new AbortController();
  const waiterA = inbox.wait(key, 5000, controllerA.signal);
  const waiterB = inbox.wait(key, 5000);
  assert.equal(inbox.waiting(key), true);

  controllerA.abort();
  assert.deepEqual(await waiterA, []);
  assert.equal(inbox.waiting(key), true, 'waiter B stays registered after waiter A aborts');

  assert.deepEqual(inbox.append(key, { kind: 'wake', text: 'msg-b' }), { taken: true });
  assert.deepEqual(
    (await waiterB).map((m) => m.text),
    ['msg-b'],
  );
  assert.equal(inbox.waiting(key), false);
});

test('inbox.wait: aborting one key does not affect a waiter on another key', async () => {
  const inbox = new Inbox();
  const key1 = 'wait-iso-1';
  const key2 = 'wait-iso-2';
  const controller1 = new AbortController();
  const waiter1 = inbox.wait(key1, 5000, controller1.signal);
  const waiter2 = inbox.wait(key2, 5000);

  controller1.abort();
  assert.deepEqual(await waiter1, []);
  assert.equal(inbox.waiting(key1), false);
  assert.equal(inbox.waiting(key2), true);

  assert.deepEqual(inbox.append(key2, { kind: 'wake', text: 'for-key-2' }), { taken: true });
  assert.deepEqual(
    (await waiter2).map((m) => m.text),
    ['for-key-2'],
  );
  assert.equal(inbox.waiting(key2), false);
});

test('inbox.wait: removes abort listener on delivery and on timeout', async () => {
  const inbox = new Inbox();

  const deliveryKey = 'wait-cleanup-delivery';
  const deliverySpy = spyAbortSignal();
  const deliveryWait = inbox.wait(deliveryKey, 5000, deliverySpy.controller.signal);
  assert.equal(deliverySpy.added.length, 1);
  assert.deepEqual(inbox.append(deliveryKey, { kind: 'wake', text: 'delivered' }), { taken: true });
  assert.deepEqual(
    (await deliveryWait).map((m) => m.text),
    ['delivered'],
  );
  assert.deepEqual(deliverySpy.removed, deliverySpy.added, 'abort listener removed on delivery');

  const timeoutKey = 'wait-cleanup-timeout';
  const timeoutSpy = spyAbortSignal();
  const timeoutWait = inbox.wait(timeoutKey, 20, timeoutSpy.controller.signal);
  assert.equal(timeoutSpy.added.length, 1);
  assert.deepEqual(await held(timeoutWait), []);
  assert.deepEqual(timeoutSpy.removed, timeoutSpy.added, 'abort listener removed on timeout');
});
