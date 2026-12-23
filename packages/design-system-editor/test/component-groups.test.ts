import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupComponents } from '../src/lib/component-groups.ts';
import { createGroupsStore } from '../src/state/groups.ts';

const component = (name: string, group?: string, page = false) => ({ name, group, page }) as never;

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  } as Storage;
}

test('120 components fall into 9 groups, ungrouped ones into the default groups', () => {
  const many = Array.from({ length: 120 }, (_, i) => component(`C${i}`, i % 9 === 7 ? undefined : `G${i % 9}`, false));
  const groups = groupComponents(many);
  assert.equal(groups.length, 9);
  assert.equal(groups.reduce((n, g) => n + g.components.length, 0), 120);
  assert.ok(groups.some((g) => g.name === 'Components'));
  assert.deepEqual(groupComponents([component('A'), component('B', undefined, true), component('C', 'Components')]).map((g) => [g.name, g.components.length]), [['Components', 2], ['Pages', 1]]);
});

test('collapsed groups and the sidebar tree are remembered per artifact', () => {
  const storage = memory();
  const first = createGroupsStore(() => storage);
  first.getState().load('a');
  first.getState().toggle('Forms');
  first.getState().toggle('Nav', true); // already expanded: nothing changes
  first.getState().setOpen(true);
  first.getState().load('b');
  assert.deepEqual([first.getState().collapsed, first.getState().open], [[], false]);
  first.getState().collapseAll(['X', 'Y']);
  const second = createGroupsStore(() => storage);
  second.getState().load('a');
  assert.deepEqual([second.getState().collapsed, second.getState().open], [['Forms'], true]);
  second.getState().load('b');
  assert.deepEqual(second.getState().collapsed, ['X', 'Y']);
  second.getState().expandAll();
  assert.deepEqual(second.getState().collapsed, []);
});

test('corrupt or blocked storage starts expanded and still toggles', () => {
  const storage = memory();
  storage.setItem('open-artifacts-design-system:groups:a', '{"collapsed":"nope"}');
  const store = createGroupsStore(() => storage);
  store.getState().load('a');
  assert.deepEqual(store.getState().collapsed, []);
  const blocked = createGroupsStore(() => {
    throw new Error('blocked');
  });
  blocked.getState().load('a');
  blocked.getState().toggle('Forms');
  assert.deepEqual(blocked.getState().collapsed, ['Forms']);
});
