/**
 * Tests that a library loaded from the CDN is pinned (#70): the page loads
 * only an exact version of React 16–18, and the check names any other.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cdnLibraryUrl, checkDesignSystem } from '../src/index.ts';

const index = (libraries: unknown[]): string => JSON.stringify({
  v: 3, layout: 'files', createdOnFiles: { v: 1, at: '2026-12-01T00:00:00Z' }, title: 'Acme', namespace: 'Acme',
  libraries, sections: {}, groups: [], assetGroups: {}, blobs: {}, docs: { sections: [] },
});

const libraryErrors = (libraries: unknown[], extra: [string, string][] = []): string[] =>
  checkDesignSystem(new Map([['design-system.json', index(libraries)], ['tokens.json', '{}'], ...extra]))
    .filter((d) => d.level === 'error' && d.file === 'design-system.json' && /librar/.test(d.message))
    .map((d) => d.message);

describe('cdnLibraryUrl', () => {
  it('pins an exact React 16–18 version to its UMD build', () => {
    assert.equal(cdnLibraryUrl({ name: 'react', version: '18.3.1' }), 'https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.production.min.js');
    assert.equal(cdnLibraryUrl({ name: 'react-dom', version: '16.14.0' }), 'https://cdn.jsdelivr.net/npm/react-dom@16.14.0/umd/react-dom.production.min.js');
  });

  it('loads nothing for a range, a tag or a partial version', () => {
    for (const version of ['^18.3.1', '~18.3.1', '18', '18.3', '18.x', 'latest', '>=18.0.0', '18.3.1 || 17.0.2', '']) {
      assert.equal(cdnLibraryUrl({ name: 'react', version }), null, version);
    }
  });

  it('loads nothing for a version that would change the CDN path', () => {
    for (const version of ['18.3.1/../../evil@1.0.0', '18.3.1/umd', '18.3.1?x=1', '18.3.1#x', '18.3.1 ']) {
      assert.equal(cdnLibraryUrl({ name: 'react', version }), null, version);
    }
  });

  it('loads nothing outside React 16–18 or for another library', () => {
    assert.equal(cdnLibraryUrl({ name: 'react', version: '19.0.0' }), null);
    assert.equal(cdnLibraryUrl({ name: 'react', version: '15.7.0' }), null);
    assert.equal(cdnLibraryUrl({ name: 'd3', version: '7.9.0' }), null);
  });
});

describe('checkDesignSystem: pinned libraries', () => {
  it('accepts exact React versions from the CDN', () => {
    assert.deepEqual(libraryErrors([{ name: 'react', version: '18.3.1', global: 'React' }, { name: 'react-dom', version: '18.3.1', global: 'ReactDOM' }]), []);
  });

  it('leaves the version of a library the system carries as a file alone', () => {
    const lib = { name: 'react', version: '^19.0.0', global: 'React', file: 'components/lib/react.js' };
    assert.deepEqual(libraryErrors([lib], [['components/lib/react.js', 'window.React={};']]), []);
  });

  it('names a CDN library whose version is not exact', () => {
    const errors = libraryErrors([{ name: 'react', version: '^18.2.0', global: 'React' }, { name: 'react-dom', version: 'latest', global: 'ReactDOM' }]);
    assert.equal(errors.length, 2);
    assert.match(errors[0]!, /libraries\[0\].*exact version.*\^18\.2\.0/);
    assert.match(errors[1]!, /libraries\[1\].*exact version.*latest/);
  });

  it('names a CDN React with no UMD build', () => {
    const errors = libraryErrors([{ name: 'react', version: '19.0.0', global: 'React' }]);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /libraries\[0\].*16.*18.*components\/lib\//);
  });
});
