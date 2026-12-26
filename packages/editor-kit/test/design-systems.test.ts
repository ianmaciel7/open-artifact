/** Tests of the installed design systems loader. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ArtifactCapability } from '@openartifactsai/runtime';
import { DS_DIR, createSystemsLoader, settleStyleMatch, type SystemsRead } from '../src/design-systems.ts';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('createSystemsLoader', () => {
  it('reads each copy, reports unreadable ones, and reloads when the records or a tokens.json change', async () => {
    const files: Record<string, string> = {
      [`${DS_DIR}brand/tokens.json`]: JSON.stringify({ name: 'Brand', color: { tokens: [{ name: 'ink', value: '#111111' }] } }),
      [`${DS_DIR}broken/tokens.json`]: 'not json',
    };
    const changes = new Set<(event: { changes: Record<string, unknown> }) => void>();
    const artifact = {
      readText: async (path: string) => {
        if (!(path in files)) throw new Error('missing');
        return files[path]!;
      },
      onChange: (listener: (event: { changes: Record<string, unknown> }) => void) => {
        changes.add(listener);
        return () => changes.delete(listener);
      },
    } as unknown as ArtifactCapability;
    let records = [
      { namespace: 'brand', copiedAt: '1' },
      { namespace: 'broken', copiedAt: '1' },
      { namespace: 'gone', copiedAt: '1' },
    ];
    const listeners = new Set<() => void>();
    const reads: SystemsRead<string>[] = [];
    const loader = createSystemsLoader<{ namespace: string; copiedAt: string }, string>({
      artifact: () => artifact,
      records: () => records,
      subscribe: (listener) => listeners.add(listener),
      read: (record, tokens) => `${record.namespace}:${tokens.name}`,
      loaded: (result) => void reads.push(result),
    });
    loader.start();
    loader.start();
    await settle();
    assert.deepEqual(reads, [{ systems: ['brand:Brand'], missing: ['broken', 'gone'] }]);
    // The same records: nothing to do.
    for (const listener of listeners) listener();
    await settle();
    assert.equal(reads.length, 1);
    records = [{ namespace: 'brand', copiedAt: '2' }];
    for (const listener of listeners) listener();
    await settle();
    assert.deepEqual(reads.at(-1), { systems: ['brand:Brand'], missing: [] });
    for (const listener of changes) listener({ changes: { 'project/other.json': {} } });
    await settle();
    assert.equal(reads.length, 2);
    for (const listener of changes) listener({ changes: { [`${DS_DIR}brand/tokens.json`]: {} } });
    await settle();
    assert.equal(reads.length, 3);
  });

  it('reads each folder once and skips a namespace that is not a folder name', async () => {
    const files: Record<string, string> = {
      [`${DS_DIR}brand/tokens.json`]: JSON.stringify({ name: 'Brand' }),
      [`${DS_DIR}other/tokens.json`]: JSON.stringify({ name: 'Other' }),
    };
    const asked: string[] = [];
    const artifact = {
      readText: async (path: string) => {
        asked.push(path);
        if (!(path in files)) throw new Error('missing');
        return files[path]!;
      },
      onChange: () => () => undefined,
    } as unknown as ArtifactCapability;
    const records = [
      { namespace: 'brand', copiedAt: '1', title: 'Brand' },
      { namespace: 'brand', copiedAt: '2', title: 'Brand (again)' },
      { namespace: '', copiedAt: '1', title: 'Nameless' },
      { namespace: '../other', copiedAt: '1', title: 'Outside' },
      { namespace: 'Other', copiedAt: '1', title: 'Capitals' },
      { namespace: 'other', copiedAt: '1', title: 'Other' },
    ];
    const reads: SystemsRead<string>[] = [];
    const loader = createSystemsLoader<{ namespace: string; copiedAt: string; title: string }, string>({
      artifact: () => artifact,
      records: () => records,
      subscribe: () => undefined,
      read: (record) => record.title,
      loaded: (result) => void reads.push(result),
    });
    loader.start();
    await settle();
    // The first record of a folder is the one offered; the second names the same copy.
    assert.deepEqual(reads, [{ systems: ['Brand', 'Other'], missing: [] }]);
    assert.deepEqual(asked.sort(), [`${DS_DIR}brand/tokens.json`, `${DS_DIR}other/tokens.json`]);
  });
});

describe('settleStyleMatch', () => {
  const style = (family: string, italic = false) => ({ declarations: { 'font-size': '40px', 'font-family': family, ...(italic ? { 'font-style': 'italic' } : {}) } });
  const inter = style('"Inter", sans-serif');
  const lora = style('Lora, serif');

  it('names the only match, whatever its typeface', () => {
    assert.equal(settleStyleMatch([inter], { 'font-family': 'Georgia' }), inter);
    assert.equal(settleStyleMatch([], { 'font-family': 'Georgia' }), undefined);
  });

  it('settles a tie by typeface and slant, quotes and case aside', () => {
    assert.equal(settleStyleMatch([lora, inter], { 'font-family': 'inter, Sans-Serif' }), inter);
    const interItalic = style('Inter, sans-serif', true);
    assert.equal(settleStyleMatch([inter, interItalic], { 'font-family': 'Inter, sans-serif', 'font-style': 'italic' }), interItalic);
  });

  it('names none when a tie is left, in either order', () => {
    const twin = style('Inter, sans-serif');
    assert.equal(settleStyleMatch([inter, twin], { 'font-family': 'Inter, sans-serif' }), undefined);
    assert.equal(settleStyleMatch([twin, inter], { 'font-family': 'Inter, sans-serif' }), undefined);
    assert.equal(settleStyleMatch([inter, lora], { 'font-family': 'Georgia' }), undefined);
  });
});
