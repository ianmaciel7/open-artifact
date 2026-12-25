/** Tests of the key that decides when installed copies are read again. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { installedKey } from '../src/index.ts';

const base = { namespace: 'brand', title: 'Brand', artifact: 'oa://a/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };

describe('installedKey', () => {
  it('is the same for the same records', () => {
    assert.equal(installedKey([base]), installedKey([{ ...base }]));
  });

  it('changes when only the title or the source artifact of an installation changes', () => {
    assert.notEqual(installedKey([base]), installedKey([{ ...base, title: 'Brand 2' }]));
    assert.notEqual(installedKey([base]), installedKey([{ ...base, artifact: 'oa://a/2' }]));
  });

  it('changes with the folder, version, copy time and order', () => {
    const other = { ...base, namespace: 'other' };
    assert.notEqual(installedKey([base]), installedKey([{ ...base, namespace: 'brand2' }]));
    assert.notEqual(installedKey([base]), installedKey([{ ...base, version: null }]));
    assert.notEqual(installedKey([base]), installedKey([{ ...base, copiedAt: 'later' }]));
    assert.notEqual(installedKey([base, other]), installedKey([other, base]));
  });

  it('does not collide when a field holds the separator', () => {
    assert.notEqual(
      installedKey([{ namespace: 'brand', version: '1@2', copiedAt: '3' }]),
      installedKey([{ namespace: 'brand', version: '1', copiedAt: '2@3' }]),
    );
    assert.notEqual(
      installedKey([{ namespace: 'a', copiedAt: '1|b@@1' }]),
      installedKey([{ namespace: 'a', copiedAt: '1' }, { namespace: 'b', copiedAt: '1' }]),
    );
  });
});
