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

  it('finds an upload named by its /_blob/ address', () => {
    const blob = '0123456789abcdef0123456789abcdef';
    const upload = { group: 'Logos', name: 'mark.svg', blob };
    const uploads: Record<string, string> = {
      'README.md': `# Acme\n\n![Mark](/_blob/${blob})\n`,
      'components/Header/preview.html': `<img src="https://host.example/_blob/${blob}">`,
      'components/Card/preview.html': `<img src="/_blob/${blob}0">`,
      'guides/brand.md': 'Logo: assets/Logos/mark.svg',
    };
    assert.deepEqual(assetUses(uploads, upload), ['README.md', 'components/Header/preview.html', 'guides/brand.md']);
  });

  it('finds a path that ends a sentence', () => {
    const prose = {
      'README.md': 'The mark is at assets/Logos/mark.svg.',
      'guides/a.md': 'Use assets/Logos/mark.svg.\nNothing else.',
      'guides/b.md': 'Not assets/Logos/mark.svg.bak or assets/Logos/mark.svg.v2.',
    };
    assert.deepEqual(assetUses(prose, 'assets/Logos/mark.svg'), ['README.md', 'guides/a.md']);
  });

  it('finds a path written relative to the file that names it', () => {
    const relative = {
      'assets/Logos/README.md': 'The mark: ![](mark.svg) and ![](./mark.svg).',
      'assets/Icons/README.md': 'Borrowed: ![](../Logos/mark.svg)',
      'assets/README.md': 'Logos/mark.svg is the main one.',
      // Same name, but these resolve to other files.
      'assets/Imagery/README.md': '![](mark.svg)',
      'assets/Logos/old/README.md': '![](mark.svg)',
      'assets/Logos/notes.md': '![](old/mark.svg) ![](../mark.svg) ![](dark-mark.svg)',
    };
    assert.deepEqual(assetUses(relative, 'assets/Logos/mark.svg'), ['assets/Icons/README.md', 'assets/Logos/README.md', 'assets/README.md']);
  });

  it('gives a file its path and an upload its logical path', () => {
    assert.equal(assetPathOf({ group: 'Logos', name: 'mark.svg', path: 'assets/Logos/mark.svg' }), 'assets/Logos/mark.svg');
    assert.equal(assetPathOf({ group: 'Logos', name: 'mark.svg', blob: '0123456789abcdef0123456789abcdef' }), 'assets/Logos/mark.svg');
  });
});
