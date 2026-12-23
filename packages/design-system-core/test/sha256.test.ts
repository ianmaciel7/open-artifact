// The generator's synchronous SHA-256 matches node:crypto (and so a listing's hash of the same file).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { sha256Hex } from '../src/sha256.ts';

describe('sha256Hex', () => {
  it('matches node:crypto on block boundaries and non-ASCII text', () => {
    const texts = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), 'é✓🙂\r\n'.repeat(500), '# Button\n\n| A | B |\n'];
    for (const text of texts) assert.equal(sha256Hex(text), createHash('sha256').update(text, 'utf8').digest('hex'), JSON.stringify(text.slice(0, 20)));
  });
});
