/**
 * A font whose licence cannot be read (issue #34, the owner's decision of
 * 24/12): a WOFF2 file keeps its licence "unknown", and a system lists it in
 * `type.fonts` only with `"licenseConfirmed": true` and
 * `"licenseConfirmedSha256"` matching the file's exact bytes, written once the
 * person confirmed its licence. `check` reports one without a matching
 * hash-bound confirmation, or whose header/hash cannot be read from the folder.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkDesignSystem, emptySystemIndex, normalizeTokens } from '../src/index.ts';

const WOFF2_HEAD = Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);
const SHORT_HEAD = Uint8Array.from([0x77, 0x4f, 0x46]);
const TTF_HEAD = Uint8Array.from([0, 1, 0, 0, 0, 6, 0, 0]);
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

/** A system listing one face of `file`, with the given extra fields. */
function system(file: string, extra: Record<string, unknown> = {}): Map<string, string> {
  return new Map([
    ['design-system.json', JSON.stringify(emptySystemIndex('Acme UI'))],
    ['tokens.json', JSON.stringify({ type: { fonts: [{ family: 'Acme Sans', file, weight: '400', ...extra }] } })],
    ['README.md', '# Acme UI\n'],
    [file, ''],
  ]);
}

const heads: Record<string, Uint8Array> = {
  'fonts/Acme.woff2': WOFF2_HEAD,
  'fonts/Acme.ttf': TTF_HEAD,
  'fonts/Renamed.ttf': WOFF2_HEAD,
  'fonts/Short.woff2': SHORT_HEAD,
};
const hashes: Record<string, string> = {
  'fonts/Acme.woff2': HASH_A,
  'fonts/Renamed.ttf': HASH_A,
};
const fileHead = (path: string): Uint8Array | null => heads[path] ?? null;
const fileSha256 = (path: string): string | null => hashes[path] ?? null;
const licenceFindings = (
  files: Map<string, string>,
  head: (path: string, length: number) => Uint8Array | null = fileHead,
  sha: ((path: string) => string | null) | null = fileSha256,
) =>
  checkDesignSystem(files, undefined, head, sha ?? undefined).filter(
    (finding) => finding.message.includes('licenseConfirmed') || finding.message.includes('font licence cannot be verified'),
  );

describe('fonts whose licence cannot be read (issue #34)', () => {
  it('keeps "licenseConfirmed": true and lowercased "licenseConfirmedSha256", and drops invalid values with a note', () => {
    const kept = normalizeTokens({
      type: { fonts: [{ family: 'Acme Sans', file: 'fonts/Acme.woff2', licenseConfirmed: true, licenseConfirmedSha256: HASH_A.toUpperCase() }] },
    });
    assert.equal(kept.tokens.fonts[0]!.licenseConfirmed, true);
    assert.equal(kept.tokens.fonts[0]!.licenseConfirmedSha256, HASH_A);

    const badConfirmed = normalizeTokens({ type: { fonts: [{ family: 'Acme Sans', file: 'fonts/Acme.woff2', licenseConfirmed: 'yes' }] } });
    assert.equal(badConfirmed.tokens.fonts[0]!.licenseConfirmed, undefined);
    assert.ok(badConfirmed.notes.some((note) => note.message.includes('licenseConfirmed')));

    const badHash = normalizeTokens({ type: { fonts: [{ family: 'Acme Sans', file: 'fonts/Acme.woff2', licenseConfirmed: true, licenseConfirmedSha256: 'not-a-hash' }] } });
    assert.equal(badHash.tokens.fonts[0]!.licenseConfirmedSha256, undefined);
    assert.ok(badHash.notes.some((note) => note.message.includes('licenseConfirmedSha256')));
  });

  it('reports a WOFF2 face listed without the person\'s confirmation as an error', () => {
    const findings = licenceFindings(system('fonts/Acme.woff2'));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.equal(findings[0]!.file, 'tokens.json');
    assert.match(findings[0]!.message, /fonts\/Acme\.woff2/);
    assert.match(findings[0]!.message, /ask the person/i);
    assert.ok(findings[0]!.message.includes(HASH_A));
  });

  it('reads the file, not its name: a WOFF2 file named .ttf is reported too', () => {
    assert.equal(licenceFindings(system('fonts/Renamed.ttf')).length, 1);
  });

  it('rejects a legacy confirmation without licenseConfirmedSha256', () => {
    const findings = licenceFindings(system('fonts/Acme.woff2', { licenseConfirmed: true }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /without "licenseConfirmedSha256"/);
  });

  it('rejects licenseConfirmedSha256 without "licenseConfirmed": true', () => {
    const findings = licenceFindings(system('fonts/Acme.woff2', { licenseConfirmedSha256: HASH_A }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /without "licenseConfirmed": true/);
  });

  it('rejects a confirmation whose WOFF2 bytes changed (SHA-256 mismatch)', () => {
    const findings = licenceFindings(system('fonts/Acme.woff2', { licenseConfirmed: true, licenseConfirmedSha256: HASH_B }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /bytes changed/);
    assert.ok(findings[0]!.message.includes(HASH_B));
    assert.ok(findings[0]!.message.includes(HASH_A));
  });

  it('accepts the WOFF2 face once both licenseConfirmed and matching licenseConfirmedSha256 are present', () => {
    assert.deepEqual(licenceFindings(system('fonts/Acme.woff2', { licenseConfirmed: true, licenseConfirmedSha256: HASH_A })), []);
    assert.deepEqual(licenceFindings(system('fonts/Acme.woff2', { licenseConfirmed: true, licenseConfirmedSha256: HASH_A.toUpperCase() })), []);
  });

  it('reports an error when fileHead is provided and returns null or fewer than 4 bytes', () => {
    const nullFindings = licenceFindings(system('fonts/Acme.woff2'), () => null);
    assert.equal(nullFindings.length, 1);
    assert.equal(nullFindings[0]!.level, 'error');
    assert.match(nullFindings[0]!.message, /could not be read/i);

    const shortFindings = licenceFindings(system('fonts/Short.woff2'));
    assert.equal(shortFindings.length, 1);
    assert.equal(shortFindings[0]!.level, 'error');
    assert.match(shortFindings[0]!.message, /could not be read/i);
  });

  it('reports an error when a confirmed WOFF2 file\'s SHA-256 cannot be read', () => {
    const confirmed = system('fonts/Acme.woff2', { licenseConfirmed: true, licenseConfirmedSha256: HASH_A });
    assert.equal(licenceFindings(confirmed, fileHead, () => null).length, 1);
    assert.equal(licenceFindings(confirmed, fileHead, null).length, 1);
  });

  it('leaves a TrueType face as it was', () => {
    assert.deepEqual(licenceFindings(system('fonts/Acme.ttf')), []);
    assert.deepEqual(checkDesignSystem(system('fonts/Acme.ttf'), undefined, fileHead, fileSha256).filter((finding) => finding.level === 'error'), []);
  });

  it('says nothing when no fileHead reader is provided (the page, a hosted check)', () => {
    assert.deepEqual(
      checkDesignSystem(system('fonts/Acme.woff2')).filter((finding) => finding.message.includes('licenseConfirmed')),
      [],
    );
  });
});
