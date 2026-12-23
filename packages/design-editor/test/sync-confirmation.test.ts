/** The Theme tab's Sync asks first, naming the folder it copies from. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { syncConfirmation } from '../src/lib/design-systems.ts';

describe('Sync confirmation', () => {
  it('names the source folder, the system title and the copy it replaces', () => {
    const text = syncConfirmation('acme', { changed: 2, source: '/Users/me/Systems/Acme', sourceTitle: 'Acme Brand', sourceToken: 'abc' });
    assert.ok(text);
    assert.equal(text.title, 'Sync from source?');
    assert.equal(text.description, 'Copies 2 changed files into project/ds/acme/ from this design system:');
    assert.equal(text.system, 'Acme Brand');
    assert.equal(text.folder, '/Users/me/Systems/Acme');
  });

  it('says one file, and names an untitled system by its folder', () => {
    const text = syncConfirmation('acme', { changed: 1, source: 'C:\\Systems\\Acme', sourceToken: 'abc' });
    assert.equal(text?.description, 'Copies 1 changed file into project/ds/acme/ from this design system:');
    assert.equal(text?.system, 'Untitled design system');
  });

  it('counts the files gone from the source that the sync leaves in the copy, as the token covers them', () => {
    assert.equal(syncConfirmation('acme', { changed: 2, removed: 0, source: '/x', sourceToken: 'abc' })?.note, undefined);
    assert.equal(syncConfirmation('acme', { changed: 2, removed: 1, source: '/x', sourceToken: 'abc' })?.note, '1 file gone from the source stays in the copy.');
    assert.equal(syncConfirmation('acme', { changed: 1, removed: 3, source: '/x', sourceToken: 'abc' })?.note, '3 files gone from the source stay in the copy.');
  });

  it('offers nothing to confirm without a source folder and its token', () => {
    assert.equal(syncConfirmation('acme', { changed: 1 }), null);
    assert.equal(syncConfirmation('acme', { changed: 1, source: '/x' }), null);
  });
});
