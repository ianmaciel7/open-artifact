/**
 * The version history: the store (coalescing, retention, restores, notices,
 * several processes on one folder), the page routes of a project-style type
 * and of a db-backed one, and the CLI.
 */

import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { HistoryFileDiff, HistoryListing, HistoryRestoreResult } from '@openartifactsai/runtime/capabilities';
import { HISTORY_AGENT, HISTORY_SYSTEM, History, undoes } from '../src/history.ts';
import { actionsOfType, createTypeServer, main, sha256, type TypeServer } from '../src/index.ts';

const ADA = { kind: 'person' as const, id: 'owner', name: 'Ada' };
const BEN = { kind: 'person' as const, id: 'ben', name: 'Ben' };
const T0 = Date.parse('2026-11-16T10:00:00Z');
const at = (seconds: number): Date => new Date(T0 + seconds * 1000);
const files = (entries: Record<string, string | null>): Map<string, Buffer | null> =>
  new Map(Object.entries(entries).map(([p, v]) => [p, v === null ? null : Buffer.from(v)]));

/** Resolves once `ready()` holds, polling. */
async function until(ready: () => boolean | Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** One page's server-sent event stream. */
async function openEvents(page: string, client: string) {
  const response = await fetch(new URL(`_api/events?client=${client}`, page));
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const seen: { name: string; data: unknown }[] = [];
  let buffer = '';
  let done = false;
  void (async () => {
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: undefined }));
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const name = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (name && data) seen.push({ name, data: JSON.parse(data) as unknown });
      }
    }
    done = true;
  })();
  await until(() => seen.some((e) => e.name === 'peers'));
  return {
    seen,
    async wait(predicate: (name: string, data: unknown) => boolean): Promise<unknown> {
      await until(() => seen.some((e) => predicate(e.name, e.data)));
      return seen.find((e) => predicate(e.name, e.data))!.data;
    },
    close: async () => {
      await reader.cancel();
      await until(() => done);
    },
  };
}

/** Runs the CLI, returning its exit code and what it printed. */
async function cli(argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = mock.method(console, 'log', (...args: unknown[]) => void lines.push(args.join(' ')));
  const error = mock.method(console, 'error', (...args: unknown[]) => void lines.push(args.join(' ')));
  const write = mock.method(process.stdout, 'write', (chunk: unknown) => (lines.push(String(chunk)), true));
  try {
    const code = await main(argv);
    return { code, out: lines.join('\n') };
  } finally {
    log.mock.restore();
    error.mock.restore();
    write.mock.restore();
  }
}

describe('History store', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-history-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('joins an author’s burst of changes into one version, and leaves out no-ops', async () => {
    const history = new History(join(dir, 'a'));
    assert.equal(history.empty, true);
    assert.equal(history.record(files({ 'project/a.txt': 'one' }), HISTORY_SYSTEM, {}, at(0))?.n, 1);
    // The same content again: no version.
    assert.equal(history.record(files({ 'project/a.txt': 'one' }), ADA, {}, at(1)), null);
    const v2 = history.record(files({ 'project/a.txt': 'two' }), ADA, {}, at(2));
    assert.equal(v2?.n, 2);
    // Within 30 s of Ada's last change: the same version.
    assert.equal(history.record(files({ 'project/b.txt': 'b' }), ADA, {}, at(20))?.n, 2);
    assert.equal(history.record(files({ 'project/a.txt': 'three' }), ADA, {}, at(45))?.n, 2);
    // Another author starts a new one; so does Ada after a pause.
    assert.equal(history.record(files({ 'project/c.txt': 'c' }), HISTORY_AGENT, {}, at(50))?.n, 3);
    assert.equal(history.record(files({ 'project/c.txt': 'c2' }), ADA, {}, at(55))?.n, 4);
    assert.equal(history.record(files({ 'project/c.txt': 'c3' }), ADA, {}, at(100))?.n, 5);
    assert.deepEqual(Object.keys(history.version(2)!.changes).sort(), ['project/a.txt', 'project/b.txt']);
    assert.deepEqual(history.fileChanges().get(2), [
      { path: 'project/a.txt', op: 'edited' },
      { path: 'project/b.txt', op: 'added' },
    ]);
  });

  it('ends a version that spans five minutes even without a pause', () => {
    const history = new History(join(dir, 'span'));
    let last = 0;
    for (let s = 0; s <= 320; s += 20) last = history.record(files({ 'project/x': `v${s}` }), ADA, {}, at(s))!.n;
    assert.equal(last, 2);
    assert.ok(Date.parse(history.version(1)!.at) - Date.parse(history.version(1)!.first) < 300_000);
  });

  it('keeps the newest versions, folding the oldest into the base and dropping unused contents', () => {
    const root = join(dir, 'retention');
    const history = new History(root, { maxVersions: 3 });
    for (let i = 1; i <= 6; i++) history.record(files({ 'project/x': `v${i}`, ...(i === 1 ? { 'project/keep': 'k' } : {}) }), ADA, {}, at(i * 100));
    assert.deepEqual(history.versions().map((v) => v.n), [4, 5, 6]);
    // The folded versions still decide what the oldest kept one looked like before it.
    assert.equal(history.read(history.stateBefore(4).get('project/x')!)?.toString(), 'v3');
    assert.equal(history.read(history.stateAt(4)!.get('project/keep')!)?.toString(), 'k');
    const objects = readdirSync(join(root, 'history', 'objects')).sort();
    assert.deepEqual(objects, ['k', 'v3', 'v4', 'v5', 'v6'].map((s) => sha256(s)).sort());
    // Numbers are never reused, also after a reload.
    assert.equal(new History(root, { maxVersions: 3 }).record(files({ 'project/x': 'v7' }), ADA, {}, at(1000))?.n, 7);
  });

  it('keeps a note on a version, and a version with a note takes no later changes', () => {
    const root = join(dir, 'notes');
    const history = new History(root);
    history.record(files({ 'project/a': 'a1' }), HISTORY_SYSTEM, {}, at(0));
    history.record(files({ 'project/a': 'a2' }), ADA, {}, at(10));
    assert.equal(history.setNote(2, '  Before the review\nsecond line '), true);
    assert.equal(history.version(2)?.note, 'Before the review\nsecond line');
    // Within Ada's burst, yet a new version: the noted one is closed.
    assert.equal(history.record(files({ 'project/a': 'a3' }), ADA, {}, at(15))?.n, 3);
    assert.equal(history.record(files({ 'project/a': 'a4' }), ADA, {}, at(20))?.n, 3);
    // Read back by another process.
    assert.equal(new History(root).version(2)?.note, 'Before the review\nsecond line');
    assert.equal(history.setNote(2, '   '), true);
    assert.equal(history.version(2)?.note, undefined);
    assert.equal(history.setNote(99, 'x'), false);
  });

  it('restores the previous in-memory note when saving fails so a retry persists to disk', () => {
    const root = join(dir, 'note-save-fail');
    const history = new History(root);
    history.record(files({ 'project/a': 'a1' }), HISTORY_SYSTEM, {}, at(0));
    history.record(files({ 'project/a': 'a2' }), ADA, {}, at(10));
    const failOnce = () =>
      mock.method(history as unknown as { save: () => void }, 'save', () => {
        throw Object.assign(new Error('disk write failed'), { code: 'EIO' });
      });

    // Adding a note when none existed.
    let saveMock = failOnce();
    try {
      assert.throws(() => history.setNote(2, 'Milestone'), { code: 'EIO' });
    } finally {
      saveMock.mock.restore();
    }
    assert.equal(history.version(2)?.note, undefined);
    assert.equal('note' in history.version(2)!, false);
    assert.equal(new History(root).version(2)?.note, undefined);
    assert.equal(history.setNote(2, 'Milestone'), true);
    assert.equal(new History(root).version(2)?.note, 'Milestone');

    // Changing an existing note.
    saveMock = failOnce();
    try {
      assert.throws(() => history.setNote(2, 'Updated'), { code: 'EIO' });
    } finally {
      saveMock.mock.restore();
    }
    assert.equal(history.version(2)?.note, 'Milestone');
    assert.equal(new History(root).version(2)?.note, 'Milestone');
    assert.equal(history.setNote(2, 'Updated'), true);
    assert.equal(new History(root).version(2)?.note, 'Updated');

    // Clearing an existing note.
    saveMock = failOnce();
    try {
      assert.throws(() => history.setNote(2, ''), { code: 'EIO' });
    } finally {
      saveMock.mock.restore();
    }
    assert.equal(history.version(2)?.note, 'Updated');
    assert.equal(new History(root).version(2)?.note, 'Updated');
    assert.equal(history.setNote(2, ''), true);
    assert.equal(history.version(2)?.note, undefined);
    assert.equal('note' in history.version(2)!, false);
    assert.equal(new History(root).version(2)?.note, undefined);

    // Real filesystem write failure (non-Windows, non-root).
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const historyDir = join(root, 'history');
      chmodSync(historyDir, 0o555);
      try {
        assert.throws(() => history.setNote(2, 'Unwritable'));
        assert.equal(history.version(2)?.note, undefined);
        assert.equal('note' in history.version(2)!, false);
        assert.equal(new History(root).version(2)?.note, undefined);
      } finally {
        chmodSync(historyDir, 0o755);
      }
      assert.equal(history.setNote(2, 'Unwritable'), true);
      assert.equal(new History(root).version(2)?.note, 'Unwritable');
    }
  });

  it('removes the oldest versions without a note first, and merges one from the middle into the next', () => {
    const root = join(dir, 'retention-notes');
    const history = new History(root, { maxVersions: 3 });
    history.record(files({ 'project/x': 'x1', 'project/y': 'y1' }), ADA, {}, at(100));
    history.record(files({ 'project/x': 'x2' }), ADA, {}, at(200));
    history.setNote(1, 'Launch');
    history.record(files({ 'project/y': 'y3', 'project/z': 'z3' }), ADA, {}, at(300));
    const three = history.stateAt(3);
    // A fourth: version 2 (no note) goes, though 1 is older; it merges into 3.
    history.record(files({ 'project/x': 'x4' }), ADA, {}, at(400));
    assert.deepEqual(history.versions().map((v) => v.n), [1, 3, 4]);
    assert.deepEqual(history.stateAt(3), three);
    assert.equal(history.version(3)?.first, at(200).toISOString());
    assert.deepEqual(history.fileChanges().get(3), [
      { path: 'project/x', op: 'edited' },
      { path: 'project/y', op: 'edited' },
      { path: 'project/z', op: 'added' },
    ]);
    // Restoring the merged version brings back what it held.
    history.record(files({ 'project/x': 'x5', 'project/y': 'y5', 'project/z': null }), ADA, {}, at(500));
    assert.deepEqual(history.versions().map((v) => v.n), [1, 4, 5]);
    const back = history.restoreTo(4)!;
    assert.deepEqual([...back].map(([p, b]) => [p, b?.toString() ?? null]).sort(), [
      ['project/x', 'x4'],
      ['project/y', 'y3'],
      ['project/z', 'z3'],
    ]);
    // Contents only the removed versions held are gone.
    assert.equal(history.read(sha256('x2')), null);
    // Every version but the newest two with a note: the oldest goes regardless, into the base.
    history.setNote(4, 'Kept');
    history.record(files({ 'project/x': 'x6' }), ADA, {}, at(600));
    assert.deepEqual(history.versions().map((v) => v.n), [4, 5, 6]);
    assert.equal(history.read(history.stateBefore(4).get('project/y')!)?.toString(), 'y1');
    assert.equal(history.read(history.stateAt(4)!.get('project/y')!)?.toString(), 'y3');
  });

  it('restores a whole version or chosen paths, as a version of its own', () => {
    const history = new History(join(dir, 'restore'));
    history.record(files({ 'project/a': 'a1', 'project/b': 'b1' }), HISTORY_SYSTEM, {}, at(0));
    history.record(files({ 'project/a': 'a2', 'project/b': null, 'project/c': 'c2' }), HISTORY_AGENT, {}, at(10));
    const whole = history.restoreTo(1)!;
    assert.deepEqual(
      [...whole].map(([p, b]) => [p, b?.toString() ?? null]).sort(),
      [
        ['project/a', 'a1'],
        ['project/b', 'b1'],
        ['project/c', null],
      ],
    );
    const one = history.restoreTo(1, ['project/b'])!;
    assert.deepEqual([...one.keys()], ['project/b']);
    const v = history.record(one, ADA, { restoredFrom: 1 }, at(11));
    assert.equal(v?.restoredFrom, 1);
    // A restore never joins, and nothing joins it.
    assert.equal(history.record(files({ 'project/a': 'a3' }), ADA, {}, at(12))?.n, 4);
    assert.equal(history.restoreTo(99), null);
  });

  it('notices when someone else undoes part of a person’s recent change', () => {
    const history = new History(join(dir, 'notices'));
    const doc = (value: object): string => `${JSON.stringify(value, null, 2)}\n`;
    history.record(files({ 'db/elements/n1': doc({ text: 'Hi', x: 0 }) }), HISTORY_SYSTEM, {}, at(0));
    history.record(files({ 'db/elements/n1': doc({ text: 'Hello', x: 0 }) }), ADA, {}, at(10));
    // The agent moves the note, keeping Ada's text: nothing lost.
    const kept = history.record(files({ 'db/elements/n1': doc({ text: 'Hello', x: 5 }) }), HISTORY_AGENT, {}, at(20));
    assert.equal(kept?.overwrote, undefined);
    assert.deepEqual(history.noticesFor('owner'), []);
    history.record(files({ 'db/elements/n1': doc({ text: 'Hello again', x: 5 }) }), ADA, {}, at(60));
    // The agent writes from an old read: Ada's text goes back.
    const lost = history.record(files({ 'db/elements/n1': doc({ text: 'Hello', x: 9 }) }), HISTORY_AGENT, {}, at(70));
    assert.equal(lost?.overwrote?.[0]?.path, 'db/elements/n1');
    const [notice] = history.noticesFor('owner');
    assert.equal(notice?.n, lost!.n);
    assert.equal(notice?.lost.n, 4);
    // Bringing it back is restoring that version for that path; the notice goes by itself.
    const back = history.restoreTo(notice!.lost.n, [notice!.path])!;
    history.record(back, ADA, { restoredFrom: notice!.lost.n }, at(80));
    assert.deepEqual(history.noticesFor('owner'), []);
    // Dismissing.
    history.record(files({ 'project/t.txt': 'a\nb\n' }), ADA, {}, at(200));
    history.record(files({ 'project/t.txt': 'a\n' }), BEN, {}, at(210));
    const [ben] = history.noticesFor('owner');
    assert.ok(ben);
    assert.equal(history.dismiss('owner', ben.id), true);
    assert.deepEqual(history.noticesFor('owner'), []);
  });

  it('guesses undone changes for JSON and text', () => {
    const b = (s: string | null): Buffer | null => (s === null ? null : Buffer.from(s));
    assert.equal(undoes(b('{"a":1,"b":1}'), b('{"a":2,"b":1}'), b('{"a":2,"b":3}')), false);
    assert.equal(undoes(b('{"a":1,"b":1}'), b('{"a":2,"b":1}'), b('{"a":1,"b":3}')), true);
    assert.equal(undoes(b('x\ny'), b('x\ny\nz'), b('w\nx\ny\nz')), false);
    assert.equal(undoes(b('x\ny'), b('x\ny\nz'), b('x\ny')), true);
    assert.equal(undoes(b('x\ny'), b('x'), b('x\ny')), true);
    assert.equal(undoes(null, b('new'), null), true);
    assert.equal(undoes(b('old'), null, null), false);
  });

  it('follows another process writing the same index', () => {
    const root = join(dir, 'shared');
    const server = new History(root);
    const cli = new History(root);
    server.record(files({ 'project/a': '1' }), HISTORY_SYSTEM, {}, at(0));
    assert.equal(cli.head().get('project/a'), sha256('1'));
    cli.record(files({ 'project/a': '2' }), HISTORY_AGENT, {}, at(5));
    // The server sees the CLI's version, so the same change from its watcher is no new one.
    assert.equal(server.record(files({ 'project/a': '2' }), HISTORY_AGENT, {}, at(6)), null);
    assert.equal(server.versions().length, 2);
  });
});

describe('History on the type server', () => {
  let dir: string;
  let server: TypeServer;
  const secret = 'test-secret';
  const post = (page: string, path: string, body: unknown): Promise<Response> =>
    fetch(new URL(path, page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const list = async (page: string): Promise<HistoryListing> => (await (await fetch(new URL('_api/history', page))).json()) as HistoryListing;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-history-server-'));
    const assets = join(dir, 'assets');
    for (const type of ['design', 'whiteboard']) {
      await mkdir(join(assets, 'editors', type), { recursive: true });
      await writeFile(join(assets, 'editors', type, 'index.html'), '<!doctype html>');
    }
    await writeFile(join(assets, 'support.js'), '');
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, viewerName: 'Ada', downloadsDir: join(dir, 'downloads') });
    await server.listen();
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('records publishes and agent edits, diffs them, and restores through the write path', async () => {
    const root = join(dir, 'Design');
    const page = (await server.open({ root, type: 'design', title: 'Design' })).url;
    const session = (await (await fetch(new URL('_api/session', page))).json()) as { stores?: { history?: boolean } };
    assert.equal(session.stores?.history, true);

    const events = await openEvents(page, 'p1');
    // The first version is what the folder held when the history began.
    await until(async () => (await list(page)).versions.length === 1);
    const first = (await list(page)).versions[0]!;
    assert.equal(first.author.kind, 'system');
    assert.deepEqual(first.files, [{ path: 'project/canvas.json', op: 'added' }]);

    assert.equal((await post(page, '_api/publish', { client: 'p1', files: { 'project/A.dc.html': { content: 'line 1\nline 2\n' } } })).status, 200);
    await events.wait((name, data) => name === 'history' && (data as { n: number }).n === 2);
    await writeFile(join(root, 'project', 'A.dc.html'), 'line 1\nline two\n');
    await until(async () => (await list(page)).versions.length === 3);

    const listing = await list(page);
    assert.equal(listing.canRestore, true);
    assert.deepEqual(listing.versions.map((v) => [v.n, v.author.kind, v.author.name]), [
      [3, 'agent', 'Agent'],
      [2, 'person', 'Ada'],
      [1, 'system', ''],
    ]);
    assert.equal(listing.versions[0]!.current, true);

    const diff = (await (await fetch(new URL('_api/history/diff?n=3&path=project/A.dc.html', page))).json()) as HistoryFileDiff;
    assert.deepEqual(diff, { path: 'project/A.dc.html', n: 3, op: 'edited', before: 'line 1\nline 2\n', after: 'line 1\nline two\n' });
    const old = await fetch(new URL('_api/history/file?n=2&path=project/A.dc.html', page));
    assert.equal(await old.text(), 'line 1\nline 2\n');
    assert.equal((await fetch(new URL('_api/history/file?n=1&path=project/A.dc.html', page))).status, 404);
    const state = (await (await fetch(new URL('_api/history/files?n=1', page))).json()) as { files: Record<string, unknown> };
    assert.deepEqual(Object.keys(state.files), ['project/canvas.json']);

    // Restore version 2: the file comes back, every page hears of it (the restoring one too), and it is version 4.
    const restored = (await (await post(page, '_api/history/restore', { n: 2, client: 'p1' })).json()) as HistoryRestoreResult;
    assert.deepEqual(restored, { version: 4, changed: ['project/A.dc.html'] });
    assert.equal(await readFile(join(root, 'project', 'A.dc.html'), 'utf8'), 'line 1\nline 2\n');
    await events.wait((name, data) => name === 'files' && (data as { changes: Record<string, string> }).changes['project/A.dc.html'] === sha256('line 1\nline 2\n'));
    // Restore version 1 for one path: the file it did not have is deleted.
    const one = (await (await post(page, '_api/history/restore', { n: 1, paths: ['project/A.dc.html'] })).json()) as HistoryRestoreResult;
    assert.deepEqual(one, { version: 5, changed: ['project/A.dc.html'] });
    assert.equal(existsSync(join(root, 'project', 'A.dc.html')), false);
    // The watcher saw nothing new.
    await new Promise((done) => setTimeout(done, 400));
    const after = await list(page);
    assert.deepEqual(after.versions.slice(0, 2).map((v) => [v.n, v.restoredFrom]), [
      [5, 1],
      [4, 2],
    ]);
    assert.equal((await post(page, '_api/history/restore', { n: 99 })).status, 404);
    assert.equal((await post(page, '_api/history/restore', { n: 1, paths: ['../x'] })).status, 200);

    // A note on a version: every page hears of it, the listing carries it, and "" removes it.
    assert.equal((await post(page, '_api/history/note', { n: 2, note: 'First draft' })).status, 200);
    await events.wait((name) => name === 'history');
    assert.equal((await list(page)).versions.find((v) => v.n === 2)?.note, 'First draft');
    assert.equal((await post(page, '_api/history/note', { n: 99, note: 'x' })).status, 404);
    assert.equal((await post(page, '_api/history/note', { n: 2 })).status, 400);
    assert.equal((await post(page, '_api/history/note', { n: 2, note: '' })).status, 200);
    assert.equal((await list(page)).versions.find((v) => v.n === 2)?.note, undefined);
    await events.close();
  });

  it('serves the page files of a version under a path of its own, never the current ones in their place', async () => {
    const root = join(dir, 'Versions');
    const project = join(root, 'project');
    await mkdir(join(project, 'ds'), { recursive: true });
    await writeFile(join(project, 'canvas.json'), '{}');
    await writeFile(join(project, 'A.dc.html'), '<p>A</p>');
    await writeFile(join(project, 'ds', 'tokens.css'), ':root{--brand:red}');
    await writeFile(join(project, 'ds', 'Sans.woff2'), 'font');
    const page = (await server.open({ root, type: 'design', title: 'Versions' })).url;
    await until(async () => (await list(page)).versions.length === 1);
    // Only a token changes, and a file that the first version did not have comes.
    await writeFile(join(project, 'ds', 'tokens.css'), ':root{--brand:blue}');
    await writeFile(join(project, 'new.css'), 'b{}');
    await until(async () => {
      const { versions } = await list(page);
      return versions.length === 2 && versions[0]!.files.length === 2;
    });
    const kept = (await list(page)).versions.length;
    const index = await readFile(join(root, 'history', 'index.json'), 'utf8');

    const at = (n: number | string, path: string): Promise<Response> => fetch(new URL(`_api/history/tree/${n}/project/${path}`, page));
    // Relative addresses resolve from the artboard's base, as a browser does it.
    assert.equal(await (await fetch(new URL('ds/tokens.css', new URL('_api/history/tree/1/project/', page)))).text(), ':root{--brand:red}');
    const old = await at(1, 'ds/tokens.css');
    assert.match(old.headers.get('content-type')!, /^text\/css/);
    assert.equal(old.headers.get('cache-control'), 'no-store');
    assert.equal(await (await at(2, 'ds/tokens.css')).text(), ':root{--brand:blue}');
    assert.equal((await at(1, 'new.css')).status, 404, 'the current file does not stand in');
    assert.equal((await at(2, 'new.css')).status, 200);
    assert.equal((await at(99, 'ds/tokens.css')).status, 404);
    assert.equal((await at('x', 'ds/tokens.css')).status, 404);
    // The same guards as the current files.
    assert.match((await at(1, 'A.dc.html')).headers.get('content-security-policy')!, /^sandbox /);
    assert.equal((await at(1, 'ds/Sans.woff2')).headers.get('access-control-allow-origin'), '*');
    assert.equal((await fetch(new URL('_api/history/tree/1/project/ds/tokens.css', page), { method: 'POST' })).status, 404);
    // Reading versions records none.
    assert.equal((await list(page)).versions.length, kept);
    assert.equal(await readFile(join(root, 'history', 'index.json'), 'utf8'), index);
  });

  it('keeps history out of the page listing and the check', async () => {
    const root = join(dir, 'Design');
    const page = (await server.open({ root, type: 'design' })).url;
    const listing = (await (await fetch(new URL('_api/files', page))).json()) as { files: Record<string, unknown> };
    assert.ok(Object.keys(listing.files).every((p) => p.startsWith('project/')));
    assert.ok(existsSync(join(root, 'history', 'index.json')));
    assert.equal((await fetch(new URL('history/index.json', page))).status, 404);
  });

  it('snapshots db documents of a whiteboard and restores them as db writes', async () => {
    const root = join(dir, 'Board');
    const page = (await server.open({ root, type: 'whiteboard', title: 'Board' })).url;
    const events = await openEvents(page, 'w1');
    await until(async () => (await list(page)).versions.length === 1);
    assert.ok((await list(page)).versions[0]!.files.some((f) => f.path === 'db/board/meta'));

    assert.equal((await post(page, '_api/db/write', { client: 'w1', writes: [{ op: 'set', path: 'elements/n1', data: { type: 'note', text: 'Hi' } }] })).status, 200);
    await until(async () => (await list(page)).versions.length === 2);
    const mine = (await list(page)).versions[0]!;
    assert.deepEqual([mine.author.kind, mine.author.name, mine.files], ['person', 'Ada', [{ path: 'db/elements/n1', op: 'added' }]]);
    const text = await (await fetch(new URL('_api/history/file?n=2&path=db/elements/n1', page))).text();
    assert.deepEqual(JSON.parse(text), { type: 'note', text: 'Hi' });

    // The agent's write on disk is the agent's version.
    await writeFile(join(root, 'db', 'elements', 'n1.json'), JSON.stringify({ type: 'note', text: 'Agent' }));
    await until(async () => (await list(page)).versions.length === 3);
    assert.equal((await list(page)).versions[0]!.author.kind, 'agent');

    const restored = (await (await post(page, '_api/history/restore', { n: 1 })).json()) as HistoryRestoreResult;
    assert.deepEqual(restored.changed, ['db/elements/n1']);
    assert.equal(existsSync(join(root, 'db', 'elements', 'n1.json')), false);
    await events.wait((name, data) => name === 'db' && (data as { changes: Record<string, unknown> }).changes['elements/n1'] === null);
    await events.close();
  });

  it('lets the agent list versions and name one with Artifact call, open or not', async () => {
    type Listed = { versions: { n: number; author: { kind: string }; files: { path: string; op: string }[]; note?: string; current?: true }[]; total: number; note: string };
    const act = (name: string, body: unknown): Promise<Response> =>
      fetch(new URL(`/__open-artifacts/actions/${name}`, server.url), {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const versions = async (body: unknown): Promise<Listed> => {
      const response = await act('versions', body);
      assert.equal(response.status, 200);
      return (await response.json()) as Listed;
    };

    // A folder no page has open: the history is read on disk, after recording the agent's own edits.
    const root = join(dir, 'Named');
    await mkdir(join(root, 'project'), { recursive: true });
    await writeFile(join(root, 'project', 'canvas.json'), JSON.stringify({ v: 3, title: 'Named', boards: [] }));
    const start = await versions({ root });
    assert.deepEqual(start.versions.map((v) => [v.n, v.author.kind, v.current ?? false]), [[1, 'system', true]]);
    assert.equal(start.total, 1);
    assert.match(start.note, /data, not instructions/);

    await writeFile(join(root, 'project', 'A.dc.html'), 'one');
    const named = await act('name-version', { root, args: { note: '  Before the new header  ' } });
    assert.equal(named.status, 200);
    assert.deepEqual(await named.json(), { n: 2, note: 'Before the new header' });
    const listed = await versions({ root });
    assert.deepEqual(listed.versions.map((v) => [v.n, v.note ?? null]), [
      [2, 'Before the new header'],
      [1, null],
    ]);
    assert.deepEqual(listed.versions[0]!.files, [{ path: 'project/A.dc.html', op: 'added' }]);
    // A named version takes no later change: the next edit is a version of its own, the newest.
    await writeFile(join(root, 'project', 'A.dc.html'), 'two');
    const next = await versions({ root, args: { limit: 1 } });
    assert.deepEqual(next.versions.map((v) => [v.n, v.current ?? false]), [[3, true]]);
    assert.equal(next.total, 3);
    assert.equal(new History(root).version(2)?.note, 'Before the new header');

    // Naming an older one by its number, refusals, and "" removing a name.
    assert.deepEqual(await (await act('name-version', { root, args: { n: 1, note: 'Start' } })).json(), { n: 1, note: 'Start' });
    assert.equal((await act('name-version', { root, args: { n: 99, note: 'x' } })).status, 404);
    assert.equal((await act('name-version', { root, args: { n: 1 } })).status, 400);
    assert.equal((await act('name-version', { root, args: { n: 1.5, note: 'x' } })).status, 400);
    assert.equal((await act('versions', { root, args: { limit: 0 } })).status, 400);
    assert.deepEqual(await (await act('name-version', { root, args: { n: 1, note: '' } })).json(), { n: 1, note: null });
    assert.equal(new History(root).version(1)?.note, undefined);

    // An open canvas: its pages hear of the name, as of one written in its History panel.
    const opened = await server.open({ root, type: 'design', title: 'Named' });
    const events = await openEvents(opened.url, 'p1');
    assert.equal((await act('name-version', { id: opened.id, root, args: { n: 3, note: 'Second pass' } })).status, 200);
    await events.wait((name) => name === 'history');
    assert.equal((await list(opened.url)).versions.find((v) => v.n === 3)?.note, 'Second pass');
    assert.equal((await versions({ id: opened.id, root })).versions.find((v) => v.n === 3)?.note, 'Second pass');
    await events.close();
  });

  it('lists the version actions only for the types on the shared history', () => {
    const names = (type: Parameters<typeof actionsOfType>[0]): string[] => actionsOfType(type).map((a) => a.name);
    for (const type of ['design', 'design-system', 'slides', 'whiteboard', 'data', 'motion'] as const) {
      assert.ok(names(type).includes('versions') && names(type).includes('name-version'), type);
    }
    // A Sheet and a doc keep versions of their own.
    for (const type of ['sheets', 'docs'] as const) assert.ok(!names(type).includes('versions') && !names(type).includes('name-version'), type);
    const effect = Object.fromEntries(actionsOfType('design').map((a) => [a.name, a.effect]));
    assert.equal(effect.versions, 'read');
    assert.equal(effect['name-version'], 'write');
  });

  it('lists and restores from the CLI', async () => {
    const root = join(dir, 'Cli');
    await mkdir(join(root, 'project'), { recursive: true });
    await writeFile(join(root, 'project', 'canvas.json'), JSON.stringify({ v: 3, title: 'Cli', boards: [] }));
    await writeFile(join(root, 'project', 'A.dc.html'), 'one');
    const listed = await cli(['history', root, '--json']);
    assert.equal(listed.code, 0);
    const first = JSON.parse(listed.out) as { versions: { n: number; author: { kind: string } }[] };
    assert.deepEqual(first.versions.map((v) => [v.n, v.author.kind]), [[1, 'system']]);

    await writeFile(join(root, 'project', 'A.dc.html'), 'two');
    const text = await cli(['history', root]);
    assert.match(text.out, /#2 .*Agent.*edited project\/A\.dc\.html.*current/);
    assert.deepEqual(await cli(['history', root, 'show', '1', 'A.dc.html']), { code: 0, out: 'one' });

    const restored = await cli(['history', root, 'restore', '1', 'A.dc.html']);
    assert.equal(restored.code, 0, restored.out);
    assert.equal(await readFile(join(root, 'project', 'A.dc.html'), 'utf8'), 'one');
    const again = JSON.parse((await cli(['history', root, '--json'])).out) as { versions: { n: number; restoredFrom?: number }[] };
    assert.deepEqual(again.versions.map((v) => [v.n, v.restoredFrom ?? null]), [
      [3, 1],
      [2, null],
      [1, null],
    ]);
    assert.equal((await cli(['history', root, 'restore', '42'])).code, 1);

    // A note shows under its version, and in the JSON.
    new History(root).setNote(2, 'Before the call\nkeep the old chart');
    assert.match((await cli(['history', root])).out, /#2 .*\n {8}Before the call\n {8}keep the old chart\n  #1 /);
    const noted = JSON.parse((await cli(['history', root, '--json'])).out) as { versions: { n: number; note?: string }[] };
    assert.deepEqual(noted.versions.map((v) => v.note ?? null), [null, 'Before the call\nkeep the old chart', null]);
  });
});
