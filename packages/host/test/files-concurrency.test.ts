/**
 * Simultaneous writes to the host's artifact files on one base version (issue #136, scenario T136-1): exactly one
 * wins, every other writer is told of the conflict, and no accepted work is overwritten.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createArtifactFiles } from '../src/node/files.ts';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const b64 = (text: string): string => Buffer.from(text).toString('base64');

type Files = ReturnType<typeof createArtifactFiles>;
type Writes = Parameters<Files['write']>[1];

/** Runs `run` over a fresh artifact folder, removed afterwards. */
async function withArtifact(run: (files: Files, root: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'open-artifacts-files-concurrency-'));
  try {
    const root = join(dir, 'art_c');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, '.artifact.json'), JSON.stringify({ id: 'art_c', type: 'page', title: 'Concurrency' }));
    await run(createArtifactFiles((id) => join(dir, id)), root);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Sends each request as its own `write` call, all at once, and returns their results in request order. */
const together = (files: Files, requests: Writes[]) => Promise.all(requests.map((writes, n) => files.write('art_c', writes, `agent-${n}`)));

test('of eight simultaneous writes on one base version, one wins and seven are told of the conflict', () =>
  withArtifact(async (files, root) => {
    const base = '<h1>base</h1>';
    await writeFile(join(root, 'index.html'), base);
    const texts = Array.from({ length: 8 }, (_, n) => `<h1>agent ${n}</h1>`);
    const results = (await together(files, texts.map((text) => [{ path: 'index.html', content: b64(text), if_match: sha256(base) }]))).flat();
    const winners = results.flatMap((result, n) => ('conflict' in result ? [] : [n]));
    assert.equal(winners.length, 1, JSON.stringify(results));
    const text = texts[winners[0]!]!;
    const etag = sha256(text);
    assert.deepEqual(results, texts.map((_, n) => (n === winners[0] ? { path: 'index.html', etag } : { path: 'index.html', conflict: true, etag })));
    assert.equal(await readFile(join(root, 'index.html'), 'utf8'), text);
  }));

test('of two simultaneous creations of one path, one lands and the other gets a conflict', () =>
  withArtifact(async (files, root) => {
    const texts = ['body { color: red }', 'body { color: blue }'];
    const results = (await together(files, texts.map((text) => [{ path: 'styles.css', content: b64(text), if_match: null }]))).flat();
    const winners = results.flatMap((result, n) => ('conflict' in result ? [] : [n]));
    assert.equal(winners.length, 1, JSON.stringify(results));
    const text = texts[winners[0]!]!;
    const etag = sha256(text);
    assert.deepEqual(results, texts.map((_, n) => (n === winners[0] ? { path: 'styles.css', etag } : { path: 'styles.css', conflict: true, etag })));
    assert.equal(await readFile(join(root, 'styles.css'), 'utf8'), text);
  }));

test('simultaneous writes to different paths all land', () =>
  withArtifact(async (files, root) => {
    const paths = ['index.html', 'styles.css', 'db/elements/n1.json', 'db/elements/n2.json', 'db/elements/n3.json'];
    const results = await together(files, paths.map((path) => [{ path, content: b64(`content of ${path}`), if_match: null }]));
    assert.deepEqual(results.flat(), paths.map((path) => ({ path, etag: sha256(`content of ${path}`) })));
    for (const path of paths) assert.equal(await readFile(join(root, path), 'utf8'), `content of ${path}`);
  }));

// Both orders: the first request sent is served first, so each order reaches one of the two outcomes.
for (const order of ['delete first', 'edit first'] as const) {
  test(`of a simultaneous delete and edit on one base version, only one wins (${order})`, () =>
    withArtifact(async (files, root) => {
      const base = '<h1>base</h1>';
      const edited = '<h1>edited</h1>';
      await writeFile(join(root, 'index.html'), base);
      const remove: Writes = [{ path: 'index.html', content: null, if_match: sha256(base) }];
      const edit: Writes = [{ path: 'index.html', content: b64(edited), if_match: sha256(base) }];
      const requests = order === 'delete first' ? [remove, edit] : [edit, remove];
      const results = (await together(files, requests)).flat();
      const winners = results.flatMap((result, n) => ('conflict' in result ? [] : [n]));
      assert.equal(winners.length, 1, JSON.stringify(results));
      const deleted = requests[winners[0]!] === remove;
      const etag = deleted ? null : sha256(edited);
      assert.deepEqual(results, requests.map((_, n) => (n === winners[0] ? { path: 'index.html', etag } : { path: 'index.html', conflict: true, etag })));
      if (deleted) await assert.rejects(readFile(join(root, 'index.html')), { code: 'ENOENT' });
      else assert.equal(await readFile(join(root, 'index.html'), 'utf8'), edited);
    }));
}

test('an atomic batch that lost the race for one file writes none of its files', () =>
  withArtifact(async (files, root) => {
    const base = '<h1>base</h1>';
    const first = '<h1>first</h1>';
    await writeFile(join(root, 'index.html'), base);
    const [won, batch] = await Promise.all([
      files.write('art_c', [{ path: 'index.html', content: b64(first), if_match: sha256(base) }], 'agent-0'),
      // The new file comes first: written one by one, it would land before the stale one is looked at.
      files.write(
        'art_c',
        [
          { path: 'styles.css', content: b64('body {}'), if_match: null },
          { path: 'index.html', content: b64('<h1>second</h1>'), if_match: sha256(base) },
        ],
        'agent-1',
        { atomic: true },
      ),
    ]);
    assert.deepEqual(won, [{ path: 'index.html', etag: sha256(first) }]);
    assert.deepEqual(batch, [{ path: 'index.html', conflict: true, etag: sha256(first) }]);
    await assert.rejects(readFile(join(root, 'styles.css')), { code: 'ENOENT' });
    assert.equal(await readFile(join(root, 'index.html'), 'utf8'), first);
  }));

// #136: a guard on a file a batch does not write (an agent's if_match on index.html while it writes notes.txt) is
// checked in the same queue as the writes, so a writer that lands first makes the batch a conflict, never a success.
test('a guard on a file the batch does not write is checked in the write queue, against a writer that lands first', () =>
  withArtifact(async (files, root) => {
    await writeFile(join(root, 'index.html'), 'v1');
    await writeFile(join(root, 'notes.txt'), 'n1');
    const [won, guarded] = await Promise.all([
      files.write('art_c', [{ path: 'index.html', content: b64('v2'), if_match: sha256('v1') }], 'agent-b', { atomic: true }),
      files.write('art_c', [{ path: 'notes.txt', content: b64('n2'), if_match: sha256('n1') }], 'agent-a', { atomic: true, guards: [{ path: 'index.html', if_match: sha256('v1') }] }),
    ]);
    assert.deepEqual(won, [{ path: 'index.html', etag: sha256('v2') }]);
    assert.deepEqual(guarded, [{ path: 'index.html', conflict: true, etag: sha256('v2') }]);
    assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'n1');
  }));

test('a guard: current base or absent file passes, a stale or present one refuses the whole multi-file batch', () =>
  withArtifact(async (files, root) => {
    await writeFile(join(root, 'index.html'), 'v1');
    const batch = (n: string) => [
      { path: 'a.txt', content: b64(`a${n}`) },
      { path: 'b.txt', content: b64(`b${n}`) },
    ];
    // Present at its base, and absent as expected: written, and only the writes are answered.
    const ok = await files.write('art_c', batch('1'), 'agent', { guards: [{ path: 'index.html', if_match: sha256('v1') }, { path: 'gone.txt', if_match: null }] });
    assert.deepEqual(ok.map((r) => r.path), ['a.txt', 'b.txt']);
    assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'b1');
    // A stale base, and a file that should be absent but is there: both answered, nothing written (even without atomic).
    const refused = await files.write('art_c', batch('2'), 'agent', { guards: [{ path: 'index.html', if_match: sha256('v0') }, { path: 'a.txt.bak', if_match: null }, { path: 'styles.css', if_match: null }] });
    await writeFile(join(root, 'styles.css'), 'x');
    const present = await files.write('art_c', batch('2'), 'agent', { atomic: true, guards: [{ path: 'styles.css', if_match: null }] });
    assert.deepEqual(refused, [{ path: 'index.html', conflict: true, etag: sha256('v1') }]);
    assert.deepEqual(present, [{ path: 'styles.css', conflict: true, etag: sha256('x') }]);
    assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'a1');
    assert.equal(await readFile(join(root, 'b.txt'), 'utf8'), 'b1');
  }));

test('a guard named twice, also written, outside the folder or with a bad etag fails the request before anything changes', () =>
  withArtifact(async (files, root) => {
    await writeFile(join(root, 'index.html'), 'v1');
    const write = [{ path: 'notes.txt', content: b64('n') }];
    const bad: Array<Array<{ path: string; if_match: string | null }>> = [
      [{ path: 'index.html', if_match: sha256('v1') }, { path: 'index.html', if_match: sha256('v1') }],
      [{ path: 'notes.txt', if_match: null }],
      [{ path: '../art_x/index.html', if_match: null }],
      [{ path: '/etc/passwd', if_match: null }],
      [{ path: 'index.html', if_match: 'v1' }],
      [{ path: 'index.html', if_match: sha256('v1').toUpperCase() }],
      [{ path: 'index.html', if_match: 42 as unknown as string }],
    ];
    for (const guards of bad) await assert.rejects(files.write('art_c', write, 'agent', { atomic: true, guards }), { code: 'invalid_argument' }, JSON.stringify(guards));
    await assert.rejects(readFile(join(root, 'notes.txt')), { code: 'ENOENT' });
  }));
