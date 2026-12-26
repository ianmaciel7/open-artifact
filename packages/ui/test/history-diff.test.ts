import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  comparePair,
  diffHunks,
  diffLines,
  diffStats,
  groupVersions,
  isSameNameEdit,
  inVersionNameEditor,
  nameFieldKeyAction,
  nameVersion,
  saveNameEdit,
  type NameEdit,
  VERSION_NAME_MAX_LENGTH,
  versionHeading,
  versionNameLine,
  versionNameToSave,
} from '../src/history-diff.ts';

const ops = (before: string | null, after: string | null): string =>
  diffLines(before, after)
    .map((l) => `${l.op}${l.text}`)
    .join('|');

describe('diffLines', () => {
  it('keeps, removes and adds lines in order, with line numbers', () => {
    assert.equal(ops('a\nb\nc\n', 'a\nB\nc\nd\n'), ' a|-b|+B| c|+d');
    const lines = diffLines('a\nb\n', 'b\nc\n');
    assert.deepEqual(lines, [
      { op: '-', text: 'a', before: 1 },
      { op: ' ', text: 'b', before: 2, after: 1 },
      { op: '+', text: 'c', after: 2 },
    ]);
    assert.deepEqual(diffStats(lines), { removed: 1, added: 1 });
  });

  it('treats a missing file as empty', () => {
    assert.equal(ops(null, 'x\ny'), '+x|+y');
    assert.equal(ops('x\n', null), '-x');
    assert.equal(ops('same', 'same'), ' same');
  });
});

describe('diffHunks', () => {
  it('shows changes with three lines of context and joins close ones', () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${i + 1}`).join('\n');
    const after = before.replace('l5\n', 'L5\n').replace('l8\n', 'L8\n').replace('l25\n', 'L25\n');
    const hunks = diffHunks(diffLines(before, after));
    assert.equal(hunks.length, 2);
    assert.equal(hunks[0]!.skippedBefore, 1);
    assert.equal(hunks[0]!.lines[0]!.text, 'l2');
    assert.equal(hunks[1]!.lines[0]!.text, 'l22');
    assert.equal(hunks[1]!.lines.at(-1)!.text, 'l28');
    assert.deepEqual(diffHunks(diffLines('a', 'a')), []);
  });
});

describe('groupVersions', () => {
  it('groups by local day, then runs of one author; a restore stands alone', () => {
    const v = (n: number, at: string, id: string, restoredFrom?: number) => ({
      n,
      at: new Date(at).toISOString(),
      author: { kind: id === 'agent' ? 'agent' : 'person', id },
      ...(restoredFrom ? { restoredFrom } : {}),
    });
    const days = groupVersions([
      v(6, '2026-11-16T15:00', 'ada'),
      v(5, '2026-11-16T14:00', 'ada', 2),
      v(4, '2026-11-16T13:00', 'ada'),
      v(3, '2026-11-16T12:00', 'ada'),
      v(2, '2026-11-16T11:00', 'agent'),
      v(1, '2026-11-15T09:00', 'agent'),
    ]);
    assert.deepEqual(
      days.map((d) => [d.key, d.runs.map((r) => r.versions.map((x) => x.n))]),
      [
        ['2026-11-16', [[6], [5], [4, 3], [2]]],
        ['2026-11-15', [[1]]],
      ],
    );
  });
});

describe('comparePair', () => {
  it('puts a version beside the kept one before it, and the oldest beside the next', () => {
    // Newest first, with a gap where a version was dropped.
    const versions = [{ n: 9 }, { n: 7 }, { n: 2 }];
    assert.deepEqual(comparePair(versions, 9), { before: 7, after: 9 });
    assert.deepEqual(comparePair(versions, 7), { before: 2, after: 7 });
    assert.deepEqual(comparePair(versions, 2), { before: 2, after: 7 });
    assert.equal(comparePair(versions, 5), null);
    assert.equal(comparePair([{ n: 1 }], 1), null);
  });
});

describe('version names', () => {
  it('reads a name on one line, after the version number', () => {
    assert.equal(versionNameLine('  Before\nthe   review \t'), 'Before the review');
    assert.equal(versionHeading({ n: 3 }), 'Version 3');
    assert.equal(versionHeading({ n: 3, note: 'Before the review' }), 'Version 3 · Before the review');
    assert.equal(versionHeading({ n: 4, note: 'Line one\nline two' }), 'Version 4 · Line one line two');
  });

  it('saves only a changed name: blank removes it, and a long note shown on one line is no change', () => {
    assert.equal(versionNameToSave('  Before the review ', undefined), 'Before the review');
    assert.equal(versionNameToSave('   ', undefined), null);
    assert.equal(versionNameToSave('Before the review', 'Before the review'), null);
    assert.equal(versionNameToSave('After', 'Before the review'), 'After');
    assert.equal(versionNameToSave('', 'Before the review'), '');
    // A field shows an agent's two-line note on one line: leaving it as it is keeps the note.
    assert.equal(versionNameToSave('Line one line two', 'Line one\nline two'), null);
    assert.equal(VERSION_NAME_MAX_LENGTH, 100);
  });

  it('names a version through the history note, and the name is in the listing after a reload', async () => {
    // A stand-in for the page's history capability: notes kept as the server keeps them.
    const kept = new Map<number, string>();
    const calls: [number, string][] = [];
    const history = {
      async note(n: number, text: string): Promise<void> {
        calls.push([n, text]);
        if (text === '') kept.delete(n);
        else kept.set(n, text);
      },
      async list(): Promise<{ versions: { n: number; note?: string }[] }> {
        return { versions: [2, 1].map((n) => (kept.has(n) ? { n, note: kept.get(n)! } : { n })) };
      },
    };
    const [v2] = (await history.list()).versions;
    assert.equal(await nameVersion(history, v2!, '  Before the review  '), 'named');
    assert.deepEqual(calls, [[2, 'Before the review']]);

    // What a reload reads: a fresh listing carries the name, and the panel heads the version with it.
    const reloaded = (await history.list()).versions;
    assert.deepEqual(reloaded, [{ n: 2, note: 'Before the review' }, { n: 1 }]);
    assert.equal(versionHeading(reloaded[0]!), 'Version 2 · Before the review');

    assert.equal(await nameVersion(history, reloaded[0]!, 'Before the review'), 'unchanged');
    assert.equal(calls.length, 1);
    assert.equal(await nameVersion(history, reloaded[0]!, ''), 'removed');
    assert.deepEqual(calls.at(-1), [2, '']);
    assert.deepEqual((await history.list()).versions[0], { n: 2 });
  });

  it('a failed save rejects, so the panel keeps the field open', async () => {
    const history = {
      async note(): Promise<void> {
        throw new Error('Only the owner and editors can write a note on a version.');
      },
    };
    await assert.rejects(nameVersion(history, { n: 1 }, 'Start'), /owner and editors/);
  });
});

/** A promise to settle by hand, to hold a save open while the panel moves on. */
function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('naming one version while another saves', () => {
  /** The panel's state, as the component keeps it: the open edit, a new id each time a field opens. */
  function panel() {
    let next = 0;
    let current: NameEdit | null = null;
    return {
      open(n: number): NameEdit {
        current = { n, id: ++next };
        return current;
      },
      close(): void {
        current = null;
      },
      current: () => current,
    };
  }

  it('tells one opening from another, even of the same version', () => {
    assert.equal(isSameNameEdit({ n: 2, id: 1 }, { n: 2, id: 1 }), true);
    assert.equal(isSameNameEdit({ n: 2, id: 3 }, { n: 2, id: 1 }), false);
    assert.equal(isSameNameEdit({ n: 1, id: 1 }, { n: 2, id: 1 }), false);
    assert.equal(isSameNameEdit(null, { n: 2, id: 1 }), false);
  });

  it('A saves, the person opens B: A’s end leaves B open', async () => {
    const state = panel();
    const note = deferred();
    const reloaded = deferred();
    const calls: string[] = [];
    const history = { note: (n: number, text: string) => (calls.push(`note ${n} ${text}`), note.promise) };
    const reload = () => (calls.push('reload'), reloaded.promise);

    const a = state.open(2);
    const saving = saveNameEdit({ edit: a, history, version: { n: 2 }, typed: 'Before the review', reload, current: state.current });
    // While A's note is on its way, a click on the list closes A, and B's Name button opens B.
    state.close();
    const b = state.open(1);
    note.resolve();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls, ['note 2 Before the review', 'reload']);
    reloaded.resolve();
    assert.deepEqual(await saving, { outcome: 'named', close: false });
    assert.equal(state.current(), b, 'B is still the open edit');
  });

  it('A saves, the person closes A and opens it again: the old save leaves the new field open', async () => {
    const state = panel();
    const note = deferred();
    const first = state.open(2);
    const saving = saveNameEdit({ edit: first, history: { note: () => note.promise }, version: { n: 2 }, typed: 'X', reload: async () => {}, current: state.current });
    state.close();
    const again = state.open(2);
    note.resolve();
    assert.deepEqual(await saving, { outcome: 'named', close: false });
    assert.equal(state.current(), again);
  });

  it('A saves and stays open: its end closes A (after the reload)', async () => {
    const state = panel();
    const note = deferred();
    const reloaded = deferred();
    let reloads = 0;
    const a = state.open(2);
    let settled = false;
    const saving = saveNameEdit({
      edit: a,
      history: { note: () => note.promise },
      version: { n: 2, note: 'Old' },
      typed: '',
      reload: () => (reloads++, reloaded.promise),
      current: state.current,
    }).finally(() => (settled = true));
    note.resolve();
    await new Promise((r) => setImmediate(r));
    assert.equal(settled, false, 'waits for the reload before closing');
    reloaded.resolve();
    assert.deepEqual(await saving, { outcome: 'removed', close: true });
    assert.equal(reloads, 1);
  });

  it('an unchanged name closes without a call or a reload', async () => {
    const state = panel();
    const a = state.open(3);
    let calls = 0;
    const result = await saveNameEdit({
      edit: a,
      history: { note: async () => void calls++ },
      version: { n: 3, note: 'Same' },
      typed: ' Same ',
      reload: async () => void calls++,
      current: state.current,
    });
    assert.deepEqual(result, { outcome: 'unchanged', close: true });
    assert.equal(calls, 0);
  });

  it('a failed save rejects without a reload, whichever edit is open by then', async () => {
    const state = panel();
    const note = deferred();
    let reloads = 0;
    const a = state.open(2);
    const saving = saveNameEdit({ edit: a, history: { note: () => note.promise }, version: { n: 2 }, typed: 'X', reload: async () => void reloads++, current: state.current });
    state.open(1);
    note.reject(new Error('Only the owner and editors can write a note on a version.'));
    await assert.rejects(saving, /owner and editors/);
    assert.equal(reloads, 0);
  });

  it('keys: Escape does nothing while its own save runs, as Cancel is disabled; Enter waits for any save', () => {
    const idle = { saving: false, held: false };
    const own = { saving: true, held: false };
    const other = { saving: false, held: true };
    assert.equal(nameFieldKeyAction('Enter', idle), 'save');
    assert.equal(nameFieldKeyAction('Escape', idle), 'cancel');
    assert.equal(nameFieldKeyAction('Escape', own), 'ignore');
    assert.equal(nameFieldKeyAction('Enter', own), 'ignore');
    assert.equal(nameFieldKeyAction('Enter', other), 'ignore');
    assert.equal(nameFieldKeyAction('Escape', other), 'cancel');
    assert.equal(nameFieldKeyAction('a', own), null);
    assert.equal(nameFieldKeyAction('Tab', idle), null);
  });
});

describe('the history panel', () => {
  it('recognizes the scoped version-name controls before Preview or Compare sees Escape', () => {
    const inside = { closest: (selector: string) => selector === '[data-history-name-editor]' ? {} : null };
    assert.equal(inVersionNameEditor(inside), true);
    assert.equal(inVersionNameEditor({ closest: () => null }), false);
    assert.equal(inVersionNameEditor(null), false);
    assert.equal(inVersionNameEditor({}), false);
    assert.equal(nameFieldKeyAction('Escape', { saving: false, held: true }), 'cancel');
    assert.equal(nameFieldKeyAction('Escape', { saving: true, held: false }), 'ignore');
  });
  const panel = readFileSync(join(import.meta.dirname, '..', 'src', 'history.tsx'), 'utf8');

  it('names through nameVersion, heads versions with versionHeading, and takes Enter with isComposingKey', () => {
    assert.match(panel, /saveNameEdit\(\{ edit, history: \{ note \}, version, typed, reload, current: \(\) => namingRef\.current \}\)/);
    assert.match(panel, /if \(close\) closeName\(\)/);
    assert.match(panel, /nameFieldKeyAction\(event\.key, \{ saving, held \}\)/);
    assert.ok((panel.match(/versionHeading\(/g) ?? []).length >= 3, 'the list label, the open version and the file view');
    assert.match(panel, /isComposingKey\(/);
    assert.match(panel, /maxLength=\{VERSION_NAME_MAX_LENGTH\}/);
    assert.match(panel, /data-history-name-editor[\s\S]*?onKeyDown=/);
    const views = readFileSync(join(import.meta.dirname, '..', '..', 'editor-kit', 'src', 'collab', 'HistoryViews.tsx'), 'utf8');
    assert.equal((views.match(/inVersionNameEditor\(event\.target\)/g) ?? []).length, 2, 'both capture handlers yield to the name field');
  });
});
