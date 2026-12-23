/**
 * Two installed systems that declare the same token (#69). Each copy's
 * `tokens.css` declares its variables globally on `:root`, so an artboard
 * that links both resolves `var(--brand)` to whichever stylesheet loads last:
 * a swatch that writes `var(--brand, <alpha literal>)` then paints beta's
 * colour. A token two systems declare differently is therefore written as
 * the literal of the swatch picked; everything else (one system, a token
 * declared alike) stays exactly as before.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArtifactCapability } from '@openartifactsai/runtime';
import { DS_DIR, createSystemsLoader } from '@openartifactsai/editor-kit';
import { conflictingTokens, swatchValue, systemFromTokens, type InstalledSystem } from '../src/lib/design-systems.ts';
import type { DesignSystemRecord } from '@openartifactsai/design-core';

const alpha = { name: 'Alpha', color: { tokens: [{ name: 'brand', value: '#112233' }, { name: 'ink', value: '#000000' }] } };
const beta = { name: 'Beta', color: { tokens: [{ name: 'brand', value: '#445566' }, { name: 'ink', value: '#000000' }, { name: 'accent', value: '#ff0000' }] } };

/** Reads the fixtures with the real loader and `systemFromTokens`. */
async function load(copies: Record<string, unknown>): Promise<InstalledSystem[]> {
  const files = Object.fromEntries(Object.entries(copies).map(([ns, tokens]) => [`${DS_DIR}${ns}/tokens.json`, JSON.stringify(tokens)]));
  const artifact = {
    readText: async (path: string) => {
      if (!(path in files)) throw new Error('missing');
      return files[path]!;
    },
    onChange: () => () => {},
  } as unknown as ArtifactCapability;
  const records: DesignSystemRecord[] = Object.keys(copies).map((namespace) => ({ namespace, title: namespace, artifact: namespace, version: null, copiedAt: '1' }) as DesignSystemRecord);
  let systems: InstalledSystem[] = [];
  const loader = createSystemsLoader<DesignSystemRecord, InstalledSystem>({
    artifact: () => artifact,
    records: () => records,
    subscribe: () => {},
    read: systemFromTokens,
    loaded: (read) => { systems = read.systems; },
  });
  await loader.reload();
  return systems;
}

const colorOf = (systems: InstalledSystem[], ns: string, name: string) => systems.find((s) => s.namespace === ns)!.colors.find((c) => c.name === name)!;

describe('design systems that declare the same token', () => {
  it('writes the literal of the picked system where another installed system declares the token differently', async () => {
    const systems = await load({ alpha, beta });
    const shared = conflictingTokens(systems);
    assert.deepEqual([...shared], ['brand']);
    assert.equal(swatchValue(colorOf(systems, 'alpha', 'brand'), shared), '#112233');
    assert.equal(swatchValue(colorOf(systems, 'beta', 'brand'), shared), '#445566');
  });

  it('is the same whichever order the systems are installed in', async () => {
    const ab = await load({ alpha, beta });
    const ba = await load({ beta, alpha });
    assert.equal(swatchValue(colorOf(ab, 'alpha', 'brand'), conflictingTokens(ab)), swatchValue(colorOf(ba, 'alpha', 'brand'), conflictingTokens(ba)));
  });

  it('keeps the token reference where the systems agree, or the token is only in one', async () => {
    const systems = await load({ alpha, beta });
    const shared = conflictingTokens(systems);
    assert.equal(swatchValue(colorOf(systems, 'alpha', 'ink'), shared), 'var(--ink, #000000)');
    assert.equal(swatchValue(colorOf(systems, 'beta', 'accent'), shared), 'var(--accent, #ff0000)');
  });

  it('counts a token whose other themes differ as a conflict', async () => {
    const themed = (dark: string) => ({ color: { themes: [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }], tokens: [{ name: 'brand', value: { light: '#112233', dark } }] } });
    const systems = await load({ one: themed('#ffffff'), two: themed('#eeeeee') });
    assert.deepEqual([...conflictingTokens(systems)], ['brand']);
    const same = await load({ one: themed('#ffffff'), two: themed('#ffffff') });
    assert.deepEqual([...conflictingTokens(same)], []);
  });

  it('leaves a single system exactly as before (#138)', async () => {
    const systems = await load({ alpha });
    const shared = conflictingTokens(systems);
    assert.equal(shared.size, 0);
    assert.equal(swatchValue(colorOf(systems, 'alpha', 'brand'), shared), 'var(--brand, #112233)');
    assert.equal(swatchValue(colorOf(systems, 'alpha', 'brand')), 'var(--brand, #112233)');
  });
});
