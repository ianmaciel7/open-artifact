import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AssetIndexError,
  addAssetRecord,
  assetKey,
  buildManifest,
  checkDesignSystem,
  emptySystemIndex,
  findAssetRecordKey,
  indexedUploads,
  listAssets,
  normalizeSystemIndex,
  removeAssetRecord,
  renameAssetRecord,
  type AssetGroup,
} from '../src/index.ts';

const NFC = 'Caf\u00e9.svg';
const NFD = 'Cafe\u0301.svg';
const BLOB = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const record = (name: string, blob = BLOB) => ({ name, blob, size: 812, type: 'image/svg+xml', license: 'OFL-1.1', source: 'brand kit' });

/** A valid index written by an older version: the record key is the literal (not canonical) name. */
function legacyIndex(key = NFC, name = NFC) {
  return normalizeSystemIndex({
    ...emptySystemIndex('Acme'),
    groups: ['Logos'],
    assetGroups: {
      Logos: { name: 'Logos', order: [name, 'mark.svg'], files: { [key]: record(name), 'mark.svg': record('mark.svg', OTHER) } },
    },
  });
}

const group = (index: ReturnType<typeof legacyIndex>): AssetGroup => index.assetGroups.Logos!;

describe('asset records in older indexes', () => {
  it('the legacy key is not the canonical one', () => {
    assert.notEqual(assetKey(NFC), NFC);
    assert.notEqual(assetKey(NFC), assetKey(NFD));
  });

  it('finds a record by name under a literal key and across NFC/NFD', () => {
    const files = group(legacyIndex()).files;
    assert.equal(findAssetRecordKey(files, NFC), NFC);
    assert.equal(findAssetRecordKey(files, NFD), NFC);
    assert.equal(findAssetRecordKey(files, 'missing.svg'), undefined);
  });

  it('rejects a name held by several records instead of guessing', () => {
    const files = { [NFC]: record(NFC), [assetKey(NFD)]: record(NFD, OTHER) };
    // The exact name still picks its own record...
    assert.equal(findAssetRecordKey(files, NFD), assetKey(NFD));
    // ...but a third spelling matching both is ambiguous.
    const both = { a: record(NFD), b: record(NFD, OTHER) };
    assert.throws(() => findAssetRecordKey(both, NFC), (error: unknown) => error instanceof AssetIndexError && error.code === 'AMBIGUOUS');
  });

  it('rename leaves no record behind and keeps blob, size, license and provenance', () => {
    const before = group(legacyIndex());
    const after = renameAssetRecord(before, NFC, 'Brand.svg');
    assert.deepEqual(Object.keys(after.files).sort(), [assetKey('Brand.svg'), 'mark.svg'].sort());
    assert.deepEqual(after.files[assetKey('Brand.svg')], { ...record(NFC), name: 'Brand.svg' });
    assert.deepEqual(after.order, ['Brand.svg', 'mark.svg']);
    assert.deepEqual(after.files['mark.svg'], record('mark.svg', OTHER));
    // The input is not mutated (undo keeps the old index).
    assert.ok(Object.hasOwn(before.files, NFC));
  });

  it('rename of a decomposed name stored under its canonical key', () => {
    const index = legacyIndex(assetKey(NFD), NFD);
    const after = renameAssetRecord(group(index), NFD, NFC);
    assert.deepEqual(Object.keys(after.files).sort(), [assetKey(NFC), 'mark.svg'].sort());
    assert.deepEqual(after.order, [NFC, 'mark.svg']);
  });

  it('rename never overwrites another record', () => {
    const before = group(legacyIndex());
    assert.throws(() => renameAssetRecord(before, NFC, 'mark.svg'), (error: unknown) => error instanceof AssetIndexError && error.code === 'TAKEN');
    const squatted = { ...before, files: { ...before.files, [assetKey('new.svg')]: record('other-name.svg', OTHER) } };
    assert.throws(() => renameAssetRecord(squatted, NFC, 'new.svg'), (error: unknown) => error instanceof AssetIndexError && error.code === 'TAKEN');
  });

  it('remove leaves no ghost record or order entry', () => {
    const after = removeAssetRecord(group(legacyIndex()), NFC);
    assert.deepEqual(Object.keys(after.files), ['mark.svg']);
    assert.deepEqual(after.order, ['mark.svg']);
    const decomposed = removeAssetRecord(group(legacyIndex()), NFD);
    assert.deepEqual(Object.keys(decomposed.files), ['mark.svg']);
    assert.deepEqual(decomposed.order, ['mark.svg']);
  });

  it('remove of a file-backed tile only drops it from the order', () => {
    const after = removeAssetRecord(group(legacyIndex()), 'photo.png');
    assert.deepEqual(Object.keys(after.files).sort(), [NFC, 'mark.svg'].sort());
  });

  it('add refuses a name already in the index under any key', () => {
    const before = group(legacyIndex());
    assert.throws(() => addAssetRecord(before, record(NFD, OTHER)), AssetIndexError);
    const added = addAssetRecord(before, record('new.svg', OTHER));
    assert.equal(added.files[assetKey('new.svg')]?.blob, OTHER);
  });

  it('export lists the renamed upload once, at its new path, with its original blob', () => {
    const index = legacyIndex();
    const renamed = { ...index, assetGroups: { Logos: renameAssetRecord(group(index), NFC, 'Brand.svg') } };
    const files = new Map([['design-system.json', JSON.stringify(renamed)]]);
    const manifest = buildManifest(renamed, files);
    assert.deepEqual(manifest.assetGroups[0]?.files, [
      { path: 'assets/Logos/Brand.svg', id: BLOB },
      { path: 'assets/Logos/mark.svg', id: OTHER },
    ]);
    assert.deepEqual([...indexedUploads(renamed).keys()].sort(), ['assets/Logos/Brand.svg', 'assets/Logos/mark.svg']);
    assert.deepEqual(listAssets(renamed, []).flatMap((g) => g.items.map((item) => item.name)), ['Brand.svg', 'mark.svg']);
  });

  it('export after remove has no ghost upload', () => {
    const index = legacyIndex();
    const removed = { ...index, assetGroups: { Logos: removeAssetRecord(group(index), NFD) } };
    assert.deepEqual([...indexedUploads(removed).keys()], ['assets/Logos/mark.svg']);
    assert.deepEqual(buildManifest(removed, new Map()).assetGroups[0]?.files, [{ path: 'assets/Logos/mark.svg', id: OTHER }]);
  });
});

describe('asset tile size metadata', () => {
  it('uses the default for malformed sizes and omits them from the generated manifest, without erasing the source', () => {
    for (const tile of ['large', 'constructor', '', 0, null, ['m'], { value: 'm' }]) {
      const raw = { ...emptySystemIndex('Acme'), groups: ['Logos'], assetGroups: { Logos: { name: 'Logos', order: [], files: { 'mark.svg': record('mark.svg') }, tile } } };
      const index = normalizeSystemIndex(raw);
      assert.equal(listAssets(index, [])[0]?.tile, 'm');
      assert.ok(!Object.hasOwn(buildManifest(index, new Map()).assetGroups[0]!, 'tile'));
      assert.deepEqual(index.assetGroups.Logos?.tile, tile);
      const errors = checkDesignSystem(new Map([['design-system.json', JSON.stringify(raw)], ['tokens.json', '{}']]));
      assert.ok(errors.some((error) => error.level === 'error' && /Invalid tile size in Logos/.test(error.message)));
    }
  });

  it('keeps every supported size and does not add a tile property when none was set', () => {
    for (const tile of ['xs', 's', 'm', 'l', 'xl', undefined]) {
      const raw = { ...emptySystemIndex('Acme'), groups: ['Logos'], assetGroups: { Logos: { name: 'Logos', order: [], files: { 'mark.svg': record('mark.svg') }, tile } } };
      const index = normalizeSystemIndex(raw);
      assert.equal(listAssets(index, [])[0]?.tile, tile ?? 'm');
      assert.equal(buildManifest(index, new Map()).assetGroups[0]?.tile, tile);
    }
  });
});

describe('the asset catalog of a large group', () => {
  /** An `order` that counts how many of its entries are read. */
  function countingOrder(names: string[]): { order: string[]; reads: () => number } {
    let reads = 0;
    const order = new Proxy(names, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    return { order, reads: () => reads };
  }

  it('reads the tile order a bounded number of times per item, not once per comparison', () => {
    const count = 500;
    const names = Array.from({ length: count }, (_, i) => `logo-${String(i).padStart(4, '0')}.svg`);
    // Tile order is the reverse of name order, so the sort has to use it.
    const { order, reads } = countingOrder([...names].reverse());
    const files = Object.fromEntries(names.map((name) => [assetKey(name), record(name)]));
    const index = { ...emptySystemIndex('Acme'), groups: ['Logos'], assetGroups: { Logos: { name: 'Logos', order, files } } };
    // Every upload also exists as a file: each one is listed once, from its file.
    const paths = names.map((name) => `assets/Logos/${name}`);

    const [logos] = listAssets(index, paths);
    assert.deepEqual(logos?.items.map((item) => item.name), [...names].reverse());
    assert.ok(logos?.items.every((item) => item.path && !item.blob));
    assert.ok(reads() <= 2 * count, `read the tile order ${reads()} times for ${count} items`);
  });

  it('keeps the first place of a repeated name and sorts unordered names after, by name', () => {
    const files = Object.fromEntries(['b.svg', 'a.svg', 'c.svg', 'd.svg'].map((name) => [assetKey(name), record(name)]));
    const index = {
      ...emptySystemIndex('Acme'),
      groups: ['Logos'],
      assetGroups: { Logos: { name: 'Logos', order: ['c.svg', 'a.svg', 'c.svg', 'missing.svg'], files } },
    };
    const [logos] = listAssets(index, ['assets/Logos/a.svg', 'assets/Logos/README.md']);
    assert.deepEqual(logos?.items.map((item) => item.name), ['c.svg', 'a.svg', 'b.svg', 'd.svg']);
    assert.equal(logos?.items.find((item) => item.name === 'a.svg')?.path, 'assets/Logos/a.svg');
    assert.equal(logos?.items.find((item) => item.name === 'c.svg')?.blob, BLOB);
  });
});
