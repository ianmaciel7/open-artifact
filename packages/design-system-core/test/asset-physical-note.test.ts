import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildManifest, emptySystemIndex, indexedUploads, listAssets, normalizeSystemIndex } from '../src/index.ts';

const BLOB = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const upload = (name: string, blob = BLOB) => ({ name, blob, size: 10, type: 'image/png' });

function indexWith(noteName = 'README.md') {
  return normalizeSystemIndex({
    ...emptySystemIndex('Acme'),
    groups: ['Images'],
    assetGroups: {
      Images: {
        name: 'Images', order: [noteName, 'logo.png'],
        files: { note: upload(noteName), logo: upload('logo.png', OTHER) },
      },
    },
  });
}

describe('physical asset group notes take precedence over old uploads', () => {
  it('keeps the note as a note and leaves only the logo in the catalogue and manifest', () => {
    const index = indexWith();
    const files = new Map([['assets/Images/README.md', '# Usage']]);
    assert.deepEqual(listAssets(index, files.keys())[0]?.items.map(item => item.name), ['logo.png']);
    assert.deepEqual(buildManifest(index, files).assetGroups[0]?.files, [{ path: 'assets/Images/logo.png', id: OTHER }]);
    assert.equal(files.get('assets/Images/README.md'), '# Usage');
    assert.equal(index.assetGroups.Images?.files.note?.blob, BLOB);
    // The record still exists for restoration if the physical file is absent later.
    assert.equal(indexedUploads(index).get('assets/Images/README.md')?.blob, BLOB);
  });

  it('keeps a group with only a physical note and no upload tiles', () => {
    const index = indexWith();
    delete index.assetGroups.Images!.files.logo;
    const files = new Map([['assets/Images/README.md', '# Usage']]);
    assert.deepEqual(listAssets(index, files.keys()), [{ name: 'Images', tile: 'm', items: [] }]);
    const manifest = buildManifest(index, files);
    assert.equal(manifest.assetGroups[0]?.name, 'Images');
    assert.equal(manifest.assetGroups[0]?.files, undefined);
    assert.ok(manifest.files.includes('assets/Images/README.md'));
  });

  it('does not hide the old upload when there is no physical note or the path is different', () => {
    const index = indexWith();
    assert.equal(listAssets(index, [])[0]?.items[0]?.blob, BLOB);
    assert.equal(listAssets(index, ['assets/Other/README.md'])[0]?.items[0]?.blob, BLOB);
    assert.equal(listAssets(index, ['assets/Images/readme.md'])[0]?.items[0]?.blob, BLOB);
  });

  it('keeps ordinary nested assets and physical-file precedence unchanged', () => {
    const index = indexWith('folder/README.md');
    const paths = ['assets/Images/folder/README.md', 'assets/Images/logo.png'];
    assert.deepEqual(listAssets(index, paths)[0]?.items.map(item => ({ name: item.name, path: item.path, blob: item.blob })), [
      { name: 'folder/README.md', path: paths[0], blob: undefined },
      { name: 'logo.png', path: paths[1], blob: undefined },
    ]);
    assert.equal(buildManifest(index, new Map(paths.map(path => [path, '']))).assetGroups[0]?.files, undefined);
  });
});
