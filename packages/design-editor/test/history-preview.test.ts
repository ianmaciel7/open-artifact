import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import type { FileListing, HistoryCapability } from '@openartifactsai/runtime';

// The history's toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let designHistory: typeof import('../src/services/history.ts').designHistory;

before(async () => {
  (globalThis as { location?: unknown }).location = { pathname: '/project' };
  ({ designHistory } = await import('../src/services/history.ts'));
});

const CANVAS = 'project/canvas.json';
const BOARD = 'project/a.dc.html';
const canvas = JSON.stringify({ boards: { 'a.dc.html': { x: 0, y: 0, w: 100, h: 100 } } });

/** A version whose listing is at `revision(call)` on the nth listing, and whose artboard read fails while `fails(call)`. */
function version({ revision = (_call: number): number => 1, fails = (_call: number): boolean => false, listed = true } = {}) {
  const calls = { files: 0, board: 0 };
  designHistory.start({
    list: async () => ({ canRestore: false }),
    onChange: () => () => undefined,
    files: async () => {
      const v = revision(++calls.files);
      return { [CANVAS]: { size: v }, ...(listed ? { [BOARD]: { size: v } } : {}) } as unknown as FileListing;
    },
    read: async (_n: number, path: string) => {
      if (path === CANVAS) return canvas;
      if (fails(++calls.board)) throw new Error('the file could not be fetched');
      return 'board source';
    },
  } as unknown as HistoryCapability);
  return calls;
}

async function preview() {
  await designHistory.preview(null);
  await designHistory.preview(7);
  return designHistory.store.getState();
}

describe('a preview of a design version', () => {
  it('fails, rather than show files of different moments, when the version still changes on the third try', async () => {
    const calls = version({ revision: (call) => call });
    const state = await preview();
    assert.equal(state.preview, null);
    assert.equal(state.error, 'it kept changing while it was read');
    assert.equal(state.loading, false);
    assert.equal(calls.files, 6);
  });

  it('shows the version once it holds still on the third try', async () => {
    // Listed twice a try: the first two tries see it grow, the third does not.
    const calls = version({ revision: (call) => Math.min(call, 5) });
    const state = await preview();
    assert.equal(state.error, null);
    assert.equal(state.preview?.boards['a.dc.html'], 'board source');
    assert.equal(calls.files, 6);
  });

  it('fails when a listed artboard cannot be read in three tries, instead of showing it as absent', async () => {
    const calls = version({ fails: () => true });
    const state = await preview();
    assert.equal(state.preview, null);
    assert.equal(state.error, 'the file could not be fetched');
    assert.equal(calls.board, 3);
  });

  it('reads a listed artboard again when it failed once', async () => {
    const calls = version({ fails: (call) => call === 1 });
    const state = await preview();
    assert.equal(state.error, null);
    assert.equal(state.preview?.boards['a.dc.html'], 'board source');
    assert.equal(calls.board, 2);
  });

  it('still shows a version that never had the file of an artboard on its canvas', async () => {
    const calls = version({ listed: false });
    const state = await preview();
    assert.equal(state.error, null);
    assert.ok(state.preview?.canvas.boards['a.dc.html']);
    assert.deepEqual(state.preview.boards, {});
    assert.equal(calls.board, 0);
  });
});
