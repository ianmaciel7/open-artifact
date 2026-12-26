/**
 * `checkZip` and `unpackZip` (src/zip.ts), against zips built here byte by byte: every way a package or an archive
 * from anyone can try to write outside its folder, pass for something else, or unpack to more than it says.
 */
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { archiveEntries, checkZip, entryBytes, moveIntoPlace, readZip, unpackEntry, unpackEntrySync, unpackZip, ZipError, ZipRefusal, zipBytes, zipEntries, type ZipRules } from '../src/zip.ts';
import { rawZip, type RawEntry } from './zip-builder.ts';

const RULES: ZipRules = { noun: 'a test zip', maxFiles: 10, maxBytes: 1 << 20, maxFileBytes: 1 << 19 };
const tmp = mkdtempSync(join(tmpdir(), 'open-artifacts-zip-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** checkZip refuses `entries` with `code`, its message matching `message`. */
function refused(entries: RawEntry[], message: RegExp, code: 'invalid' | 'too_large' = 'invalid', rules: ZipRules = RULES): void {
  assert.throws(
    () => checkZip(rawZip(entries), rules),
    (error: unknown) => error instanceof ZipRefusal && error.code === code && message.test(error.message),
    `${entries.map((e) => JSON.stringify(e.name)).join(', ')} should be refused with ${message}`,
  );
}

describe('checkZip', () => {
  it('takes one top folder of plain files, and drops the top folder from the paths', () => {
    const { top, files } = checkZip(rawZip([{ name: 'pkg/a.txt', data: 'a' }, { name: 'pkg/dir/b.txt', data: 'bb' }]), RULES);
    assert.equal(top, 'pkg');
    assert.deepEqual(
      files.map((f) => [f.path, f.entry.size]),
      [
        ['a.txt', 1],
        ['dir/b.txt', 2],
      ],
    );
  });

  it('refuses an absolute path, by slash or by drive letter', () => {
    refused([{ name: '/etc/passwd', data: 'x' }], /absolute/);
    refused([{ name: 'C:/Windows/x', data: 'x' }], /absolute/);
  });

  it('refuses .., an empty step and a "." step', () => {
    refused([{ name: 'pkg/../evil.txt', data: 'x' }], /climbs out/);
    refused([{ name: 'pkg/a/../../evil.txt', data: 'x' }], /climbs out/);
    refused([{ name: 'pkg//a.txt', data: 'x' }], /empty or "\." step/);
    refused([{ name: 'pkg/./a.txt', data: 'x' }], /empty or "\." step/);
  });

  it('refuses a backslash and a NUL in a name', () => {
    refused([{ name: 'pkg\\..\\evil.txt', data: 'x' }], /backslash or a NUL/);
    refused([{ name: 'pkg/a\0.txt', data: 'x' }], /backslash or a NUL/);
  });

  it('refuses names that differ only by case or by Unicode normalization', () => {
    refused([{ name: 'pkg/Readme.md', data: 'a' }, { name: 'pkg/README.md', data: 'b' }], /twice/);
    refused([{ name: 'pkg/caf\u00e9.txt', data: 'a' }, { name: 'pkg/cafe\u0301.txt', data: 'b' }], /twice/);
    refused([{ name: 'pkg/a.txt', data: 'a' }, { name: 'pkg/a.txt', data: 'b' }], /twice/);
  });

  it('refuses a name that is both a file and a folder', () => {
    refused([{ name: 'pkg/a', data: 'a' }, { name: 'pkg/A/b.txt', data: 'b' }], /both as a file and as a folder/);
  });

  it('refuses entries outside the single top folder, and a file at the top', () => {
    refused([{ name: 'one/a.txt', data: 'a' }, { name: 'two/b.txt', data: 'b' }], /more than one top folder/);
    refused([{ name: 'a.txt', data: 'a' }], /at the top of the zip/);
  });

  it('refuses a symbolic link and a device, by the Unix mode', () => {
    refused([{ name: 'pkg/link', data: '/etc/passwd', method: 0, mode: 0o120777 }], /symbolic link or a device/);
    refused([{ name: 'pkg/tty', method: 0, mode: 0o020644 }], /symbolic link or a device/);
    refused([{ name: 'pkg/fifo', method: 0, mode: 0o010644 }], /symbolic link or a device/);
  });

  it('refuses a folder entry unless folders are taken, and a folder with data', () => {
    refused([{ name: 'pkg/', method: 0 }, { name: 'pkg/a.txt', data: 'a' }], /folder entry/);
    const rules = { ...RULES, folders: true };
    assert.equal(checkZip(rawZip([{ name: 'pkg/', method: 0 }, { name: 'pkg/a.txt', data: 'a' }]), rules).files.length, 1);
    refused([{ name: 'pkg/dir/', data: 'x', method: 0, mode: 0o040755 }], /has data/, 'invalid', rules);
  });

  it('refuses encryption and other packing methods', () => {
    refused([{ name: 'pkg/a.txt', data: 'a', flags: 0x0801 }], /encrypted/);
    refused([{ name: 'pkg/a.txt', data: 'a', method: 12 }], /method 12/);
  });

  it('refuses more files, and more bytes declared, than the limits', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `pkg/f${i}.txt`, data: 'x' }));
    refused(many, /more than 10 files/, 'too_large');
    refused([{ name: 'pkg/big.bin', data: 'x', declaredSize: (1 << 19) + 1 }], /more than/, 'too_large');
    const half = { data: 'x', declaredSize: 1 << 19 };
    refused([{ name: 'pkg/a.bin', ...half }, { name: 'pkg/b.bin', ...half }, { name: 'pkg/c.bin', ...half }], /unpacks to more than/, 'too_large');
  });

  it('caps each file by fileLimit of its path in place of maxFileBytes', () => {
    const rules: ZipRules = { ...RULES, fileLimit: (path) => (path.startsWith('small/') ? 4 : 1 << 20) };
    refused([{ name: 'pkg/small/a.txt', data: 'hello' }], /small\/a\.txt unpacks to 5 bytes, more than 4/, 'too_large', rules);
    assert.equal(checkZip(rawZip([{ name: 'pkg/small/a.txt', data: 'hey' }]), rules).files.length, 1);
    // Above maxFileBytes, within what fileLimit gives the path.
    const big = { name: 'pkg/big/a.bin', data: 'x', declaredSize: (1 << 19) + 1 };
    assert.equal(checkZip(rawZip([big]), rules).files.length, 1);
    refused([big], /more than 524288/, 'too_large');
  });

  it('refuses what accept refuses, with its message, and takes the rest', () => {
    const seen: string[] = [];
    const rules: ZipRules = {
      ...RULES,
      accept: (entry, path) => {
        seen.push(path);
        return path === 'secret.txt' ? `${entry.name} is kept out.` : null;
      },
    };
    const { files } = checkZip(rawZip([{ name: 'pkg/a.txt', data: 'a' }, { name: 'pkg/dir/b.txt', data: 'b' }]), rules);
    assert.deepEqual(files.map((f) => f.path), ['a.txt', 'dir/b.txt']);
    assert.deepEqual(seen, ['a.txt', 'dir/b.txt']);
    refused([{ name: 'pkg/a.txt', data: 'a' }, { name: 'pkg/secret.txt', data: 's' }], /^pkg\/secret\.txt is kept out\.$/, 'invalid', rules);
    // Folder entries are skipped, not put to accept; a name the built-in checks refuse never reaches it.
    seen.length = 0;
    checkZip(rawZip([{ name: 'pkg/', method: 0 }, { name: 'pkg/a.txt', data: 'a' }]), { ...rules, folders: true });
    assert.deepEqual(seen, ['a.txt']);
    seen.length = 0;
    refused([{ name: 'pkg/../secret.txt', data: 's' }], /climbs out/, 'invalid', rules);
    assert.deepEqual(seen, []);
  });

  it('without hooks takes a non-Unix entry as a plain file and caps every file by maxFileBytes', () => {
    const { files } = checkZip(rawZip([{ name: 'pkg/dos.txt', data: 'x', madeBy: 20, mode: 0 }]), RULES);
    assert.deepEqual(files.map((f) => [f.path, f.mode]), [['dos.txt', 0o644]]);
    refused([{ name: 'pkg/small/a.bin', data: 'x', declaredSize: (1 << 19) + 1 }], /more than 524288/, 'too_large');
  });

  it('refuses a stored file whose sizes differ', () => {
    refused([{ name: 'pkg/a.txt', data: 'abc', method: 0, declaredSize: 2 }], /stored but its sizes differ/);
  });

  it('refuses something that is not a zip, and an empty zip', () => {
    assert.throws(() => checkZip(Buffer.from('not a zip at all, just some text'), RULES), /not a zip/);
    assert.throws(() => checkZip(rawZip([]), RULES), /empty/);
  });

  it('refuses a damaged local header as ZipRefusal instead of leaking ZipError', () => {
    const broken = Buffer.from(rawZip([{ name: 'pkg/a.txt', data: 'abc' }]));
    broken.writeUInt32LE(0, 0);
    assert.throws(
      () => checkZip(broken, RULES),
      (error: unknown) => error instanceof ZipRefusal && error.code === 'invalid' && /damaged/.test(error.message),
    );
  });

  it('finds the real end-of-central-directory when the archive comment contains the EOCD signature', () => {
    const base = rawZip([{ name: 'pkg/a.txt', data: 'hello' }]);
    const commented = (comment: Buffer): Buffer => {
      const zip = Buffer.concat([base, comment]);
      zip.writeUInt16LE(comment.length, base.length - 2);
      return zip;
    };
    // The signature has to sit 22 bytes or more before the end of the file: nearer than that, the search never
    // reads it. Followed by text, by zeros (a record with an empty comment, to a loose reader), and by a whole
    // made-up record that claims 30 000 entries.
    const fake = Buffer.alloc(22);
    fake.writeUInt32LE(0x06054b50, 0);
    fake.writeUInt16LE(30000, 10);
    fake.writeUInt16LE(8, 20);
    for (const comment of [
      Buffer.from(`note PK\x05\x06${'x'.repeat(40)}`, 'latin1'),
      Buffer.concat([Buffer.from('PK\x05\x06', 'latin1'), Buffer.alloc(40)]),
      Buffer.concat([Buffer.from('made by hand '), fake, Buffer.alloc(8, 0x20), Buffer.from(' and more')]),
    ]) {
      const { top, files } = checkZip(commented(comment), RULES);
      assert.equal(top, 'pkg');
      assert.deepEqual(files.map((file) => file.path), ['a.txt']);
    }
  });

  it('reads a zip with bytes after its end record, as unzip tools do', () => {
    const base = rawZip([{ name: 'pkg/a.txt', data: 'hello' }]);
    // What a transfer leaves behind: a newline, a block of padding.
    for (const extra of [Buffer.from('\n'), Buffer.from('\r\n'), Buffer.alloc(512)]) {
      const zip = Buffer.concat([base, extra]);
      assert.deepEqual(checkZip(zip, RULES).files.map((file) => file.path), ['a.txt']);
      assert.equal(readZip(zip, 1 << 20).get('pkg/a.txt')!().toString(), 'hello');
    }
    // With a comment of its own as well.
    const comment = Buffer.from('made by hand');
    const commented = Buffer.concat([base, comment, Buffer.from('\n')]);
    commented.writeUInt16LE(comment.length, base.length - 2);
    assert.deepEqual(checkZip(commented, RULES).files.map((file) => file.path), ['a.txt']);
    // Past the longest comment there is nothing to find, and a comment cut short is no record.
    assert.throws(() => zipEntries(Buffer.concat([base, Buffer.alloc(0x10000)])), (error: unknown) => error instanceof ZipError && error.code === 'not_zip');
    const cut = Buffer.from(base);
    cut.writeUInt16LE(5, base.length - 2);
    assert.throws(() => zipEntries(cut), (error: unknown) => error instanceof ZipError && error.code === 'not_zip');
  });

  it('enforces maxBytes for stored entries and rejects truncated entry data', async () => {
    const stored = rawZip([{ name: 'pkg/big.txt', data: '0123456789', method: 0 }]);
    const [entry] = zipEntries(stored).entries;
    assert.ok(entry);
    await assert.rejects(unpackEntry(stored, entry, 5), RangeError);
    assert.throws(() => unpackEntrySync(stored, entry, 5), RangeError);
    const lazy = readZip(stored, 5);
    assert.throws(() => lazy.get('pkg/big.txt')!(), RangeError);
    assert.throws(
      () => entryBytes(stored, { ...entry, packedSize: stored.length }),
      (error: unknown) => error instanceof ZipError && error.code === 'damaged',
    );
  });
});

describe('unpackZip', () => {
  /** Nothing of a failed unpack is left beside `dest`. */
  const leftovers = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

  it('unpacks into a dot folder beside the destination, then moves it into place', async () => {
    const bytes = rawZip([{ name: 'pkg/a.txt', data: 'hello' }, { name: 'pkg/sub/b.txt', data: 'world' }]);
    const { files } = checkZip(bytes, RULES);
    const parent = join(tmp, 'ok');
    const dest = join(parent, 'pkg');
    const out = await unpackZip(bytes, files, dest, RULES.maxBytes);
    assert.match(out.temp, /[\\/]\.pkg\.[0-9a-f]+\.unpack$/);
    assert.equal(existsSync(dest), false, 'nothing at the destination before the move');
    await moveIntoPlace(out.temp, dest);
    assert.equal(readFileSync(join(dest, 'sub', 'b.txt'), 'utf8'), 'world');
    assert.deepEqual(leftovers(parent), ['pkg']);
  });

  it('a zip bomb: a file that inflates past the size it declares fails while inflating, and leaves nothing', async () => {
    // 4 MiB of zeros deflates to a few KiB; the directory says 100 bytes, which every limit allows.
    const bytes = rawZip([{ name: 'pkg/bomb.bin', data: Buffer.alloc(4 << 20), declaredSize: 100 }]);
    const { files } = checkZip(bytes, RULES);
    const parent = join(tmp, 'bomb');
    await assert.rejects(unpackZip(bytes, files, join(parent, 'pkg'), RULES.maxBytes), (error: unknown) => error instanceof ZipRefusal && error.code === 'too_large');
    assert.deepEqual(leftovers(parent), []);
  });

  it('a file whose CRC does not hold fails, and leaves nothing', async () => {
    const bytes = rawZip([{ name: 'pkg/a.txt', data: 'fine' }, { name: 'pkg/b.txt', data: 'tampered', crc: 1234 }]);
    const { files } = checkZip(bytes, RULES);
    const parent = join(tmp, 'crc');
    await assert.rejects(unpackZip(bytes, files, join(parent, 'pkg'), RULES.maxBytes), /CRC/);
    assert.deepEqual(leftovers(parent), []);
  });

  it('counts the bytes actually inflated against the total', async () => {
    const bytes = rawZip([{ name: 'pkg/a.bin', data: Buffer.alloc(600) }, { name: 'pkg/b.bin', data: Buffer.alloc(600) }]);
    const { files } = checkZip(bytes, RULES);
    const parent = join(tmp, 'total');
    await assert.rejects(unpackZip(bytes, files, join(parent, 'pkg'), 1000), /more than 1000 bytes/);
    assert.deepEqual(leftovers(parent), []);
  });

  it('refuses to move into a destination that exists by then', async () => {
    const bytes = await zipBytes([]);
    assert.ok(bytes.length > 0);
    const good = rawZip([{ name: 'pkg/a.txt', data: 'a' }]);
    const parent = join(tmp, 'exists');
    const out = await unpackZip(good, checkZip(good, RULES).files, join(parent, 'pkg'), RULES.maxBytes);
    const again = await unpackZip(good, checkZip(good, RULES).files, join(parent, 'pkg'), RULES.maxBytes);
    await moveIntoPlace(out.temp, join(parent, 'pkg'));
    await assert.rejects(moveIntoPlace(again.temp, join(parent, 'pkg')), /exists already/);
    assert.deepEqual(leftovers(parent), ['pkg']);
  });

  it('zips bytes held in memory: no file is read', async () => {
    const mtime = new Date();
    const text = Buffer.from('hello '.repeat(100));
    const bytes = await zipBytes([
      { name: 'pkg/a.txt', file: join(tmp, 'not-there'), data: text, size: text.byteLength, mode: 0o644, mtime },
      { name: 'pkg/b.png', file: '', data: new Uint8Array([1, 2, 3]), size: 3, mode: 0o644, mtime },
    ]);
    const { files } = checkZip(bytes, RULES);
    const out = await unpackZip(bytes, files, join(tmp, 'memory', 'pkg'), RULES.maxBytes);
    assert.equal(readFileSync(join(out.temp, 'a.txt'), 'utf8'), text.toString('utf8'));
    assert.deepEqual([...readFileSync(join(out.temp, 'b.png'))], [1, 2, 3]);
  });
});

describe('archiveEntries and a page’s kept versions', () => {
  const make = (name: string, type: string): string => {
    const root = join(tmp, name);
    for (const [path, text] of Object.entries({ '.artifact.json': JSON.stringify({ type, id: name, release: null }), 'index.html': '<p>now</p>', 'history/index.json': '{}', 'history/blobs/ab': '<p>removed text</p>' })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  };
  const inner = (root: string, entries: { name: string }[]): string[] => entries.map((e) => e.name.slice(basename(root).length + 1));

  it('leaves a page’s history/ out of its zip, the download and the publish alike', async () => {
    const root = make('a-page', 'page');
    assert.deepEqual(inner(root, await archiveEntries(root)), ['.artifact.json', 'index.html']);
    const zipped = readZip(await zipBytes(await archiveEntries(root)), 1 << 20);
    assert.deepEqual([...zipped.keys()].sort(), ['a-page/.artifact.json', 'a-page/index.html']);
    // A page's file that is only named like the folder, deeper down, is the page's own and stays.
    mkdirSync(join(root, 'docs', 'history'), { recursive: true });
    writeFileSync(join(root, 'docs', 'history', 'notes.html'), 'x');
    assert.ok(inner(root, await archiveEntries(root)).includes('docs/history/notes.html'));
  });

  it('keeps an editor’s history/, which its import brings back', async () => {
    const root = make('a-design', 'design');
    assert.deepEqual(inner(root, await archiveEntries(root)), ['.artifact.json', 'history/blobs/ab', 'history/index.json', 'index.html']);
  });
});

describe('archiveEntries when a file cannot be looked at', () => {
  /** Runs `run` while `stat` of `failing` fails with `code`, as the disk would give it. */
  const withStatError = async <T>(failing: string, code: string, run: () => Promise<T>): Promise<T> => {
    const original = fsPromises.stat;
    fsPromises.stat = ((path: Parameters<typeof original>[0], ...rest: unknown[]) =>
      String(path) === failing ? Promise.reject(Object.assign(new Error(`${code}: stat '${String(path)}'`), { code })) : (original as (...args: unknown[]) => unknown)(path, ...rest)) as typeof original;
    syncBuiltinESMExports();
    try {
      return await run();
    } finally {
      fsPromises.stat = original;
      syncBuiltinESMExports();
    }
  };
  const make = (name: string): string => {
    const root = join(tmp, name);
    mkdirSync(join(root, '_blobs'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<p>x</p>');
    writeFileSync(join(root, '_blobs', 'b1.png'), 'png');
    writeFileSync(join(root, '_blobs', 'b1.json'), '{}');
    return root;
  };

  it('fails, rather than leave the file out of the zip, when the disk refuses it (EACCES, EIO)', async () => {
    for (const [code, file] of [['EACCES', join('_blobs', 'b1.png')], ['EIO', join('_blobs', 'b1.json')]] as const) {
      const root = make(`unreadable-${code}`);
      await assert.rejects(withStatError(join(root, file), code, () => archiveEntries(root)), (error: NodeJS.ErrnoException) => error.code === code, `${code} on ${file}`);
    }
  });

  it('still leaves out a file removed while the folder is read (ENOENT)', async () => {
    const root = make('removed-meanwhile');
    const entries = await withStatError(join(root, 'index.html'), 'ENOENT', () => archiveEntries(root));
    assert.deepEqual(entries.map((e) => e.name), ['removed-meanwhile/_blobs/b1.json', 'removed-meanwhile/_blobs/b1.png']);
  });
});
