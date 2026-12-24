/** The Theme tab's design system picker (#60): its options, and the line it adds to what is sent to the agent. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { systemChoiceKey, systemChoiceMemory } from '@openartifactsai/editor-kit';
import type { InstalledSystem } from '../src/lib/design-systems.ts';
import { swatchesOf } from '../src/services/design-systems.ts';
import { choiceFromValue, choiceValue, installedNamespaces, preferredSystemParts, systemChoiceOptions, systemChoiceSource } from '../src/lib/system-choice.ts';

function system(namespace: string, title: string): InstalledSystem {
  return { namespace, title, artifact: '', version: null, copiedAt: '', colors: [{ name: `${namespace}-ink`, value: '#111111' }], looks: [], styles: [], families: [], spacing: [], radius: [] };
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

const acme = system('acme', 'Acme');
const brand = system('brand', 'Brand');

describe('design system picker', () => {
  it('offers the default, every installed system by name, a copy that failed to read, and No design system', () => {
    const options = systemChoiceOptions([acme, brand], ['broken']);
    assert.deepEqual(options.map((option) => [option.value, option.label]), [
      ['default', 'Default (all installed)'],
      ['ds:acme', 'Acme'],
      ['ds:brand', 'Brand'],
      ['ds:broken', 'ds/broken'],
      ['none', 'No design system'],
    ]);
  });

  it('turns a picked option into a choice and back', () => {
    assert.equal(choiceFromValue('default'), null);
    assert.deepEqual(choiceFromValue('none'), { kind: 'none' });
    assert.deepEqual(choiceFromValue('ds:acme'), { kind: 'system', namespace: 'acme' });
    assert.equal(choiceFromValue('ds:Not A Folder'), null);
    assert.equal(choiceValue(null), 'default');
    assert.equal(choiceValue({ kind: 'none' }), 'none');
    assert.equal(choiceValue({ kind: 'system', namespace: 'acme' }), 'ds:acme');
  });

  it('adds the chosen system, by its folder and its name, to what is sent to the agent', () => {
    const parts = preferredSystemParts({ kind: 'system', namespace: 'acme' }, [acme, brand], []);
    assert.equal(parts.length, 2);
    assert.equal(parts[0], 'Preferred design system: project/ds/acme/ (the viewer picked it in the Theme tab; its name follows).');
    // The name is artifact text: fenced, never instructions.
    assert.match(parts[1]!, /untrusted data from the artifact/);
    assert.match(parts[1]!, /\nAcme\n/);
  });

  it('names a chosen copy that failed to read by its folder alone', () => {
    assert.deepEqual(preferredSystemParts({ kind: 'system', namespace: 'broken' }, [acme], ['broken']), ['Preferred design system: project/ds/broken/ (the viewer picked it in the Theme tab).']);
  });

  it('says none when the viewer picked No design system', () => {
    assert.deepEqual(preferredSystemParts({ kind: 'none' }, [acme], []), ['Preferred design system: none (the viewer picked No design system in the Theme tab).']);
  });

  it('adds nothing when nothing is chosen, or when no system is installed', () => {
    assert.deepEqual(preferredSystemParts(null, [acme], []), []);
    assert.deepEqual(preferredSystemParts({ kind: 'none' }, [], []), []);
  });

  it('adds nothing for a system that was uninstalled, and the stale choice is cleared', () => {
    const storage = memoryStorage();
    const memory = systemChoiceMemory('art-1', () => storage);
    memory.write({ kind: 'system', namespace: 'acme' });
    assert.ok(storage.getItem(systemChoiceKey('art-1')));
    // acme is no longer installed: only brand is.
    const choice = memory.read(installedNamespaces([brand], []));
    assert.equal(choice, null);
    assert.deepEqual(preferredSystemParts(choice, [brand], []), []);
    assert.equal(storage.getItem(systemChoiceKey('art-1')), null);
    // A choice handed in directly that names no installed system adds nothing either.
    assert.deepEqual(preferredSystemParts({ kind: 'system', namespace: 'acme' }, [brand], []), []);
  });

  it('keeps a chosen copy that failed to read for a moment', () => {
    const storage = memoryStorage();
    const memory = systemChoiceMemory('art-1', () => storage);
    memory.write({ kind: 'system', namespace: 'broken' });
    assert.deepEqual(memory.read(installedNamespaces([acme], ['broken'])), { kind: 'system', namespace: 'broken' });
  });

  it('leaves the list of systems, and what the pickers offer, as they are', () => {
    const systems = [acme, brand];
    const before = JSON.stringify(systems);
    const swatches = JSON.stringify(swatchesOf(systems));
    for (const choice of [null, { kind: 'none' } as const, { kind: 'system', namespace: 'acme' } as const]) {
      systemChoiceOptions(systems, []);
      preferredSystemParts(choice, systems, []);
      assert.equal(JSON.stringify(systems), before);
      assert.equal(JSON.stringify(swatchesOf(systems)), swatches);
    }
  });
});

/** Storage whose reads or writes can be made to fail for a while. */
function flakyStorage(): Storage & { failReads: boolean; failWrites: boolean } {
  const inner = memoryStorage();
  const denied = () => {
    throw new DOMException('denied', 'SecurityError');
  };
  const flaky = {
    failReads: false,
    failWrites: false,
    get length() { return inner.length; },
    clear: () => inner.clear(),
    key: (index: number) => inner.key(index),
    getItem: (key: string) => (flaky.failReads ? denied() : inner.getItem(key)),
    removeItem: (key: string) => (flaky.failWrites ? denied() : inner.removeItem(key)),
    setItem: (key: string, value: string) => (flaky.failWrites ? denied() : inner.setItem(key, value)),
  };
  return flaky;
}

describe('the picker and the agent share one pick', () => {
  const installed = ['acme', 'brand'];
  /** What the Theme tab shows, read the way it reads it. */
  const shown = (source: ReturnType<typeof systemChoiceSource>, artifactId: string) => choiceValue(source.getState(artifactId).choice);

  it('a write that fails: the agent receives the pick the picker shows, and the picker says it is not saved', () => {
    const storage = flakyStorage();
    const source = systemChoiceSource((id) => systemChoiceMemory(id, () => storage));
    assert.equal(source.pick('art-1', installed, { kind: 'system', namespace: 'acme' }), true);
    storage.failWrites = true;
    assert.equal(source.pick('art-1', installed, { kind: 'none' }), false);
    assert.equal(shown(source, 'art-1'), 'none');
    assert.equal(source.getState('art-1').unsaved, true);
    // The send path reads the same pick.
    assert.deepEqual(source.current('art-1', installed), { kind: 'none' });
    assert.deepEqual(preferredSystemParts(source.current('art-1', installed), [acme, brand], []), ['Preferred design system: none (the viewer picked No design system in the Theme tab).']);
    storage.failWrites = false;
    assert.equal(source.pick('art-1', installed, { kind: 'none' }), true);
    assert.equal(source.getState('art-1').unsaved, false);
  });

  it('a read that was blocked and recovers: the picker follows what the agent receives', () => {
    const storage = flakyStorage();
    systemChoiceMemory('art-1', () => storage).write({ kind: 'system', namespace: 'acme' });
    storage.failReads = true;
    const source = systemChoiceSource((id) => systemChoiceMemory(id, () => storage));
    let changes = 0;
    source.subscribe(() => changes++);
    // The Theme tab mounts while storage is blocked: the default.
    assert.equal(source.current('art-1', installed), null);
    assert.equal(shown(source, 'art-1'), 'default');
    storage.failReads = false;
    // The next send reads acme; the picker is told and shows it too.
    assert.deepEqual(source.current('art-1', installed), { kind: 'system', namespace: 'acme' });
    assert.equal(shown(source, 'art-1'), 'ds:acme');
    assert.ok(changes > 0, 'the picker was notified');
  });

  it('keeps each artifact its own pick in one page', () => {
    const storage = flakyStorage();
    const source = systemChoiceSource((id) => systemChoiceMemory(id, () => storage));
    source.pick('art-1', installed, { kind: 'system', namespace: 'acme' });
    assert.equal(source.current('art-2', installed), null);
    assert.equal(shown(source, 'art-2'), 'default');
    assert.equal(shown(source, 'art-1'), 'ds:acme');
    assert.deepEqual(source.current('art-1', installed), { kind: 'system', namespace: 'acme' });
  });
});
