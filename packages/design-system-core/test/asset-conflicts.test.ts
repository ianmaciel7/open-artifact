import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildManifest, checkDesignSystem, emptySystemIndex, indexedUploads, listAssets, normalizeSystemIndex } from '../src/index.ts';

const FIRST = '0123456789abcdef0123456789abcdef';
const SECOND = 'fedcba9876543210fedcba9876543210';
const upload = (name: string, blob: string) => ({ name, blob, size: 10, type: 'image/png' });

/** Two index entries for the group "Images" (an older literal key and the canonical one). */
function twoImagesGroups(firstBlob = FIRST, secondBlob = SECOND) {
  return {
    ...emptySystemIndex('Acme'),
    groups: ['Images', 'Imag~65s'],
    assetGroups: {
      Images: { name: 'Images', order: ['logo.png'], files: { 'logo.png': upload('logo.png', firstBlob) } },
      'Imag~65s': { name: 'Images', order: ['logo.png'], files: { 'logo.png': upload('logo.png', secondBlob) } },
    },
  };
}

const files = (index: unknown, extra: Record<string, string> = {}) =>
  new Map<string, string>([['design-system.json', JSON.stringify(index)], ['tokens.json', '{}'], ...Object.entries(extra)]);

const conflicts = (index: unknown, extra: Record<string, string> = {}, blobExists?: (id: string) => boolean) =>
  checkDesignSystem(files(index, extra), blobExists).filter((d) => d.level === 'error' && /different upload ids/.test(d.message));

describe('one logical asset path, several upload records', () => {
  it('check reports two records with different ids at one path', () => {
    const found = conflicts(twoImagesGroups());
    assert.equal(found.length, 1);
    assert.equal(found[0]!.file, 'design-system.json');
    assert.match(found[0]!.message, /assets\/Images\/logo\.png/);
    // The ids themselves are not echoed.
    assert.doesNotMatch(found[0]!.message, new RegExp(`${FIRST}|${SECOND}`));
  });

  it('check reports a conflict within one group under two keys', () => {
    const index = {
      ...emptySystemIndex('Acme'),
      groups: ['Images'],
      assetGroups: { Images: { name: 'Images', order: [], files: { a: upload('logo.png', FIRST), b: upload('logo.png', SECOND) } } },
    };
    assert.equal(conflicts(index).length, 1);
  });

  it('check reports a top-level blobs record that differs from a group record', () => {
    const index = {
      ...emptySystemIndex('Acme'),
      groups: ['Images'],
      blobs: { x: upload('assets/Images/logo.png', SECOND) },
      assetGroups: { Images: { name: 'Images', order: [], files: { 'logo.png': upload('logo.png', FIRST) } } },
    };
    assert.equal(conflicts(index).length, 1);
  });

  it('records naming the same id are aliases, not a conflict', () => {
    assert.deepEqual(conflicts(twoImagesGroups(FIRST, FIRST)), []);
  });

  it('a physical file at the path takes precedence and leaves nothing to report', () => {
    assert.deepEqual(conflicts(twoImagesGroups(), { 'assets/Images/logo.png': '' }), []);
  });

  it('a missing upload is still reported on its own', () => {
    const all = checkDesignSystem(files(twoImagesGroups()), (id) => id === FIRST);
    assert.ok(all.some((d) => d.level === 'error' && /Missing upload for assets\/Images\/logo\.png/.test(d.message)));
  });

  it('the served upload is the one the Assets view and manifest list', () => {
    const index = normalizeSystemIndex(twoImagesGroups());
    const listed = listAssets(index, []).find((group) => group.name === 'Images')!.items.find((item) => item.name === 'logo.png')!;
    const manifest = buildManifest(index, new Map());
    const inManifest = manifest.assetGroups.find((group) => group.name === 'Images')!.files!.find((file) => file.path === 'assets/Images/logo.png')!;
    const served = indexedUploads(index).get('assets/Images/logo.png')!;
    assert.equal(listed.blob, FIRST);
    assert.equal(inManifest.id, FIRST);
    assert.equal(served.blob, FIRST);
  });

  it('a group record is served ahead of a top-level blobs record at the same path', () => {
    const index = normalizeSystemIndex({
      ...emptySystemIndex('Acme'),
      groups: ['Images'],
      blobs: { x: upload('assets/Images/logo.png', SECOND) },
      assetGroups: { Images: { name: 'Images', order: [], files: { 'logo.png': upload('logo.png', FIRST) } } },
    });
    const listed = listAssets(index, []).find((group) => group.name === 'Images')!.items[0]!;
    assert.equal(listed.blob, FIRST);
    assert.equal(indexedUploads(index).get('assets/Images/logo.png')!.blob, FIRST);
  });

  it('follows the group order the index lists, as the Assets view does', () => {
    const index = normalizeSystemIndex({ ...twoImagesGroups(), groups: ['Imag~65s', 'Images'] });
    const listed = listAssets(index, []).find((group) => group.name === 'Images')!.items[0]!;
    assert.equal(listed.blob, SECOND);
    assert.equal(indexedUploads(index).get('assets/Images/logo.png')!.blob, SECOND);
  });
});
