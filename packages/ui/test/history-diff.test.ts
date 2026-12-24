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
  nameVersion,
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

describe('the history panel', () => {
  const panel = readFileSync(join(import.meta.dirname, '..', 'src', 'history.tsx'), 'utf8');

  it('names through nameVersion, heads versions with versionHeading, and takes Enter with isComposingKey', () => {
    assert.match(panel, /nameVersion\(\{ note \}, version, typed\)/);
    assert.ok((panel.match(/versionHeading\(/g) ?? []).length >= 3, 'the list label, the open version and the file view');
    assert.match(panel, /isComposingKey\(/);
    assert.match(panel, /maxLength=\{VERSION_NAME_MAX_LENGTH\}/);
  });
});
