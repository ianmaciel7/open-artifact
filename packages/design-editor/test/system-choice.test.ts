/** The Theme tab's design system picker (#60): its options, and the line it adds to what is sent to the agent. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { systemChoiceKey, systemChoiceMemory } from '@openartifactsai/editor-kit';
import type { InstalledSystem } from '../src/lib/design-systems.ts';
import { swatchesOf } from '../src/services/design-systems.ts';
import { choiceFromValue, choiceValue, installedNamespaces, preferredSystemParts, systemChoiceOptions } from '../src/lib/system-choice.ts';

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
