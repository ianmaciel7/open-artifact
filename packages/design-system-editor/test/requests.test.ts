/**
 * The prepared requests the page sends about code (#70): a sync or re-sync from a repository names its source anew
 * and never stands in for the owner's go-ahead to run that repository's install or build.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { REQUESTS } from '../src/lib/requests.ts';

describe('code sync requests', () => {
  it('a re-sync does not reuse the repository recorded last time as its source', () => {
    const text = REQUESTS.resyncFromCode;
    assert.doesNotMatch(text, /same repository/i);
    assert.doesNotMatch(text, /as last time/i);
    // The recorded source is shown to the owner as provenance, and they confirm which source to read now.
    assert.match(text, /provenance/i);
    assert.match(text, /ask me (once )?which repository, branch and package/i);
  });

  for (const name of ['fromCode', 'resyncFromCode'] as const) {
    it(`${name} asks separately before running the repository's install or build`, () => {
      const text = REQUESTS[name];
      assert.match(text, /install or build/i);
      assert.match(text, /separate go-ahead/i);
      assert.match(text, /this request is not that go-ahead/i);
    });
  }

  it('a re-sync carries no earlier go-ahead to build over to the changed code', () => {
    assert.match(REQUESTS.resyncFromCode, /earlier go-ahead/i);
  });
});
