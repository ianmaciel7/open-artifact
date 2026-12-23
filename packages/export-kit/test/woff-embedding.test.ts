import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { inspectFontFile, readFontFile } from '../src/font-file.ts';
import { fontCaptureEmbedding, sfntCaptureEmbedding } from '../src/font-subset.ts';

// WOFF 1.0 files assembled here: a header, a table directory, and each table stored as is or zlib-compressed,
// as the WOFF 1.0 specification lays them out. Only the OS/2 embedding flags (fsType) are read.

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u32 = (...values: number[]): number[] => values.flatMap((value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
const tagBytes = (tag: string): number[] => Array.from(tag, (char) => char.charCodeAt(0));
const pad = (bytes: number[]): number[] => [...bytes, ...new Array<number>((4 - (bytes.length % 4)) % 4).fill(0)];

/** A 96-byte OS/2 table (version 4) with the given `fsType`. */
const os2 = (fsType: number): number[] => [...u16(4, 500, 400, 5, fsType), ...new Array<number>(86).fill(0)];
const head = (): number[] => [...u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5), ...new Array<number>(38).fill(0)];
const filler = (n = 8): number[] => new Array<number>(n).fill(0);
const tables = (fsType?: number): Record<string, number[]> => ({
  cmap: filler(), head: head(), hhea: filler(36), hmtx: filler(), maxp: filler(6), ...(fsType === undefined ? {} : { 'OS/2': os2(fsType) }),
});

/** A WOFF 1.0 file of these tables; `compress` names the tables stored zlib-compressed. */
function woff(entries: Record<string, number[]>, compress: readonly string[] = [], edit?: (directory: number[][]) => void): Uint8Array {
  const list = Object.entries(entries);
  const stored = list.map(([tag, data]) => {
    const packed = compress.includes(tag) ? [...deflateSync(Uint8Array.from(data))] : data;
    return { tag, data, packed };
  });
  let offset = 44 + list.length * 20;
  const directory: number[][] = [];
  const body: number[] = [];
  for (const { tag, data, packed } of stored) {
    directory.push([...tagBytes(tag), ...u32(offset, packed.length, data.length, 0)]);
    const padded = pad(packed);
    body.push(...padded);
    offset += padded.length;
  }
  edit?.(directory);
  const sfntSize = 12 + list.length * 16 + list.reduce((sum, [, data]) => sum + pad(data).length, 0);
  const header = [...tagBytes('wOFF'), ...u32(0x00010000, offset), ...u16(list.length, 0), ...u32(sfntSize), ...u16(1, 0), ...u32(0, 0, 0, 0, 0)];
  return Uint8Array.from([...header, ...directory.flat(), ...body]);
}

describe('WOFF 1.0 embedding permissions', () => {
  it('reads the OS/2 flags of a stored table, as for a raw font', async () => {
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0002))), 'blocked', 'Restricted License');
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0200))), 'blocked', 'bitmap only');
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0100))), 'whole', 'no subsetting');
    for (const flags of [0, 0x0004, 0x0008]) assert.equal(await fontCaptureEmbedding(woff(tables(flags))), 'default', flags.toString(16));
  });

  it('inflates a compressed OS/2 table to read its flags', async () => {
    const all = Object.keys(tables(0));
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0002), ['OS/2'])), 'blocked');
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0208), all)), 'blocked');
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0104), all)), 'whole');
    assert.equal(await fontCaptureEmbedding(woff(tables(0x0008), all)), 'default');
  });

  it('allows a font with no OS/2 table, as for a raw font', async () => {
    assert.equal(await fontCaptureEmbedding(woff(tables())), 'default');
  });

  it('blocks a WOFF whose OS/2 table cannot be read: cut off, too short, inflating wrong, or listed twice', async () => {
    const blocked = async (bytes: Uint8Array, why: string) => assert.equal(await fontCaptureEmbedding(bytes), 'blocked', why);
    const restricted = woff(tables(0x0002), ['OS/2']);
    await blocked(restricted.subarray(0, restricted.length - 8), 'cut off');
    await blocked(woff({ ...tables(), 'OS/2': [0, 4, 1, 244] }), 'shorter than its flags');
    // The directory says the table inflates to more (or fewer) bytes than it does.
    await blocked(woff(tables(0), ['OS/2'], (directory) => { directory.at(-1)!.splice(12, 4, ...u32(120)); }), 'wrong original length');
    await blocked(woff(tables(0), ['OS/2'], (directory) => { directory.at(-1)!.splice(12, 4, ...u32(40)); }), 'inflates past its original length');
    // Garbage where the compressed table should be.
    const garbage = woff(tables(0), ['OS/2']);
    const at = new DataView(garbage.buffer).getUint32(44 + 5 * 20 + 4);
    garbage.fill(0xff, at, at + 8);
    await blocked(garbage, 'not zlib data');
    const twice = woff(tables(0), [], (directory) => { directory[4]!.splice(0, 4, ...tagBytes('OS/2')); });
    await blocked(twice, 'two OS/2 tables');
  });

  it('keeps the existing answers for raw fonts, collections and WOFF2', async () => {
    const woff2 = readFileSync(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));
    assert.equal(await fontCaptureEmbedding(woff2), sfntCaptureEmbedding(woff2));
    assert.equal(await fontCaptureEmbedding(new Uint8Array()), 'default');
  });

  it('lets the font file reader report a WOFF font\'s licence instead of "unknown"', async () => {
    const restricted = woff(tables(0x0002), ['OS/2']);
    assert.deepEqual(inspectFontFile(restricted), { ok: true, container: 'woff', extension: 'woff', embedding: 'unknown' });
    assert.deepEqual(await readFontFile(restricted), { ok: true, container: 'woff', extension: 'woff', embedding: 'blocked' });
    assert.deepEqual(await readFontFile(woff(tables(0x0008))), { ok: true, container: 'woff', extension: 'woff', embedding: 'default' });
    const broken = await readFontFile(Uint8Array.from(tagBytes('wOFF')));
    assert.equal(broken.ok, false);
  });
});
