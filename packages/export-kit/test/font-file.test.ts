import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { inspectFontFile } from '../src/font-file.ts';

// Font files assembled here table by table (only the header and directory are read), plus a real WOFF2 face.

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u32 = (...values: number[]): number[] => values.flatMap((value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
const tagBytes = (tag: string): number[] => Array.from(tag, (char) => char.charCodeAt(0));

/** A `head` table with its magic number. */
const head = (magic = 0x5f0f3cf5): number[] => [...u32(0x00010000, 0x00010000, 0, magic), ...new Array(38).fill(0)];
/** An OS/2 table with the given `fsType`. */
const os2 = (fsType: number): number[] => [...u16(4, 500, 400, 5, fsType), ...new Array(86).fill(0)];
const filler = (n = 8): number[] => new Array(n).fill(0);

function sfnt(tables: Record<string, number[]>, version = 0x00010000): Uint8Array {
  const entries = Object.entries(tables);
  const header = [...u32(version), ...u16(entries.length, 0, 0, 0)];
  let offset = 12 + entries.length * 16;
  const directory: number[] = [];
  const data: number[] = [];
  for (const [tag, bytes] of entries) {
    directory.push(...tagBytes(tag), ...u32(0, offset, bytes.length));
    const padded = [...bytes, ...new Array((4 - (bytes.length % 4)) % 4).fill(0)];
    data.push(...padded);
    offset += padded.length;
  }
  return Uint8Array.from([...header, ...directory, ...data]);
}

const tables = (extra: Record<string, number[]> = {}): Record<string, number[]> => ({ cmap: filler(), head: head(), hhea: filler(36), hmtx: filler(), maxp: filler(6), glyf: filler(), loca: filler(), ...extra });

const woff2 = readFileSync(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));

describe('inspectFontFile', () => {
  it('reads TrueType, CFF OpenType and collections, with their licence', () => {
    assert.deepEqual(inspectFontFile(sfnt(tables())), { ok: true, container: 'truetype', extension: 'ttf', embedding: 'default' });
    assert.deepEqual(inspectFontFile(sfnt({ ...tables(), 'CFF ': filler() }, 0x4f54544f)), { ok: true, container: 'opentype', extension: 'otf', embedding: 'default' });
    const face = sfnt(tables());
    // A collection whose one face starts after the 16-byte TTC header.
    const ttc = new Uint8Array(16 + face.length);
    ttc.set([...tagBytes('ttcf'), ...u32(0x00010000, 1, 16)]);
    const shifted = Uint8Array.from(face);
    const view = new DataView(shifted.buffer);
    for (let i = 0; i < view.getUint16(4); i++) view.setUint32(12 + i * 16 + 8, view.getUint32(12 + i * 16 + 8) + 16);
    ttc.set(shifted, 16);
    assert.deepEqual(inspectFontFile(ttc), { ok: true, container: 'collection', extension: 'ttc', embedding: 'whole' });
  });

  it('reads a real WOFF2 face, and refuses it cut short', () => {
    assert.deepEqual(inspectFontFile(woff2), { ok: true, container: 'woff2', extension: 'woff2', embedding: 'unknown' });
    const cut = inspectFontFile(woff2.subarray(0, woff2.length - 100));
    assert.equal(cut.ok, false);
    assert.match(cut.ok ? '' : cut.problem, /cut off/);
  });

  it('reads the OS/2 embedding flags the capture honours', () => {
    assert.equal((inspectFontFile(sfnt(tables({ 'OS/2': os2(0x0002) }))) as { embedding: string }).embedding, 'blocked');
    assert.equal((inspectFontFile(sfnt(tables({ 'OS/2': os2(0x0200) }))) as { embedding: string }).embedding, 'blocked');
    assert.equal((inspectFontFile(sfnt(tables({ 'OS/2': os2(0x0100) }))) as { embedding: string }).embedding, 'whole');
    assert.equal((inspectFontFile(sfnt(tables({ 'OS/2': os2(0x0008) }))) as { embedding: string }).embedding, 'default');
  });

  it('refuses files a browser would drop: damaged, cut off, or not fonts at all', () => {
    const problem = (bytes: Uint8Array | string): string => {
      const found = inspectFontFile(typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes);
      assert.equal(found.ok, false);
      return found.ok ? '' : found.problem;
    };
    assert.match(problem(new Uint8Array()), /empty/);
    assert.match(problem('<!DOCTYPE html><html><body>404 Not Found</body></html>'), /web page/);
    assert.match(problem(Uint8Array.from([0x50, 0x4b, 3, 4, ...filler(40)])), /ZIP/);
    assert.match(problem('Lorem ipsum dolor sit amet, consectetur'), /not a TrueType/);
    const whole = sfnt(tables());
    assert.match(problem(whole.subarray(0, whole.length - 20)), /cut off/);
    const { maxp: _maxp, cmap: _cmap, ...missing } = tables();
    assert.match(problem(sfnt(missing)), /no 'cmap', 'maxp' tables/);
    assert.match(problem(sfnt(tables({ head: head(0) }))), /'head' table is damaged/);
    // The magic number is in the file, but the table is declared shorter than the 54 bytes the format gives it.
    for (const length of [8, 16, 53]) {
      const short = sfnt(tables());
      new DataView(short.buffer).setUint32(12 + Object.keys(tables()).indexOf('head') * 16 + 12, length);
      assert.match(problem(short), /'head' table is damaged/, `${length} bytes`);
    }
    assert.match(problem(Uint8Array.from([...u32(0x00010000), ...u16(0, 0, 0, 0)])), /no tables/);
  });
});
