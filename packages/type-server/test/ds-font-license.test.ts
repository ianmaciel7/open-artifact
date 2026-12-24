/**
 * `check` on a Design System folder reads the font files `type.fonts` lists
 * (issue #34, the owner's decision of 24/12): a WOFF2 font, whose licence
 * stays unknown, is an error until its entry records the person's
 * confirmation, so an agent that copies one in is told to ask them.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { emptySystemIndex } from '@openartifactsai/design-system-core';
import { runCheck } from '../src/project-check.ts';

const WOFF2 = readFileSync(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));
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

const licence = async (root: string) => (await runCheck(root, 'design-system')).findings.filter((finding) => finding.message.includes('licenseConfirmed'));

describe('check: a font whose licence cannot be read (issue #34)', () => {
  it('reports a WOFF2 face listed without the confirmation as an error', async () => {
    const findings = await licence(await system('fonts/Manrope-500.woff2', WOFF2));
    assert.equal(findings.length, 1);
    assert.equal(findings[0]!.level, 'error');
    assert.match(findings[0]!.message, /WOFF2/);
  });

  it('accepts it with "licenseConfirmed": true', async () => {
    assert.deepEqual(await licence(await system('fonts/Manrope-500.woff2', WOFF2, { licenseConfirmed: true })), []);
  });

  it('leaves a TrueType face as it was', async () => {
    const ttf = Uint8Array.from([0, 1, 0, 0, 0, 6, 0x80, 0, 0, 3, 0, 0x20]);
    assert.deepEqual(await licence(await system('fonts/Manrope-500.ttf', ttf)), []);
  });
});
