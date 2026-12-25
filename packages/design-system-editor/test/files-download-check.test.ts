import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { downloadMismatch, listedExpectedBytes, snapshotFileDownloads } from '../src/lib/download-check.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

describe('listedExpectedBytes', () => {
  it('returns the listed SHA-256 for physical files including README.md', () => {
    const readmeHash = sha256('# Design System\n');
    const tokenHash = sha256('{"color":{}}');
    const listing = {
      'README.md': { hash: readmeHash },
      'tokens/color.json': { hash: tokenHash },
    };
    assert.deepEqual(listedExpectedBytes(listing, 'README.md'), { sha256: readmeHash });
    assert.deepEqual(listedExpectedBytes(listing, 'tokens/color.json'), { sha256: tokenHash });
  });

  it('returns undefined for unlisted uploads or entries without a hash', () => {
    const listing: Record<string, { hash?: string }> = {
      'assets/empty-hash.png': { hash: '' },
      'assets/no-hash.png': {},
    };
    assert.equal(listedExpectedBytes(listing, 'uploads/pending.png'), undefined);
    assert.equal(listedExpectedBytes(listing, 'assets/empty-hash.png'), undefined);
    assert.equal(listedExpectedBytes(listing, 'assets/no-hash.png'), undefined);
  });
});

describe('downloadMismatch (same-length integrity)', () => {
  it('accepts matching bytes and rejects altered bytes of the exact same length', async () => {
    const original = bytes('token=alpha');
    const altered = bytes('token=alphb');
    assert.equal(original.byteLength, altered.byteLength);
    const expected = { sha256: sha256(original) };
    assert.equal(await downloadMismatch(original, expected), null);
    assert.match((await downloadMismatch(altered, expected)) ?? '', /changed since this page listed it/);
  });
});

describe('snapshotFileDownloads', () => {
  it('freezes expected SHA-256 values before sequential awaits mutate the listing', async () => {
    const firstHash = sha256('first-v1');
    const secondHash = sha256('second-v1');
    const swappedHash = sha256('second-v2');
    const listing: Record<string, { hash?: string }> = {
      'README.md': { hash: firstHash },
      'assets/logo.svg': { hash: secondHash },
    };

    const items = snapshotFileDownloads(['README.md', 'assets/logo.svg'], listing);
    const seen: Array<{ path: string; name: string; expectedSha?: string; mismatch: string | null }> = [];
    for (const item of items) {
      const payload = item.path === 'README.md' ? bytes('first-v1') : bytes('second-v1');
      const mismatch = item.expected ? await downloadMismatch(payload, item.expected) : null;
      seen.push({ path: item.path, name: item.name, expectedSha: item.expected?.sha256, mismatch });
      // Mutate listing while awaiting between batch downloads.
      listing['assets/logo.svg'] = { hash: swappedHash };
    }

    assert.deepEqual(seen, [
      { path: 'README.md', name: 'README.md', expectedSha: firstHash, mismatch: null },
      { path: 'assets/logo.svg', name: 'logo.svg', expectedSha: secondHash, mismatch: null },
    ]);
    assert.equal(listedExpectedBytes(listing, 'assets/logo.svg')?.sha256, swappedHash);
  });

  it('keeps expected SHA-256 for listed files and omits it for unlisted uploads in a mixed batch', () => {
    const listedHash = sha256('css-body');
    const listing: Record<string, { hash?: string }> = {
      'dist/tokens.css': { hash: listedHash },
      'assets/unhashed.bin': { hash: '' },
    };

    const items = snapshotFileDownloads(['dist/tokens.css', 'uploads/photo.png', 'assets/unhashed.bin'], listing);
    assert.deepEqual(items, [
      { path: 'dist/tokens.css', name: 'tokens.css', expected: { sha256: listedHash } },
      { path: 'uploads/photo.png', name: 'photo.png' },
      { path: 'assets/unhashed.bin', name: 'unhashed.bin' },
    ]);
    assert.equal('expected' in items[1]!, false);
    assert.equal('expected' in items[2]!, false);
  });
});
