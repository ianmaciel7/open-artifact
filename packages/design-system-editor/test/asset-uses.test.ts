/** Which files still name an asset the viewer is about to remove (issue #63, T63-4). */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assetPathOf, assetUses } from '../src/lib/asset-uses.ts';

describe('assetUses', () => {
  const texts: Record<string, string | null> = {
    'README.md': '# Acme\n\n![Mark](assets/Logos/mark.svg)\n',
    'components/Header/preview.html': '<img src="../../assets/Logos/mark.svg" alt="">',
    'components/Card/preview.html': '<img src="../../assets/Logos/mark.svg.bak">',
    'components/Footer/preview.html': '<img src="../../assets/Logos/my%20mark.svg">',
    'guides/brand.md': 'See myassets/Logos/mark.svg (not the asset).',
    // Generated files and the index always list every asset: they are rewritten, not broken.
    'manifest.json': '{"assets":["assets/Logos/mark.svg"]}',
    'tokens.css': ':root{--logo:url(assets/Logos/mark.svg)}',
    'design-system.json': '{"assetGroups":{"Logos":{"order":["mark.svg"]}}}',
    'archived/assets/Logos/old.md': 'assets/Logos/mark.svg',
    'assets/Logos/mark.svg': '<svg>assets/Logos/mark.svg</svg>',
    'deleted.md': null,
  };

  it('lists the files that name the asset, by path, in order', () => {
    assert.deepEqual(assetUses(texts, 'assets/Logos/mark.svg'), ['README.md', 'components/Header/preview.html']);
  });

  it('matches a URL-encoded name', () => {
    assert.deepEqual(assetUses(texts, 'assets/Logos/my mark.svg'), ['components/Footer/preview.html']);
  });

  it('finds nothing for an asset no file names', () => {
    assert.deepEqual(assetUses(texts, 'assets/Icons/plus.svg'), []);
  });

  it('gives a file its path and an upload its logical path', () => {
    assert.equal(assetPathOf({ group: 'Logos', name: 'mark.svg', path: 'assets/Logos/mark.svg' }), 'assets/Logos/mark.svg');
    assert.equal(assetPathOf({ group: 'Logos', name: 'mark.svg', blob: '0123456789abcdef0123456789abcdef' }), 'assets/Logos/mark.svg');
  });
});
