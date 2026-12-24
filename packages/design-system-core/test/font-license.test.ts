/**
 * A font whose licence cannot be read (issue #34, the owner's decision of
 * 24/12): a WOFF2 file keeps its licence "unknown", and a system lists it in
 * `type.fonts` only with `"licenseConfirmed": true`, written once the person
 * confirmed its licence. `check` reports one listed without it, so an agent
 * that copies a WOFF2 font in cannot skip the question without a word.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkDesignSystem, emptySystemIndex, normalizeTokens } from '../src/index.ts';

const WOFF2_HEAD = Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0]);
const TTF_HEAD = Uint8Array.from([0, 1, 0, 0, 0, 6, 0, 0]);

/** A system listing one face of `file`, with the given extra fields. */
function system(file: string, extra: Record<string, unknown> = {}): Map<string, string> {
  return new Map([
    ['design-system.json', JSON.stringify(emptySystemIndex('Acme UI'))],
    ['tokens.json', JSON.stringify({ type: { fonts: [{ family: 'Acme Sans', file, weight: '400', ...extra }] } })],
    ['README.md', '# Acme UI\n'],
    [file, ''],
  ]);
}

const heads: Record<string, Uint8Array> = { 'fonts/Acme.woff2': WOFF2_HEAD, 'fonts/Acme.ttf': TTF_HEAD, 'fonts/Renamed.ttf': WOFF2_HEAD };
const fileHead = (path: string): Uint8Array | null => heads[path] ?? null;
const licenceFindings = (files: Map<string, string>, head = fileHead) =>
  checkDesignSystem(files, undefined, head).filter((finding) => finding.message.includes('licenseConfirmed'));

describe('fonts whose licence cannot be read (issue #34)', () => {
  it('keeps "licenseConfirmed": true on a face, and drops any other value with a note', () => {
    const kept = normalizeTokens({ type: { fonts: [{ family: 'Acme Sans', file: 'fonts/Acme.woff2', licenseConfirmed: true }] } });
    assert.equal(kept.tokens.fonts[0]!.licenseConfirmed, true);
    const other = normalizeTokens({ type: { fonts: [{ family: 'Acme Sans', file: 'fonts/Acme.woff2', licenseConfirmed: 'yes' }] } });
    assert.equal(other.tokens.fonts[0]!.licenseConfirmed, undefined);
    assert.ok(other.notes.some((note) => note.message.includes('licenseConfirmed')));
  });

  it('reports a WOFF2 face listed without the person\'s confirmation as an error', () => {
    const findings = licenceFindings(system('fonts/Acme.woff2'));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.equal(findings[0]!.file, 'tokens.json');
    assert.match(findings[0]!.message, /fonts\/Acme\.woff2/);
    assert.match(findings[0]!.message, /ask the person/i);
  });

  it('reads the file, not its name: a WOFF2 file named .ttf is reported too', () => {
    assert.equal(licenceFindings(system('fonts/Renamed.ttf')).length, 1);
  });

  it('accepts the WOFF2 face once its licence is confirmed', () => {
    assert.deepEqual(licenceFindings(system('fonts/Acme.woff2', { licenseConfirmed: true })), []);
  });

  it('leaves a TrueType face as it was', () => {
    assert.deepEqual(licenceFindings(system('fonts/Acme.ttf')), []);
    assert.deepEqual(checkDesignSystem(system('fonts/Acme.ttf'), undefined, fileHead).filter((finding) => finding.level === 'error'), []);
  });

  it('says nothing when it cannot read the file (the page, a hosted check)', () => {
    assert.deepEqual(licenceFindings(system('fonts/Acme.woff2'), () => null), []);
    assert.deepEqual(checkDesignSystem(system('fonts/Acme.woff2')).filter((finding) => finding.message.includes('licenseConfirmed')), []);
  });
});
