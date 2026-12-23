/**
 * What of an artifact folder goes to the share service (`web-share-files.ts`): the export archive's files minus the
 * version history, the comments, the agent channel and every dot file; uploads listed at `_blob/<id>` with their
 * content type; names the service refuses left out and named; sha256s cached by size and time. And the protocol's path
 * rules and viewer choice (`share.ts`).
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { webSharePathKey, webSharePathProblem, webShareViewerFor } from '@openartifactsai/protocol';
import { listSharedFiles, listingDigest, manifestFiles, sharedPathOf, type HashCache } from '../src/web-share-files.ts';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const BLOB = '0123456789abcdef0123456789abcdef';

function folder(files: Record<string, string>): string {
  const root = tempDir('open-artifacts-share-files-');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('the manifest: the folder as an export carries it, minus history, comments, _agent and dot files', () => {
  const root = folder({
    '.artifact.json': '{"type":"slides"}',
    '.gitignore': 'x',
    'project/deck.json': '{"slides":[]}',
    'project/.hidden.json': '{}',
    'history/2026-01-01.json': '{}',
    'history/2026-01-02.json': '{}',
    'comments.json': '[]',
    '_agent/inbox.json': '{}',
    'doc/.sessions.json': '{}',
    'doc/index.md': '# Hi',
    'assets/logo.svg': '<svg/>',
    [`_blobs/${BLOB}`]: 'PNGBYTES',
    [`_blobs/${BLOB}.json`]: JSON.stringify({ contentType: 'image/png', sizeBytes: 8 }),
  });
  const listing = listSharedFiles(root);
  const paths = listing.files.map((f) => f.path);
  assert.deepEqual(paths, [`_blob/${BLOB}`, `_blobs/${BLOB}.json`, 'assets/logo.svg', 'doc/index.md', 'project/deck.json']);
  const blob = listing.files.find((f) => f.path === `_blob/${BLOB}`)!;
  assert.equal(blob.source, `_blobs/${BLOB}`);
  assert.equal(blob.content_type, 'image/png');
  assert.equal(blob.sha256, sha('PNGBYTES'));
  assert.equal(blob.size, 8);
  const deck = listing.files.find((f) => f.path === 'project/deck.json')!;
  assert.equal(deck.source, undefined, 'a file served at its own path names no source');
  assert.equal(deck.content_type, undefined);
  assert.equal(listing.bytes, listing.files.reduce((n, f) => n + f.size, 0));
  assert.equal(listing.leftOut.history, 2);
  assert.equal(listing.leftOut.comments, true);
  assert.equal(listing.leftOut.agent, true);
  // .artifact.json, .gitignore, project/.hidden.json and doc/.sessions.json.
  assert.equal(listing.leftOut.hidden, 4);
  assert.deepEqual(listing.leftOut.unservable, []);
  // The manifest entries carry no path on this computer.
  for (const entry of manifestFiles(listing.files)) assert.equal('file' in entry, false);
});

test('the Dev panel’s notes stay, with the pictures only they use; one the page uses too still goes', () => {
  const [own, both, record] = ['1'.repeat(32), '2'.repeat(32), '3'.repeat(32)] as const;
  const root = folder({
    'index.html': `<img src="_blob/${both}">`,
    'db/dev_notes/n1.json': JSON.stringify({ text: 'Private words', photos: [own, both], status: 'new' }),
    'db/dev_notes/n2.json': JSON.stringify({ text: `Asset ${BLOB} looks wrong`, photos: [record] }),
    'db/dev_notes/broken.json': '{',
    'db/dev_notes2/a.json': '{}',
    'db/shared/a.json': '{}',
    [`_blobs/${own}.png`]: 'own',
    [`_blobs/${both}.png`]: 'both',
    [`_blobs/${record}`]: 'record',
    [`_blobs/${record}.json`]: JSON.stringify({ contentType: 'image/png' }),
    [`_blobs/${BLOB}.png`]: 'an asset no file names: the page may list it',
  });
  const cache: HashCache = new Map();
  const listing = listSharedFiles(root, cache);
  assert.deepEqual(listing.files.map((f) => f.path).sort(), [`_blob/${BLOB}`, `_blob/${both}`, 'db/dev_notes2/a.json', 'db/shared/a.json', 'index.html']);
  assert.equal(listing.leftOut.notes, 3);
  assert.equal(listing.bytes, listing.files.reduce((n, f) => n + f.size, 0));
  assert.deepEqual([...cache.keys()].filter((path) => path.includes(own) || path.includes('dev_notes/')), []);
  // A new note is no new revision: nothing of it is shared.
  const before = listingDigest(listing.files);
  writeFileSync(join(root, 'db', 'dev_notes', 'n3.json'), JSON.stringify({ text: 'More', photos: [] }));
  assert.equal(listingDigest(listSharedFiles(root, cache).files), before);
  assert.equal(listSharedFiles(folder({ 'index.html': 'x' })).leftOut.notes, undefined);
});

test('sharedPathOf is the one folder-to-address mapping', () => {
  const ID2 = 'fedcba9876543210fedcba9876543210';
  const ID3 = 'abcdefabcdefabcdefabcdefabcdefab';
  const root = folder({
    [`_blobs/${BLOB}`]: 'bytes',
    [`_blobs/${BLOB}.json`]: JSON.stringify({ contentType: 'video/mp4' }),
    [`_blobs/${BLOB}.png`]: 'a second file of the same id',
    [`_blobs/${ID2}.webp`]: 'webp',
    [`_blobs/${ID3}`]: 'a bare file with no record',
    [`_blobs/${ID3}.json`.replace(ID3, 'ffffffffffffffffffffffffffffffff')]: '{"contentType":"image/png"}',
    '_blobs/notes.txt': 'x',
  });
  // A bare upload with its record: its record's type; the record and a second file of the id at their own paths.
  assert.deepEqual(sharedPathOf(`_blobs/${BLOB}`, root), { path: `_blob/${BLOB}`, content_type: 'video/mp4' });
  assert.deepEqual(sharedPathOf(`_blobs/${BLOB}.json`, root), { path: `_blobs/${BLOB}.json` });
  assert.deepEqual(sharedPathOf(`_blobs/${BLOB}.png`, root), { path: `_blobs/${BLOB}.png` });
  // An upload named by its extension: the type the extension means.
  assert.deepEqual(sharedPathOf(`_blobs/${ID2}.webp`, root), { path: `_blob/${ID2}`, content_type: 'image/webp' });
  // A bare file with no record is no upload; a record with no bare file beside it is one (its own bytes).
  assert.deepEqual(sharedPathOf(`_blobs/${ID3}`, root), { path: `_blobs/${ID3}` });
  assert.deepEqual(sharedPathOf('_blobs/ffffffffffffffffffffffffffffffff.json', root), {
    path: '_blob/ffffffffffffffffffffffffffffffff',
    content_type: 'application/json',
  });
  assert.deepEqual(sharedPathOf('_blobs/notes.txt', root), { path: '_blobs/notes.txt' });
  assert.deepEqual(sharedPathOf('_blobs/sub/a.png', root), { path: '_blobs/sub/a.png' });
  assert.deepEqual(sharedPathOf('project/deck.json', root), { path: 'project/deck.json' });
});

test('a bare upload takes its record type only when the type server serves it as that, else application/octet-stream', () => {
  const ids = ['11111111111111111111111111111111', '22222222222222222222222222222222', '33333333333333333333333333333333'];
  const root = folder({
    [`_blobs/${ids[0]}`]: 'a',
    [`_blobs/${ids[0]}.json`]: JSON.stringify({ contentType: 'font/woff2' }),
    [`_blobs/${ids[1]}`]: 'b',
    [`_blobs/${ids[1]}.json`]: 'not json',
    [`_blobs/${ids[2]}`]: 'c',
    [`_blobs/${ids[2]}.json`]: JSON.stringify({ contentType: 'Image/PNG; charset=binary' }),
  });
  for (const id of ids) assert.deepEqual(sharedPathOf(`_blobs/${id}`, root), { path: `_blob/${id}`, content_type: 'application/octet-stream' });
  // The unreadable record is still shared, at its own path, and so are the bytes.
  const listing = listSharedFiles(root);
  assert.deepEqual(
    listing.files.map((f) => [f.path, f.source ?? null, f.content_type ?? null]),
    ids.flatMap((id) => [
      [`_blob/${id}`, `_blobs/${id}`, 'application/octet-stream'],
      [`_blobs/${id}.json`, null, null],
    ]),
  );
});

const fixture = (path: string): string => join(import.meta.dirname, '..', '..', '..', 'test-artifacts', path);
const entries = (root: string) =>
  listSharedFiles(root)
    .files.filter((f) => f.path.startsWith('_blob'))
    .map(({ path, source, content_type }) => ({ path, source, content_type }));

test('uploads of real artifacts: a data dashboard and a motion piece name theirs by extension', () => {
  assert.deepEqual(entries(fixture('data/sales-and-signups')), [
    { path: '_blob/e82414ea60e7ef60791df5eea9765dd4', source: '_blobs/e82414ea60e7ef60791df5eea9765dd4.csv', content_type: 'text/csv' },
    { path: '_blob/ea57afeaa3487ff3415703888decc161', source: '_blobs/ea57afeaa3487ff3415703888decc161.json', content_type: 'application/json' },
  ]);
  assert.deepEqual(entries(fixture('motion/captions')), [
    { path: '_blob/10d123e87a510b7d8e25773aba9e616b', source: '_blobs/10d123e87a510b7d8e25773aba9e616b.png', content_type: 'image/png' },
    { path: '_blob/372d0a1ecd49fde3bca092e994f765d0', source: '_blobs/372d0a1ecd49fde3bca092e994f765d0.mp4', content_type: 'video/mp4' },
  ]);
});

test('an artifact with both kinds of upload: a bare one with its record, and one named by extension', () => {
  const ID2 = 'fedcba9876543210fedcba9876543210';
  const root = folder({
    'board.json': '{}',
    [`_blobs/${BLOB}`]: 'PNG',
    [`_blobs/${BLOB}.json`]: JSON.stringify({ contentType: 'image/png', sizeBytes: 3 }),
    [`_blobs/${ID2}.mp4`]: 'MP4',
  });
  assert.deepEqual(
    manifestFiles(listSharedFiles(root).files),
    [
      { path: `_blob/${BLOB}`, source: `_blobs/${BLOB}`, size: 3, sha256: sha('PNG'), content_type: 'image/png' },
      { path: `_blobs/${BLOB}.json`, size: 41, sha256: sha(JSON.stringify({ contentType: 'image/png', sizeBytes: 3 })) },
      { path: `_blob/${ID2}`, source: `_blobs/${ID2}.mp4`, size: 3, sha256: sha('MP4'), content_type: 'video/mp4' },
      { path: 'board.json', size: 2, sha256: sha('{}') },
    ],
  );
});

test('names the web cannot serve are left out and named: reserved folders, and two files at one address', () => {
  // A folder `_blob/<id>` of the artifact's own and the upload `_blobs/<id>` would both be served at `_blob/<id>`
  // (two names that differ only in case collide the same way, on a disk that can hold both).
  const root = folder({
    '_share/og.png': 'x',
    '_oa/x.js': 'x',
    [`_blob/${BLOB}`]: 'mine',
    [`_blobs/${BLOB}`]: 'upload',
    [`_blobs/${BLOB}.json`]: JSON.stringify({ contentType: 'image/png' }),
    'ok.txt': 'ok',
  });
  const listing = listSharedFiles(root);
  assert.deepEqual(
    listing.files.map((f) => [f.path, f.source ?? null]),
    [
      [`_blob/${BLOB}`, null],
      [`_blobs/${BLOB}.json`, null],
      ['ok.txt', null],
    ],
  );
  assert.deepEqual([...listing.leftOut.unservable].sort(), [`_blobs/${BLOB}`, '_oa/x.js', '_share/og.png']);
});

test('the sha256 cache: a file is hashed again only when its size or time changed; gone files leave it', () => {
  const root = folder({ 'a.txt': 'one', 'b.txt': 'two' });
  const cache: HashCache = new Map();
  const first = listSharedFiles(root, cache);
  assert.equal(cache.size, 2);
  // A cached sha256 is trusted while size and time are unchanged (proof it is not hashed again).
  cache.set('a.txt', { ...cache.get('a.txt')!, sha256: 'f'.repeat(64) });
  assert.equal(listSharedFiles(root, cache).files[0]!.sha256, 'f'.repeat(64));
  // A change of time (same size) is read again.
  writeFileSync(join(root, 'a.txt'), 'uno');
  utimesSync(join(root, 'a.txt'), new Date(), new Date(Date.now() + 5000));
  const again = listSharedFiles(root, cache);
  assert.equal(again.files[0]!.sha256, sha('uno'));
  assert.notEqual(listingDigest(again.files), listingDigest(first.files));
  assert.equal(listingDigest(listSharedFiles(root, cache).files), listingDigest(again.files), 'the same files, the same digest');
  rmSync(join(root, 'b.txt'));
  listSharedFiles(root, cache);
  assert.deepEqual([...cache.keys()], ['a.txt']);
});

test('the path rules and the viewer choice of the protocol', () => {
  for (const ok of ['index.html', 'project/deck.json', `_blob/${BLOB}`, 'é/ü.txt', 'a'.repeat(512)]) assert.equal(webSharePathProblem(ok), null, ok);
  for (const bad of ['', '/a', 'a/', 'a//b', './a', 'a/../b', '.git/x', 'a/.env', 'a\\b', 'a\u0001b', '_oa/x', '_SHARE/x', 'a'.repeat(513), 'é'.repeat(257)]) {
    assert.notEqual(webSharePathProblem(bad), null, JSON.stringify(bad));
  }
  assert.equal(webSharePathKey('Café.TXT'), webSharePathKey('café.txt'));
  assert.equal(webShareViewerFor('0.21.0', ['0.20.0', '0.21.2', '0.22.0']), '0.21.2');
  assert.equal(webShareViewerFor('0.21.2', ['0.21.2']), '0.21.2');
  assert.equal(webShareViewerFor('0.22.0-beta.1', ['0.22.0']), '0.22.0');
  // A release newer than every viewer is shown with the newest one, whatever order the service lists them in.
  assert.equal(webShareViewerFor('0.23.0', ['0.20.0', '0.22.0']), '0.22.0');
  assert.equal(webShareViewerFor('0.26.0', ['0.25.0', '0.21.2', '0.24.0']), '0.25.0');
  assert.equal(webShareViewerFor('1.0.0', ['0.25.0']), '0.25.0');
  // Only a service with no viewer at all has none for it.
  assert.equal(webShareViewerFor('0.26.0', []), null);
});
