/**
 * The writer refuses names its own importer would refuse (#68): two files whose names differ only in case or Unicode
 * form, or a file whose name is also a folder's, are said before a byte of the zip is written.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ArchiveNameClash, checkArchiveNames, checkZip, sendArchive, withoutDevNotes, writeArchive, writeZip, zipBytes, type ArchiveEntry, type ZipRules } from '../src/zip.ts';

const RULES: ZipRules = { noun: 'a test zip', maxFiles: 10, maxBytes: 1 << 20, maxFileBytes: 1 << 19 };
const tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-zip-names-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const entry = (name: string, text = name): ArchiveEntry => {
  const data = Buffer.from(text);
  return { name, file: '', data, size: data.byteLength, mode: 0o644, mtime: new Date() };
};

const clashes: Array<[string, string[]]> = [
  ['case', ['art/project/Logo.svg', 'art/project/logo.svg']],
  ['Unicode form', ['art/project/caf\u00e9.md', 'art/project/cafe\u0301.md']],
  ['a file and a folder, the file first', ['art/project/notes', 'art/project/Notes/a.md']],
  ['a file and a folder, the folder first', ['art/project/Notes/a.md', 'art/project/notes']],
];

describe('checkArchiveNames', () => {
  for (const [what, names] of clashes) {
    it(`refuses names that clash by ${what}, naming both`, () => {
      assert.throws(() => checkArchiveNames(names.map((name) => entry(name))), (error: unknown) => {
        assert.ok(error instanceof ArchiveNameClash);
        assert.equal(error.code, 'NAME_CLASH');
        for (const name of names) assert.ok(error.message.includes(name.slice(name.indexOf('/') + 1)), `${error.message} names ${name}`);
        return true;
      });
    });
  }

  it('refuses the same name twice', () => {
    assert.throws(() => checkArchiveNames([entry('art/a.md'), entry('art/a.md')]), (error: unknown) => error instanceof ArchiveNameClash && /a\.md is listed twice/.test(error.message));
  });

  it('takes names that are different on every disk, and their zip passes the import check', async () => {
    const entries = ['art/project/Logo.svg', 'art/project/logo-dark.svg', 'art/project/notes/a.md', 'art/project/caf\u00e9.md'].map((name) => entry(name));
    checkArchiveNames(entries);
    assert.equal(checkZip(await zipBytes(entries), RULES).files.length, 4);
  });
});

describe('withoutDevNotes: the zip for someone who is not the owner', () => {
  it('leaves out the notes and the uploads only they name; one another file names stays, and so does one no file names', async () => {
    const [own, both, loose] = ['1'.repeat(32), '2'.repeat(32), '3'.repeat(32)] as const;
    const entries = [
      entry('art/index.html', `<img src="_blob/${both}">`),
      entry('art/db/dev_notes/n1.json', JSON.stringify({ text: 'Private', photos: [own, both] })),
      entry('art/db/Dev_Notes/n2.json', '{'),
      entry('art/db/duvidas/q1.json', '{}'),
      entry(`art/_blobs/${own}`),
      entry(`art/_blobs/${own}.json`),
      entry(`art/_blobs/${both}.png`),
      entry(`art/_blobs/${loose}.png`),
    ];
    assert.deepEqual((await withoutDevNotes(entries)).map((e) => e.name), ['art/index.html', 'art/db/duvidas/q1.json', `art/_blobs/${both}.png`, `art/_blobs/${loose}.png`]);
    assert.equal(entries.length, 8, 'the owner’s own list is as it was');
  });
});

describe('writing a zip with clashing names', () => {
  it('writes nothing at all', async () => {
    let written = 0;
    await assert.rejects(writeZip(clashes[0]![1].map((name) => entry(name)), async () => void (written += 1)), ArchiveNameClash);
    assert.equal(written, 0);
    await assert.rejects(zipBytes(clashes[1]![1].map((name) => entry(name))), ArchiveNameClash);
  });

  // Only a disk that keeps case apart can hold both names; the others never make such a folder.
  const caseSensitive = process.platform === 'linux';

  it('leaves no zip and no temp file behind when the folder holds such names', { skip: !caseSensitive }, async () => {
    const root = join(tmp, 'Clash');
    mkdirSync(join(root, 'project'), { recursive: true });
    writeFileSync(join(root, 'project', 'Logo.svg'), '<svg/>');
    writeFileSync(join(root, 'project', 'logo.svg'), '<svg></svg>');
    const out = join(tmp, 'out');
    mkdirSync(out);
    await assert.rejects(writeArchive(root, join(out, 'clash.zip')), /project\/Logo\.svg.*project\/logo\.svg/);
    assert.deepEqual(readdirSync(out), []);
  });

  it('answers 409 with the reason before the download starts', { skip: !caseSensitive }, async () => {
    const root = join(tmp, 'Served');
    mkdirSync(join(root, 'project'), { recursive: true });
    writeFileSync(join(root, 'project', 'Readme.md'), 'a');
    writeFileSync(join(root, 'project', 'README.md'), 'b');
    const server: Server = createServer((req, res) => void sendArchive(req, res, root));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const response = await fetch(url);
      assert.equal(response.status, 409);
      const body = (await response.json()) as { code: string; message: string };
      assert.equal(body.code, 'conflict');
      assert.match(body.message, /README\.md/);
      assert.equal((await fetch(url, { method: 'HEAD' })).status, 409);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
    assert.ok(existsSync(root));
  });
});
