/**
 * `check` on a Design System folder reads the font files `type.fonts` lists
 * (issue #34, the owner's decision of 24/12): a WOFF2 font, whose licence
 * stays unknown, is an error until its entry records both
 * `"licenseConfirmed": true` and `"licenseConfirmedSha256"` matching the
 * current bytes on disk, so replacing the file invalidates the confirmation.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { emptySystemIndex } from '@openartifactsai/design-system-core';
import { runCheck } from '../src/project-check.ts';

const WOFF2 = readFileSync(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));
const OTHER_WOFF2 = readFileSync(new URL('../../motion-core/fonts/SpaceGrotesk-400.woff2', import.meta.url));
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const roots: string[] = [];
after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

/** A design system folder whose tokens list one face. */
async function system(file: string, bytes: Uint8Array, face: Record<string, unknown> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'oa-ds-font-licence-'));
  roots.push(root);
  await mkdir(join(root, 'project', 'fonts'), { recursive: true });
  await writeFile(join(root, 'project', 'design-system.json'), JSON.stringify(emptySystemIndex('Acme UI')));
  await writeFile(join(root, 'project', 'README.md'), '# Acme UI\n');
  await writeFile(join(root, 'project', 'tokens.json'), JSON.stringify({ type: { fonts: [{ family: 'Manrope', file, weight: '500', ...face }] } }));
  await writeFile(join(root, 'project', file), bytes);
  return root;
}

const licence = async (root: string) =>
  (await runCheck(root, 'design-system')).findings.filter(
    (finding) => finding.message.includes('licenseConfirmed') || finding.message.includes('font licence cannot be verified'),
  );

describe('check: a font whose licence cannot be read (issue #34)', () => {
  it('reports a WOFF2 face listed without the confirmation as an error', async () => {
    const findings = await licence(await system('fonts/Manrope-500.woff2', WOFF2));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /WOFF2/);
    assert.ok(findings[0]!.message.includes(sha256(WOFF2)));
  });

  it('rejects a legacy "licenseConfirmed": true without licenseConfirmedSha256', async () => {
    const findings = await licence(await system('fonts/Manrope-500.woff2', WOFF2, { licenseConfirmed: true }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /without "licenseConfirmedSha256"/);
  });

  it('rejects licenseConfirmedSha256 without "licenseConfirmed": true', async () => {
    const findings = await licence(await system('fonts/Manrope-500.woff2', WOFF2, { licenseConfirmedSha256: sha256(WOFF2) }));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /without "licenseConfirmed": true/);
  });

  it('accepts it with "licenseConfirmed": true and matching licenseConfirmedSha256', async () => {
    assert.deepEqual(
      await licence(await system('fonts/Manrope-500.woff2', WOFF2, { licenseConfirmed: true, licenseConfirmedSha256: sha256(WOFF2) })),
      [],
    );
  });

  it('invalidates a stale confirmation when the WOFF2 file bytes are replaced', async () => {
    const root = await system('fonts/Manrope-500.woff2', WOFF2, { licenseConfirmed: true, licenseConfirmedSha256: sha256(WOFF2) });
    assert.deepEqual(await licence(root), []);
    await writeFile(join(root, 'project', 'fonts', 'Manrope-500.woff2'), OTHER_WOFF2);
    const findings = await licence(root);
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /bytes changed/);
    assert.ok(findings[0]!.message.includes(sha256(WOFF2)));
    assert.ok(findings[0]!.message.includes(sha256(OTHER_WOFF2)));
  });

  it('reports a truncated font file (< 4 bytes) as an error', async () => {
    const findings = await licence(await system('fonts/Short.woff2', Uint8Array.from([0x77, 0x4f])));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /could not be read/i);
  });

  it('refuses to follow a symlinked font file when checking its licence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'oa-ds-font-link-'));
    roots.push(root);
    const outside = join(root, 'outside.woff2');
    await writeFile(outside, WOFF2);
    await mkdir(join(root, 'project', 'fonts'), { recursive: true });
    await writeFile(join(root, 'project', 'design-system.json'), JSON.stringify(emptySystemIndex('Acme UI')));
    await writeFile(join(root, 'project', 'README.md'), '# Acme UI\n');
    await writeFile(
      join(root, 'project', 'tokens.json'),
      JSON.stringify({
        type: { fonts: [{ family: 'Manrope', file: 'fonts/Linked.woff2', weight: '500', licenseConfirmed: true, licenseConfirmedSha256: sha256(WOFF2) }] },
      }),
    );
    await symlink(outside, join(root, 'project', 'fonts', 'Linked.woff2'));
    const findings = (await runCheck(root, 'design-system')).findings;
    assert.ok(findings.some((f) => f.level === 'error' && f.message.includes('missing')));
  });

  it('leaves a TrueType face as it was', async () => {
    const ttf = Uint8Array.from([0, 1, 0, 0, 0, 6, 0x80, 0, 0, 3, 0, 0x20]);
    assert.deepEqual(await licence(await system('fonts/Manrope-500.ttf', ttf)), []);
  });
});
