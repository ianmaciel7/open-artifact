/**
 * The design system chosen for an artifact is remembered on this device (#60, T60-2): in the browser's storage, one key
 * per artifact, never on the server. A choice whose system is no longer installed reads as the default and its key is
 * dropped; storage that is blocked or throws leaves the editor working without remembering.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SYSTEM_CHOICE_PREFIX, systemChoiceKey, systemChoiceMemory, type SystemChoice } from '../src/system-choice.ts';

/** A browser `Storage` held in a map (one device). */
function deviceStorage(): Storage & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => void entries.delete(key),
    setItem: (key, value) => void entries.set(key, String(value)),
  };
}

/** Storage the browser blocks: every access throws (as Safari's private mode or a denied site setting can). */
function blockedStorage(): Storage {
  const fail = (): never => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

const acme: SystemChoice = { kind: 'system', namespace: 'acme' };

test('the same device remembers the choice for the artifact', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  // A new page on the same device (the editor reloaded) reads it back.
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme', 'other']), acme);
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), acme, 'still there after a second read');
});

test('No design system is remembered as a choice of its own, apart from no choice', () => {
  const device = deviceStorage();
  const memory = systemChoiceMemory('art_1', () => device);
  assert.equal(memory.read(['acme']), null, 'nothing chosen yet: the default applies');
  memory.write({ kind: 'none' });
  assert.deepEqual(memory.read(['acme']), { kind: 'none' });
  memory.write(null);
  assert.equal(memory.read(['acme']), null, 'clearing the choice goes back to the default');
  assert.equal(device.entries.size, 0, 'and leaves no key behind');
});

test('another device does not see the choice (nothing is sent to the server)', () => {
  systemChoiceMemory('art_1', () => deviceStorage()).write(acme);
  assert.equal(systemChoiceMemory('art_1', () => deviceStorage()).read(['acme']), null);
});

test('two artifacts do not share a choice', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  systemChoiceMemory('art_2', () => device).write({ kind: 'none' });
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), acme);
  assert.deepEqual(systemChoiceMemory('art_2', () => device).read(['acme']), { kind: 'none' });
  assert.equal(systemChoiceMemory('art_3', () => device).read(['acme']), null, 'a third artifact has chosen nothing');
  assert.notEqual(systemChoiceKey('art_1'), systemChoiceKey('art_2'));
  // Clearing one leaves the other.
  systemChoiceMemory('art_1', () => device).write(null);
  assert.deepEqual(systemChoiceMemory('art_2', () => device).read(['acme']), { kind: 'none' });
});

test('a system that is no longer installed falls back to the default and drops the stale key', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  systemChoiceMemory('art_2', () => device).write(acme);
  assert.equal(systemChoiceMemory('art_1', () => device).read(['other']), null, 'acme was removed from art_1');
  assert.equal(device.entries.has(systemChoiceKey('art_1')), false, 'its key is gone');
  assert.equal(device.entries.has(systemChoiceKey('art_2')), true, 'another artifact keeps its own');
  // Installing acme again later does not bring the dropped choice back.
  assert.equal(systemChoiceMemory('art_1', () => device).read(['acme']), null);
  // With nothing installed at all, a chosen system is stale too; No design system still stands.
  systemChoiceMemory('art_1', () => device).write({ kind: 'none' });
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read([]), { kind: 'none' });
  assert.equal(systemChoiceMemory('art_2', () => device).read([]), null);
});

test('a system is matched by its exact namespace, never by a similar one', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  assert.equal(systemChoiceMemory('art_1', () => device).read(['Acme', 'acme-2']), null);
  assert.equal(device.entries.size, 0);
});

test('a stored value that is not a choice reads as the default and is dropped', () => {
  for (const raw of ['not json', '"acme"', '{"kind":"system"}', '{"kind":"system","namespace":""}', '{"kind":"system","namespace":"../x"}', '{"kind":"all"}', 'null', '[]']) {
    const device = deviceStorage();
    device.setItem(systemChoiceKey('art_1'), raw);
    assert.equal(systemChoiceMemory('art_1', () => device).read(['acme', '../x']), null, raw);
    assert.equal(device.entries.size, 0, `${raw} is dropped`);
  }
});

test('storage that is blocked or throws: the editor carries on, holding the pick for this page only', () => {
  const memory = systemChoiceMemory('art_1', blockedStorage);
  assert.equal(memory.write(acme), false, 'the write says it was not kept');
  // This page still holds the pick (the picker and the agent agree), but the next visit starts from the default.
  assert.deepEqual(memory.read(['acme']), acme);
  assert.equal(systemChoiceMemory('art_1', blockedStorage).read(['acme']), null);
  assert.equal(memory.write(null), false);
  assert.equal(memory.read(['acme']), null);
  // No storage at all (a page with none, or a test without a DOM).
  const none = systemChoiceMemory('art_1', () => undefined);
  assert.equal(none.write(acme), false);
  assert.deepEqual(none.read(['acme']), acme);
  assert.equal(systemChoiceMemory('art_1', () => undefined).read(['acme']), null);
  // A getter that itself throws (reading `localStorage` can throw where it is blocked).
  const throwing = systemChoiceMemory('art_1', () => {
    throw new DOMException('denied', 'SecurityError');
  });
  assert.equal(throwing.write(acme), false);
  assert.deepEqual(throwing.read(['acme']), acme);
  assert.equal(systemChoiceMemory('art_1', () => {
    throw new DOMException('denied', 'SecurityError');
  }).read(['acme']), null);
});

test('a read that fails for a moment keeps the saved choice for the next read', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  // Reading throws for a moment (the browser briefly denies it) while removing still works.
  const getItem = device.getItem;
  device.getItem = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  assert.equal(systemChoiceMemory('art_1', () => device).read(['acme']), null, 'unreadable: the default applies for now');
  assert.equal(device.entries.has(systemChoiceKey('art_1')), true, 'but the key is kept');
  device.getItem = getItem;
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), acme, 'once readable again, the choice is back');
});

test('a full storage keeps the earlier choice rather than failing', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  const full: Storage = {
    ...device,
    get length() {
      return device.length;
    },
    getItem: (key) => device.getItem(key),
    removeItem: (key) => device.removeItem(key),
    setItem: () => {
      throw new DOMException('quota', 'QuotaExceededError');
    },
  };
  assert.doesNotThrow(() => systemChoiceMemory('art_1', () => full).write({ kind: 'none' }));
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), acme);
});

test('the key names the artifact under one prefix', () => {
  assert.equal(systemChoiceKey('art_1'), `${SYSTEM_CHOICE_PREFIX}art_1`);
  assert.match(SYSTEM_CHOICE_PREFIX, /^open-artifacts\./);
});

test('a write that fails: this page reads the new pick, the stored one stays for the next visit', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  const memory = systemChoiceMemory('art_1', () => device);
  assert.deepEqual(memory.read(['acme']), acme);
  const setItem = device.setItem;
  device.setItem = () => {
    throw new DOMException('quota', 'QuotaExceededError');
  };
  assert.equal(memory.write({ kind: 'none' }), false);
  assert.deepEqual(memory.read(['acme']), { kind: 'none' }, 'the pick shown is the pick read');
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), acme, 'storage still holds the earlier one');
  device.setItem = setItem;
  assert.equal(memory.write({ kind: 'none' }), true);
  assert.deepEqual(systemChoiceMemory('art_1', () => device).read(['acme']), { kind: 'none' });
});

test('one memory: a read that fails is not held, so the stored pick is read once storage recovers', () => {
  const device = deviceStorage();
  systemChoiceMemory('art_1', () => device).write(acme);
  const memory = systemChoiceMemory('art_1', () => device);
  const getItem = device.getItem;
  device.getItem = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  assert.equal(memory.read(['acme']), null);
  device.getItem = getItem;
  assert.deepEqual(memory.read(['acme']), acme);
  // A held pick whose system goes is dropped from the page and from storage.
  assert.equal(memory.read(['other']), null);
  assert.equal(device.entries.has(systemChoiceKey('art_1')), false);
  assert.equal(memory.read(['acme']), null, 'it does not come back');
});

test('multi-tab: Tab A sees Tab B changes and never wipes Tab B pick when Tab A old pick is uninstalled', () => {
  const device = deviceStorage();
  const tabA = systemChoiceMemory('art_1', () => device);
  const tabB = systemChoiceMemory('art_1', () => device);
  const brand: SystemChoice = { kind: 'system', namespace: 'brand' };

  tabA.write(acme);
  assert.deepEqual(tabA.read(['acme', 'brand']), acme);
  // Tab B picks brand in the same browser profile.
  tabB.write(brand);
  // Tab A picks up brand on its next read.
  assert.deepEqual(tabA.read(['acme', 'brand']), brand);
  // Even if acme is later uninstalled, Tab A must keep Tab B's valid brand pick.
  assert.deepEqual(tabA.read(['brand']), brand);
  assert.deepEqual(JSON.parse(device.getItem(systemChoiceKey('art_1'))!), brand);

  // If Tab B clears the key, Tab A sees default.
  tabB.write(null);
  assert.equal(tabA.read(['brand']), null);
});

test('multi-tab: an unpersisted failed write never wipes another tab valid pick when its system is uninstalled', () => {
  const device = deviceStorage();
  const tabA = systemChoiceMemory('art_1', () => device);
  const tabB = systemChoiceMemory('art_1', () => device);
  const brand: SystemChoice = { kind: 'system', namespace: 'brand' };

  tabB.write(brand);
  const setItem = device.setItem;
  const removeItem = device.removeItem;
  let removed = false;
  device.setItem = () => {
    throw new DOMException('quota', 'QuotaExceededError');
  };
  device.removeItem = (key) => {
    removed = true;
    removeItem(key);
  };
  // Tab A tries to pick acme, fails to persist it.
  assert.equal(tabA.write(acme), false);
  assert.deepEqual(tabA.read(['acme', 'brand']), acme, 'still held locally while acme is installed');

  // acme is uninstalled: Tab A drops its unpersisted pick without clearing storage and adopts Tab B's brand.
  assert.deepEqual(tabA.read(['brand']), brand);
  assert.equal(removed, false, 'did not call removeItem blindly');
  assert.deepEqual(JSON.parse(device.getItem(systemChoiceKey('art_1'))!), brand);

  // If Tab A has a failed write and receives a storage sync signal, it adopts Tab B's value immediately.
  assert.equal(tabA.write({ kind: 'none' }), false);
  assert.deepEqual(tabA.read(['brand']), { kind: 'none' });
  tabA.sync?.();
  assert.deepEqual(tabA.read(['brand']), brand);
  device.setItem = setItem;
  device.removeItem = removeItem;
});

test('multi-tab: dropping an unpersisted pick still cleans storage when storage actually holds that uninstalled system', () => {
  const device = deviceStorage();
  const tabA = systemChoiceMemory('art_1', () => device);
  // Storage already holds acme (which will be uninstalled).
  tabA.write(acme);
  const setItem = device.setItem;
  device.setItem = () => {
    throw new DOMException('quota', 'QuotaExceededError');
  };
  // Unpersisted write of acme again.
  assert.equal(tabA.write(acme), false);
  device.setItem = setItem;
  assert.equal(tabA.read(['brand']), null);
  assert.equal(device.entries.has(systemChoiceKey('art_1')), false, 'removed because storage actually held acme');
});

test('compare-and-clear does not remove a newer pick written between getItem and removeItem', () => {
  const device = deviceStorage();
  const key = systemChoiceKey('art_1');
  const brand: SystemChoice = { kind: 'system', namespace: 'brand' };
  device.setItem(key, JSON.stringify(acme));
  let swapped = false;
  const origGetItem = device.getItem;
  const origRemoveItem = device.removeItem;
  let removed = false;
  device.getItem = (k) => {
    const val = origGetItem(k);
    // Simulate Tab B writing brand right after Tab A's first read sees acme.
    if (!swapped && k === key && val === JSON.stringify(acme)) {
      swapped = true;
      device.setItem(key, JSON.stringify(brand));
    }
    return val;
  };
  device.removeItem = (k) => {
    removed = true;
    origRemoveItem(k);
  };
  assert.equal(systemChoiceMemory('art_1', () => device).read(['brand']), null);
  assert.equal(removed, false, 'compare-and-clear aborted because storage changed');
  assert.deepEqual(JSON.parse(origGetItem(key)!), brand);
});

test('transient getItem failure after a persisted read keeps the valid pick and drops an uninstalled pick without clearing storage', () => {
  const device = deviceStorage();
  const memory = systemChoiceMemory('art_1', () => device);
  memory.write(acme);
  const getItem = device.getItem;
  device.getItem = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  assert.deepEqual(memory.read(['acme']), acme, 'kept locally while still installed');
  assert.equal(memory.read(['other']), null, 'dropped locally once uninstalled');
  assert.equal(device.entries.has(systemChoiceKey('art_1')), true, 'storage key was not cleared during unreadable window');
  device.getItem = getItem;
  // Once readable again, storage is checked and the uninstalled acme key is dropped.
  assert.equal(memory.read(['other']), null);
  assert.equal(device.entries.has(systemChoiceKey('art_1')), false);
});
