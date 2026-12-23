/** The installed design systems loader with the canvas's own reader: a changed installation reaches the catalog. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DesignSystemRecord } from '@openartifactsai/design-core';
import { createSystemsLoader, type SystemsRead } from '@openartifactsai/editor-kit';
import type { ArtifactCapability } from '@openartifactsai/runtime';
import { DS_DIR, systemFromTokens, type InstalledSystem } from '../src/lib/design-systems.ts';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('installed design systems catalog', () => {
  it('shows the new title and source when only those change, keeping the same version and copy', async () => {
    const files: Record<string, string> = {
      [`${DS_DIR}brand/tokens.json`]: JSON.stringify({ name: 'Brand', color: { tokens: [{ name: 'ink', value: '#111111' }] } }),
    };
    const artifact = {
      readText: async (path: string) => {
        if (!(path in files)) throw new Error('missing');
        return files[path]!;
      },
      onChange: () => () => undefined,
    } as unknown as ArtifactCapability;
    const record: DesignSystemRecord = { namespace: 'brand', title: 'Brand', artifact: 'oa://ds/1', version: 'v1', copiedAt: '2026-12-01T00:00:00Z' };
    let records: DesignSystemRecord[] = [record];
    const listeners = new Set<() => void>();
    const reads: SystemsRead<InstalledSystem>[] = [];
    const loader = createSystemsLoader<DesignSystemRecord, InstalledSystem>({
      artifact: () => artifact,
      records: () => records,
      subscribe: (listener) => listeners.add(listener),
      read: systemFromTokens,
      loaded: (result) => void reads.push(result),
    });
    loader.start();
    await settle();
    assert.equal(reads.at(-1)?.systems[0]?.title, 'Brand');

    records = [{ ...record, title: 'Brand (renamed)' }];
    for (const listener of listeners) listener();
    await settle();
    assert.equal(reads.length, 2);
    assert.equal(reads.at(-1)?.systems[0]?.title, 'Brand (renamed)');
    assert.equal(reads.at(-1)?.systems[0]?.namespace, 'brand');

    records = [{ ...records[0]!, artifact: 'oa://ds/2' }];
    for (const listener of listeners) listener();
    await settle();
    assert.equal(reads.length, 3);
    assert.equal(reads.at(-1)?.systems[0]?.artifact, 'oa://ds/2');

    // Nothing changed: no read.
    records = [{ ...records[0]! }];
    for (const listener of listeners) listener();
    await settle();
    assert.equal(reads.length, 3);
  });
});
