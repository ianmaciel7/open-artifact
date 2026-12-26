/**
 * Font uploads (issue #34, scenarios T34-1, T34-2 and T34-6): a file is read
 * before it is listed in `type.fonts`, a font whose licence forbids embedding
 * is refused, and the same bytes under another name are not taken in twice.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import { confirmFontImport, planFontImport, prepareFontImport, readFontCandidates, type FontImportPlan } from '../src/lib/font-import.ts';

const u16 = (...values: number[]): number[] => values.flatMap((value) => [(value >> 8) & 0xff, value & 0xff]);
const u32 = (...values: number[]): number[] => values.flatMap((value) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);

/** A TrueType font's header and tables (only what a browser checks first), with an OS/2 `fsType`. */
function truetype(fsType = 0): Uint8Array {
  const tables: [string, number[]][] = [
    ['OS/2', [...u16(4, 500, 400, 5, fsType), ...new Array(86).fill(0)]],
    ['cmap', new Array(8).fill(0)],
    ['head', [...u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5), ...new Array(40).fill(0)]],
    ['hhea', new Array(36).fill(0)],
    ['hmtx', new Array(8).fill(0)],
    ['maxp', new Array(8).fill(0)],
  ];
  let offset = 12 + tables.length * 16;
  const directory: number[] = [];
  const data: number[] = [];
  for (const [tag, bytes] of tables) {
    directory.push(...Array.from(tag, (char) => char.charCodeAt(0)), ...u32(0, offset, bytes.length));
    data.push(...bytes);
    offset += bytes.length;
  }
  return Uint8Array.from([...u32(0x00010000), ...u16(tables.length, 0, 0, 0), ...directory, ...data]);
}

/** The same font as a WOFF 1.0 file, every table zlib-compressed as font tools write them. */
function woff(font: Uint8Array): Uint8Array {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const count = view.getUint16(4);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 12 + i * 16;
    const data = font.subarray(view.getUint32(at + 8), view.getUint32(at + 8) + view.getUint32(at + 12));
    return { tag: [...font.subarray(at, at + 4)], data, packed: [...deflateSync(data)] };
  });
  let offset = 44 + count * 20;
  const directory: number[] = [];
  const body: number[] = [];
  for (const { tag, data, packed } of tables) {
    directory.push(...tag, ...u32(offset, packed.length, data.length, 0));
    const padded = [...packed, ...new Array((4 - (packed.length % 4)) % 4).fill(0)];
    body.push(...padded);
    offset += padded.length;
  }
  return Uint8Array.from([0x77, 0x4f, 0x46, 0x46, ...u32(0x00010000, offset), ...u16(count, 0), ...u32(font.length), ...u16(1, 0), ...u32(0, 0, 0, 0, 0), ...directory, ...body]);
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const WOFF2 = readFileSync(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));
/** A design system with one font already uploaded. */
const LISTING = { 'tokens.json': { hash: 't0' }, 'fonts/Brand-Regular.woff2': { hash: sha256(WOFF2) } };
const file = (bytes: Uint8Array | string, name: string): File => new File([typeof bytes === 'string' ? bytes : Buffer.from(bytes)], name);
const paths = (plan: { add: { path: string }[] }): string[] => plan.add.map((entry) => entry.path);

describe('uploading font files (issue #34)', () => {
  it('takes in a valid font, keeping a PT-BR file name readable', async () => {
    const plan = await prepareFontImport([file(truetype(), 'Acentuação-BoldItalic.ttf')], LISTING);
    assert.deepEqual(paths(plan), ['fonts/Acentuação-BoldItalic.ttf']);
    assert.deepEqual(plan.rejected, []);
  });

  it('refuses a file that is not a font, or is cut off, before listing it (T34-1)', async () => {
    const whole = truetype();
    const plan = await prepareFontImport(
      [file('<!DOCTYPE html><title>404</title>', 'Broken-Regular.woff2'), file(whole.subarray(0, whole.length - 30), 'Cut-Regular.ttf'), file(WOFF2.subarray(0, 2000), 'Half-Regular.woff2')],
      LISTING,
    );
    assert.deepEqual(paths(plan), []);
    assert.deepEqual(plan.rejected.map((entry) => entry.name), ['Broken-Regular.woff2', 'Cut-Regular.ttf', 'Half-Regular.woff2']);
    assert.match(plan.rejected[0]!.reason, /web page/);
    assert.match(plan.rejected[1]!.reason, /cut off/);
  });

  it('refuses a font whose licence forbids embedding (T34-2)', async () => {
    const plan = await prepareFontImport([file(truetype(0x0002), 'Restricted-Regular.ttf'), file(truetype(0x0008), 'Editable-Regular.ttf')], LISTING);
    assert.deepEqual(paths(plan), ['fonts/Editable-Regular.ttf']);
    assert.deepEqual(plan.rejected.map((entry) => entry.name), ['Restricted-Regular.ttf']);
    assert.match(plan.rejected[0]!.reason, /licence/);
  });

  it('does not take in the same file twice under another name (T34-6)', async () => {
    const plan = await prepareFontImport([file(WOFF2, 'brand copy.woff2'), file(truetype(), 'Mono-Regular.ttf'), file(truetype(), 'Mono-Regular (1).ttf')], LISTING);
    assert.deepEqual(paths(plan), ['fonts/Mono-Regular.ttf']);
    assert.deepEqual(plan.duplicates, [
      { name: 'brand copy.woff2', path: 'fonts/Brand-Regular.woff2' },
      { name: 'Mono-Regular (1).ttf', path: 'fonts/Mono-Regular.ttf' },
    ]);
  });

  it('reads the licence of a WOFF font too, with its tables compressed (T34-2)', async () => {
    const plan = await prepareFontImport([file(woff(truetype(0x0002)), 'Restricted.woff'), file(woff(truetype(0x0008)), 'Editable.woff')], LISTING);
    assert.deepEqual(plan.rejected.map((entry) => entry.name), ['Restricted.woff']);
    assert.match(plan.rejected[0]!.reason, /fsType/);
    assert.deepEqual(paths(plan), ['fonts/Editable.woff']);
  });

  it('gives a different font with a taken name a free path', async () => {
    const plan = await prepareFontImport([file(truetype(0x0008), 'Brand-Regular.woff2')], LISTING);
    assert.deepEqual(paths(plan), ['fonts/Brand-Regular.ttf']);
    const otherListing = { 'fonts/Other.woff2': { hash: 'different' } };
    const shown = await prepareFontImport([file(WOFF2.subarray(0), 'Other.woff2')], otherListing);
    const again = await prepareFontImport([file(WOFF2.subarray(0), 'Other.woff2')], otherListing, approve(shown));
    assert.deepEqual(paths(again), ['fonts/Other-2.woff2']);
  });

  it('stores a font under the extension of what it holds', async () => {
    const plan = await prepareFontImport([file(truetype(), 'Mislabelled-Regular.woff2'), file(truetype(0x0004), 'Outlines.otf')], LISTING);
    assert.deepEqual(paths(plan), ['fonts/Mislabelled-Regular.ttf', 'fonts/Outlines.otf']);
  });
});

/** The approval of exactly the fonts a plan asked about. */
const approve = (plan: FontImportPlan) => ({ confirmLicense: plan.unconfirmed.map(({ index, sha256: hash }) => ({ index, sha256: hash })) });

describe('a font whose licence cannot be read (issue #34, owner decision of 24/12)', () => {
  const NONE = { 'tokens.json': { hash: 't0' } };

  it('does not take in a WOFF2 file until the person confirms its licence', async () => {
    const plan = await prepareFontImport([file(WOFF2, 'Manrope-Medium.woff2'), file(truetype(0x0008), 'Editable-Regular.ttf')], NONE);
    assert.deepEqual(paths(plan), ['fonts/Editable-Regular.ttf']);
    assert.deepEqual(plan.unconfirmed.map(({ name, code }) => ({ name, code })), [{ name: 'Manrope-Medium.woff2', code: 'LICENSE_UNCONFIRMED' }]);
    assert.match(plan.unconfirmed[0]!.reason, /licence/);
    assert.match(plan.unconfirmed[0]!.reason, /confirm/);
    assert.deepEqual(plan.rejected, []);
  });

  it('takes it in once confirmed: its licence stays unknown, and the confirmation is recorded', async () => {
    const files = [file(WOFF2, 'Manrope-Medium.woff2'), file(truetype(0x0008), 'Editable-Regular.ttf')];
    const plan = await prepareFontImport(files, NONE, approve(await prepareFontImport(files, NONE)));
    assert.deepEqual(plan.unconfirmed, []);
    assert.deepEqual(plan.add.map(({ path, embedding, licenseConfirmed }) => ({ path, embedding, licenseConfirmed })), [
      { path: 'fonts/Manrope-Medium.woff2', embedding: 'unknown', licenseConfirmed: true },
      { path: 'fonts/Editable-Regular.ttf', embedding: 'default', licenseConfirmed: undefined },
    ]);
  });

  it('leaves a TrueType font whose licence allows embedding as it was, confirmed or not', async () => {
    const ttf = truetype(0x0008);
    const hash = sha256(ttf);
    for (const options of [undefined, { confirmLicense: [{ index: 0, sha256: hash }] }]) {
      const plan = await prepareFontImport([file(ttf, 'Editable-Regular.ttf')], NONE, options);
      assert.deepEqual(plan.add, [{ name: 'Editable-Regular.ttf', path: 'fonts/Editable-Regular.ttf', index: 0, sha256: hash, embedding: 'default' }]);
      assert.deepEqual(plan.unconfirmed, []);
    }
  });

  it('still refuses a font whose licence forbids embedding, even confirmed', async () => {
    const plan = await prepareFontImport([file(truetype(0x0002), 'Restricted-Regular.ttf')], NONE, { confirmLicense: [{ index: 0, sha256: sha256(truetype(0x0002)) }] });
    assert.deepEqual(paths(plan), []);
    assert.deepEqual(plan.rejected.map((entry) => entry.name), ['Restricted-Regular.ttf']);
  });

  it('reports a WOFF2 file already in the system as a duplicate, not as unconfirmed', async () => {
    const plan = await prepareFontImport([file(WOFF2, 'brand copy.woff2')], LISTING);
    assert.deepEqual(plan.unconfirmed, []);
    assert.equal(plan.duplicates.length, 1);
  });

  it('takes in only the font the person was shown, bound to its place and bytes', async () => {
    const [candidate] = await readFontCandidates([file(WOFF2, 'Manrope-Medium.woff2')]);
    const shown = planFontImport([candidate!], NONE);
    assert.deepEqual(shown.unconfirmed.map(({ index, sha256: hash }) => ({ index, hash })), [{ index: 0, hash: sha256(WOFF2) }]);
    const otherBytes = planFontImport([{ ...candidate!, sha256: 'f'.repeat(64) }], NONE, approve(shown));
    assert.deepEqual(otherBytes.add, []);
    assert.equal(otherBytes.unconfirmed.length, 1);
    const otherPlace = planFontImport([candidate!, candidate!], NONE, { confirmLicense: [{ index: 1, sha256: sha256(WOFF2) }] });
    assert.deepEqual(otherPlace.add.map(({ index, sha256: hash }) => ({ index, hash })), [{ index: 1, hash: sha256(WOFF2) }]);
  });
});

describe('asking about the licences of an upload (issue #34, QA of PR #386)', () => {
  /** Two WOFF2 files with different bytes: A is already in the system, B is new. */
  async function setup() {
    const [a, b] = await readFontCandidates([file(WOFF2, 'A-Regular.woff2'), file(WOFF2, 'B-Regular.woff2')]);
    const bHash = 'b'.repeat(64);
    const candidates = [a!, { ...b!, sha256: bHash }];
    const listing: Record<string, { hash: string }> = { 'tokens.json': { hash: 't0' }, 'fonts/A-Regular.woff2': { hash: sha256(WOFF2) } };
    return { candidates, listing, bHash };
  }

  it('keeps A a duplicate and asks only about B when nothing changes while the question is open', async () => {
    const { candidates, listing, bHash } = await setup();
    const questions: string[][] = [];
    const plan = await confirmFontImport(candidates, () => listing, async (names) => (questions.push([...names]), true));
    assert.deepEqual(questions, [['B-Regular.woff2']]);
    assert.deepEqual(plan.add.map(({ name, sha256: hash, licenseConfirmed }) => ({ name, sha256: hash, licenseConfirmed })), [{ name: 'B-Regular.woff2', sha256: bHash, licenseConfirmed: true }]);
    assert.deepEqual(plan.duplicates, [{ name: 'A-Regular.woff2', path: 'fonts/A-Regular.woff2' }]);
    assert.deepEqual(plan.unconfirmed, []);
  });

  it('asks again about A when its copy leaves the system while the question is open, and adds it only on that yes', async () => {
    for (const second of [false, true]) {
      const { candidates, listing } = await setup();
      const questions: string[][] = [];
      const plan = await confirmFontImport(
        candidates,
        () => listing,
        async (names) => {
          questions.push([...names]);
          if (questions.length === 1) delete listing['fonts/A-Regular.woff2'];
          return questions.length === 1 ? true : second;
        },
      );
      assert.deepEqual(questions, [['B-Regular.woff2'], ['A-Regular.woff2']]);
      assert.deepEqual(
        plan.add.map(({ name }) => name),
        second ? ['A-Regular.woff2', 'B-Regular.woff2'] : ['B-Regular.woff2'],
      );
      assert.deepEqual(plan.unconfirmed.map(({ name }) => name), second ? [] : ['A-Regular.woff2']);
      assert.ok(plan.add.every((entry) => entry.licenseConfirmed === true));
    }
  });

  it('adds nothing whose licence cannot be read on a no', async () => {
    const { candidates, listing } = await setup();
    const plan = await confirmFontImport(candidates, () => listing, async () => false);
    assert.deepEqual(plan.add, []);
    assert.deepEqual(plan.unconfirmed.map(({ name }) => name), ['B-Regular.woff2']);
  });

  it('re-plans against the latest listing even when the dialog is refused', async () => {
    const ttf = truetype(0x0008);
    const candidates = await readFontCandidates([file(ttf, 'Editable-Regular.ttf'), file(WOFF2, 'Brand.woff2')]);
    const listing: Record<string, { hash: string }> = { 'tokens.json': { hash: 't0' } };
    const plan = await confirmFontImport(candidates, () => listing, async () => {
      listing['fonts/Editable-Regular.ttf'] = { hash: sha256(ttf) };
      return false;
    });
    assert.deepEqual(plan.add, []);
    assert.deepEqual(plan.duplicates, [{ name: 'Editable-Regular.ttf', path: 'fonts/Editable-Regular.ttf' }]);
    assert.deepEqual(plan.unconfirmed.map(({ name }) => name), ['Brand.woff2']);
  });

  it('adds nothing if stop() becomes true while the dialog is open, even on a no', async () => {
    const ttf = truetype(0x0008);
    const candidates = await readFontCandidates([file(ttf, 'Editable-Regular.ttf'), file(WOFF2, 'Brand.woff2')]);
    let stopped = false;
    const plan = await confirmFontImport(
      candidates,
      () => ({ 'tokens.json': { hash: 't0' } }),
      async () => {
        stopped = true;
        return false;
      },
      () => stopped,
    );
    assert.deepEqual(plan.add, []);
    assert.deepEqual(plan.unconfirmed.map(({ name }) => name), ['Brand.woff2']);
  });
});
