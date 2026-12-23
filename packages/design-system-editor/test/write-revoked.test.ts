/**
 * Edit access taken away while the page is open (#73, T73-5): once a save
 * is refused as `not_writer`, nothing the page hears later gives editing
 * back, not even an index that turns editing off and on again.
 */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { PublishBatch } from '@openartifactsai/runtime';

// The toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let sync: typeof import('../src/services/sync.ts');
let useFiles: typeof import('../src/state/files.ts').useFiles;
let provideSession: typeof import('../src/services/session.ts').provideSession;

before(async () => {
  sync = await import('../src/services/sync.ts');
  ({ useFiles } = await import('../src/state/files.ts'));
  ({ provideSession } = await import('../src/services/session.ts'));
});

const artifactError = (code: string): Error => Object.assign(new Error(code), { name: 'ArtifactError', code });

const index = (extra: Record<string, unknown> = {}): string => JSON.stringify({
  v: 3, layout: 'files', createdOnFiles: { v: 1, at: '2026-12-01T00:00:00Z' }, title: 'Acme', namespace: 'Acme',
  libraries: [], sections: {}, groups: [], assetGroups: {}, blobs: {}, docs: { sections: [] }, ...extra,
});

/** What the host answers when the page reads a file, per artifact path. */
let disk: Record<string, string>;
let publish: (batch: PublishBatch) => Promise<{ hashes: Record<string, string | null> }>;

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  disk = {};
  publish = async (batch) => ({ hashes: Object.fromEntries(Object.keys(batch).map((path) => [path, `${path}-saved`])) });
  provideSession({
    artifact: {
      publish: (batch: PublishBatch) => publish(batch),
      readText: async (path: string) => {
        if (!(path in disk)) throw artifactError('not_found');
        return disk[path]!;
      },
    },
    viewer: { name: 'Ana' },
    canEdit: true,
    isOwner: true,
    assets: null, agent: null, room: null, downloads: null, comments: null, history: null, shell: null,
  } as unknown as Parameters<typeof provideSession>[0]);
  useFiles.setState({ undo: [], redo: [], conflicts: [], preview: null, readOnlyReason: null, reading: {} });
  useFiles.getState().load({
    title: 'T', readOnly: false,
    listing: { 'design-system.json': { hash: 'i0', size: 1 }, 'notes.md': { hash: 'n0', size: 4 } },
    server: { 'design-system.json': index(), 'notes.md': 'base' },
  });
});

afterEach(() => mock.timers.reset());

/** The index changes elsewhere to `text`. */
async function indexChanged(text: string, hash: string): Promise<void> {
  disk['project/design-system.json'] = text;
  await sync.applyRemote({ 'project/design-system.json': hash });
}

describe('edit access taken away while the page is open', () => {
  it('stays read-only when the index turns editing off and on again after a refused save', async () => {
    publish = async () => { throw artifactError('not_writer'); };
    useFiles.getState().edit({ 'notes.md': 'mine' });
    await sync.flush();
    assert.equal(useFiles.getState().readOnly, true, 'the refused save makes the page read-only');

    await indexChanged(index({ editing: 'off' }), 'i1');
    assert.equal(useFiles.getState().readOnly, true);
    await indexChanged(index(), 'i2');
    assert.equal(useFiles.getState().readOnly, true, 'an index that allows editing again does not give back edit access');
    assert.equal(useFiles.getState().save, 'readonly');
  });

  it('a viewer who can edit still follows the index off and on', async () => {
    await indexChanged(index({ editing: 'off' }), 'i1');
    assert.equal(useFiles.getState().readOnly, true);
    assert.equal(useFiles.getState().readOnlyReason, 'off');
    await indexChanged(index(), 'i2');
    assert.equal(useFiles.getState().readOnly, false);
    assert.equal(useFiles.getState().readOnlyReason, null);
  });
});
