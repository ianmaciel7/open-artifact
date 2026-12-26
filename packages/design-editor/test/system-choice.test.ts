/** The Theme tab's design system picker (#60): its options, and the line it adds to what is sent to the agent. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DesignSystemRecord } from '@openartifactsai/design-core';
import { systemChoiceKey, systemChoiceMemory } from '@openartifactsai/editor-kit';
import type { InstalledSystem } from '../src/lib/design-systems.ts';
import { liveDesignSystems, swatchesOf, useDesignSystems } from '../src/services/design-systems.ts';
import { useDocument } from '../src/state/document.ts';
import { choiceFromValue, choiceValue, installedNamespaces, liveSystemList, preferredSystemParts, systemChoiceOptions, systemChoiceSource } from '../src/lib/system-choice.ts';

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

  it('adds the folder to a name another option also shows, so no two options read alike', () => {
    const options = systemChoiceOptions([system('acme', 'Acme'), system('acme-2', ' ACME '), system('plain', 'Plain'), system('odd', 'No design system'), system('same', 'ds/broken')], ['broken']);
    assert.deepEqual(options.map((option) => option.label), [
      'Default (all installed)',
      'Acme (ds/acme)',
      'ACME (ds/acme-2)',
      'Plain',
      'No design system (ds/odd)',
      'ds/broken (ds/same)',
      'ds/broken',
      'No design system',
    ]);
    assert.equal(new Set(options.map((option) => option.label)).size, options.length);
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

  it('clears unsaved when a stale unpersisted pick is dropped back to default or synced from another tab', () => {
    const storage = flakyStorage();
    const source = systemChoiceSource((id) => systemChoiceMemory(id, () => storage));
    storage.failWrites = true;
    assert.equal(source.pick('art-1', ['acme', 'brand'], { kind: 'system', namespace: 'acme' }), false);
    assert.equal(source.getState('art-1').unsaved, true);
    assert.equal(shown(source, 'art-1'), 'ds:acme');
    // acme is removed: the stale unpersisted pick drops and unsaved clears.
    assert.equal(source.current('art-1', ['brand']), null);
    assert.equal(shown(source, 'art-1'), 'default');
    assert.equal(source.getState('art-1').unsaved, false);

    // Another tab writes brand while this tab has an unpersisted pick: sync() adopts brand and clears unsaved.
    assert.equal(source.pick('art-1', ['acme', 'brand'], { kind: 'none' }), false);
    assert.equal(source.getState('art-1').unsaved, true);
    storage.failWrites = false;
    systemChoiceMemory('art-1', () => storage).write({ kind: 'system', namespace: 'brand' });
    assert.deepEqual(source.sync('art-1', ['acme', 'brand']), { kind: 'system', namespace: 'brand' });
    assert.equal(shown(source, 'art-1'), 'ds:brand');
    assert.equal(source.getState('art-1').unsaved, false);
  });
});

describe('live canvas.designSystems reconciliation during async reload', () => {
  const rec = (namespace: string, title: string, version: string | null = 'v1'): DesignSystemRecord => ({
    namespace,
    title,
    artifact: 'oa://ds/1',
    version,
    copiedAt: '2026-12-01T00:00:00Z',
  });

  it('uses the new record title immediately on same-folder rename while reload is in flight', () => {
    const loaded: InstalledSystem = { ...system('acme', 'Acme v1'), artifact: 'oa://ds/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };
    const live = liveSystemList([rec('acme', 'Acme Renamed', 'v2')], [loaded], []);
    assert.equal(live.missing.length, 0);
    assert.equal(live.systems[0]?.title, 'Acme Renamed');
    assert.equal(live.systems[0]?.version, 'v2');
    assert.deepEqual(
      systemChoiceOptions(live.systems, live.missing).map((o) => [o.value, o.label]),
      [
        ['default', 'Default (all installed)'],
        ['ds:acme', 'Acme Renamed'],
        ['none', 'No design system'],
      ],
    );
    const parts = preferredSystemParts({ kind: 'system', namespace: 'acme' }, live.systems, live.missing);
    assert.match(parts[1]!, /\nAcme Renamed\n/);
  });

  it('does not reuse stale tokens.name when a same-folder copy changes with an empty record title', () => {
    const loaded: InstalledSystem = { ...system('acme', 'Old Tokens Name'), artifact: 'oa://ds/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };
    const live = liveSystemList([rec('acme', '', 'v2')], [loaded], []);
    assert.deepEqual(live.systems, []);
    assert.deepEqual(live.missing, ['acme']);
    assert.deepEqual(
      preferredSystemParts({ kind: 'system', namespace: 'acme' }, live.systems, live.missing),
      ['Preferred design system: project/ds/acme/ (the viewer picked it in the Theme tab).'],
    );
    // When copy metadata is unchanged, an empty record title still keeps the loaded tokens.name.
    const unchanged = liveSystemList([rec('acme', '', 'v1')], [loaded], []);
    assert.equal(unchanged.systems[0]?.title, 'Old Tokens Name');
    assert.deepEqual(unchanged.missing, []);
  });

  it('drops removed systems immediately and treats newly added records as pending until reload completes', () => {
    const loaded: InstalledSystem = { ...system('acme', 'Acme'), artifact: 'oa://ds/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };
    const removed = liveSystemList([], [loaded], ['broken']);
    assert.deepEqual(removed, { systems: [], missing: [] });
    assert.deepEqual(preferredSystemParts({ kind: 'system', namespace: 'acme' }, removed.systems, removed.missing), []);

    const added = liveSystemList([rec('fresh', 'Fresh')], [loaded], []);
    assert.deepEqual(added, { systems: [], missing: ['fresh'] });
    assert.deepEqual(
      preferredSystemParts({ kind: 'system', namespace: 'fresh' }, added.systems, added.missing),
      ['Preferred design system: project/ds/fresh/ (the viewer picked it in the Theme tab).'],
    );
  });

  it('liveDesignSystems reads live useDocument.canvas.designSystems ahead of cached useDesignSystems', () => {
    const prevDoc = useDocument.getState().canvas;
    const prevDs = useDesignSystems.getState();
    try {
      const loaded: InstalledSystem = { ...system('acme', 'Acme Old'), artifact: 'oa://ds/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };
      useDesignSystems.setState({ systems: [loaded], missing: ['broken'], loaded: true });
      useDocument.setState({ canvas: { ...prevDoc, designSystems: [rec('acme', 'Acme Live', 'v2')] } });
      const live = liveDesignSystems();
      assert.equal(live.systems[0]?.title, 'Acme Live');
      assert.deepEqual(live.missing, []);

      // Remove acme from canvas.json while useDesignSystems still holds it.
      useDocument.setState({ canvas: { ...prevDoc, designSystems: [] } });
      assert.deepEqual(liveDesignSystems(), { systems: [], missing: [] });
    } finally {
      useDocument.setState({ canvas: prevDoc });
      useDesignSystems.setState(prevDs);
    }
  });
});
