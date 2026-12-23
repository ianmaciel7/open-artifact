import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { downloadMismatch } from '../src/lib/download-check.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');

describe('downloadMismatch', () => {
  it('accepts the bytes the listing describes', async () => {
    assert.equal(await downloadMismatch(bytes('<svg/>'), { sha256: sha256('<svg/>') }), null);
  });

  it('hashes binary bytes as they are (no text decoding)', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]);
    assert.equal(await downloadMismatch(png, { sha256: sha256(png) }), null);
    // The same bytes as text would not match (0xff is not UTF-8).
    assert.notEqual(sha256(new TextEncoder().encode(new TextDecoder().decode(png))), sha256(png));
  });

  it('refuses other bytes, of any size', async () => {
    assert.match((await downloadMismatch(bytes('<svg/>'), { sha256: sha256('<svG/>') })) ?? '', /changed since this page listed it/);
    assert.match((await downloadMismatch(bytes('<svg />'), { sha256: sha256('<svg/>') })) ?? '', /nothing was saved/);
  });

  it('compares the hash in any case', async () => {
    assert.equal(await downloadMismatch(bytes('a'), { sha256: sha256('a').toUpperCase() }), null);
  });

  it('checks nothing when no hash is known or Web Crypto is missing', async () => {
    assert.equal(await downloadMismatch(bytes('a'), { sha256: '' }), null);
    assert.equal(await downloadMismatch(bytes('a'), { sha256: sha256('b') }, null), null);
  });
});
