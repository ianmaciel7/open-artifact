import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import { isArtifactError, type FileListing, type HistoryCapability } from '@openartifactsai/runtime';

// The history's toasts come from the ui package, whose components the test runner can't load: a stub keeps them.
const stub = new URL('./toast-stub.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@openartifactsai/ui') return { url: stub, shortCircuit: true };
    return next(specifier, context);
  },
});

let designHistory: typeof import('../src/services/history.ts').designHistory;
let versionSource: typeof import('../src/services/history.ts').versionSource;

before(async () => {
  (globalThis as { location?: unknown }).location = { pathname: '/project' };
  ({ designHistory, versionSource } = await import('../src/services/history.ts'));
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

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function listingOf(entries: Record<string, Uint8Array>): FileListing {
  const out: FileListing = {};
  for (const [path, bytes] of Object.entries(entries)) {
    out[path] = { sha256: sha(bytes), size: bytes.byteLength };
  }
  return out;
}

/** Deterministic PRNG (mulberry32) so randomized property checks reproduce from the printed seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function startVersionStore(initial: Record<string, Uint8Array>) {
  const contents = new Map<string, Uint8Array>(Object.entries(initial).map(([p, b]) => [p, new Uint8Array(b)]));
  const calls = { files: 0, read: 0, readBytes: 0 };
  const api = {
    contents,
    calls,
    set(path: string, bytes: Uint8Array) {
      contents.set(path, new Uint8Array(bytes));
    },
    delete(path: string) {
      contents.delete(path);
    },
    /** Overrides what `readBytes` / `read` return without updating the listing (simulates stale listing / corrupt or raced object). */
    overrideBytes: null as ((path: string) => Uint8Array) | null,
    onBeforeRead: null as (() => void) | null,
  };
  designHistory.start({
    list: async () => ({ canRestore: false }),
    onChange: () => () => undefined,
    files: async () => {
      calls.files++;
      return listingOf(Object.fromEntries(contents.entries()));
    },
    read: async (_n: number, path: string) => {
      calls.read++;
      api.onBeforeRead?.();
      const raw = api.overrideBytes ? api.overrideBytes(path) : contents.get(path);
      if (!raw) throw new Error(`missing ${path}`);
      return new TextDecoder().decode(raw);
    },
    readBytes: async (_n: number, path: string) => {
      calls.readBytes++;
      api.onBeforeRead?.();
      const raw = api.overrideBytes ? api.overrideBytes(path) : contents.get(path);
      if (!raw) throw new Error(`missing ${path}`);
      return new Uint8Array(raw);
    },
  } as unknown as HistoryCapability);
  return api;
}

describe('versionSource revision binding', () => {
  const BOARD_A = 'project/a.dc.html';
  const BOARD_B = 'project/b.dc.html';
  const TOKENS = 'project/ds/tokens.css';

  it('refuses imported bytes when the browser cannot verify the digest', async () => {
    const files = { [BOARD_B]: utf8('<div>v1</div>') };
    startVersionStore(files);
    const listing = listingOf(files);
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    assert.ok(original);
    try {
      for (const crypto of [undefined, {}, { subtle: {} }]) {
        Object.defineProperty(globalThis, 'crypto', { configurable: true, value: crypto });
        await assert.rejects(
          () => versionSource(7, 'b.dc.html', listing),
          (err: unknown) => isArtifactError(err, 'unavailable'),
        );
      }
    } finally {
      Object.defineProperty(globalThis, 'crypto', original);
    }
    assert.equal(await versionSource(7, 'b.dc.html', listing), '<div>v1</div>');
  });

  it('returns exact verified bytes (including empty files) when revision and digest hold steady', async () => {
    const empty = new Uint8Array(0);
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main><dc-import name="b"></dc-import></main>'),
      [BOARD_B]: empty,
      [TOKENS]: utf8(':root{--ink:#111}'),
    });
    const state = await preview();
    assert.equal(state.error, null);
    assert.equal(await versionSource(7, 'b.dc.html'), '');
    assert.equal(store.calls.readBytes, 1);

    store.set(BOARD_B, utf8('<div>v1 — café</div>'));
    await preview();
    assert.equal(await versionSource(7, 'b.dc.html'), '<div>v1 — café</div>');
  });

  it('refuses with conflict when the imported file changed (same size or different size) after preview listing', async () => {
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>old</div>'),
    });
    await preview();

    // Same-size mutation on the imported file (e.g., concurrent append/replace/renumber at n=7).
    store.set(BOARD_B, utf8('<div>new</div>'));
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );

    // Different-size mutation on the imported file.
    store.set(BOARD_B, utf8('<div>much newer revision</div>'));
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });

  it('refuses with conflict when readBytes returns tampered or different-revision bytes even if listing appears unchanged', async () => {
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>red</div>'),
    });
    await preview();

    // Same byte length, different content (listing still reports original sha256).
    store.overrideBytes = () => utf8('<div>blu</div>');
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );

    // Different byte length.
    store.overrideBytes = () => utf8('<div>longer</div>');
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });

  it('refuses with conflict when another file in version n changed after preview listing (no mixed revisions)', async () => {
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>unchanged</div>'),
      [TOKENS]: utf8(':root{--brand:red}'),
    });
    await preview();

    // tokens.css mutates concurrently while b.dc.html stays identical.
    store.set(TOKENS, utf8(':root{--brand:blue}'));
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });

  it('refuses with not_found for a file absent from the verified listing even if added later to version n', async () => {
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
    });
    await preview();
    const beforeBytes = store.calls.readBytes;
    const beforeRead = store.calls.read;

    store.set(BOARD_B, utf8('<div>added later</div>'));
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'not_found'),
    );
    assert.equal(store.calls.readBytes, beforeBytes);
    assert.equal(store.calls.read, beforeRead);
  });

  it('refuses invalid UTF-8 bytes even when their digest matches the listing', async () => {
    const invalid = new Uint8Array([0xff, 0xfe, 0x80]);
    startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: invalid,
    });
    await preview();

    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'unavailable'),
    );
  });

  it('binds standalone reads (with no active preview for n) and rejects concurrent mutation mid-read', async () => {
    await designHistory.preview(null);
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>v1</div>'),
      [TOKENS]: utf8(':root{--a:1}'),
    });

    // Stable standalone read succeeds.
    assert.equal(await versionSource(7, 'b.dc.html'), '<div>v1</div>');

    // Mutation occurring between the initial listing and the end of readBytes is rejected.
    store.onBeforeRead = () => {
      store.onBeforeRead = null;
      store.set(TOKENS, utf8(':root{--a:2}'));
    };
    await assert.rejects(
      () => versionSource(7, 'b.dc.html'),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });

  it('holds across randomized payloads, same-size flips, and unrelated concurrent mutations', async () => {
    const seed = 0x319_2026;
    const rand = mulberry32(seed);
    const alphabet = 'abcxyz0123456789éç中😀\n ';
    const chars = Array.from(alphabet);
    const makeText = (len: number): string => {
      let s = '';
      for (let i = 0; i < len; i++) s += chars[Math.floor(rand() * chars.length)]!;
      return s;
    };

    for (let i = 0; i < 40; i++) {
      const len = i === 0 ? 0 : 1 + Math.floor(rand() * 48);
      const text = makeText(len);
      const bytes = utf8(text);
      const store = startVersionStore({
        [CANVAS]: utf8(canvas),
        [BOARD_A]: utf8('<main>a</main>'),
        [BOARD_B]: bytes,
        [TOKENS]: utf8(`:root{--i:${i}}`),
      });
      await preview();

      const mode = i % 4;
      if (mode === 0) {
        const actual = await versionSource(7, 'b.dc.html');
        assert.equal(actual, text, `seed=${seed} case=${i} expected exact match`);
      } else if (mode === 1) {
        const mutated = new Uint8Array(bytes.length ? bytes : [0x20]);
        const pos = Math.floor(rand() * mutated.length);
        mutated[pos] = mutated[pos]! ^ 0x01;
        store.overrideBytes = () => mutated;
        await assert.rejects(
          () => versionSource(7, 'b.dc.html'),
          (err: unknown) => isArtifactError(err, 'conflict'),
          `seed=${seed} case=${i} tampered bytes must conflict`,
        );
      } else if (mode === 2) {
        store.set(BOARD_B, utf8(`${text}!`));
        await assert.rejects(
          () => versionSource(7, 'b.dc.html'),
          (err: unknown) => isArtifactError(err, 'conflict'),
          `seed=${seed} case=${i} changed target file must conflict`,
        );
      } else {
        store.set(TOKENS, utf8(`:root{--i:${i + 1}}`));
        await assert.rejects(
          () => versionSource(7, 'b.dc.html'),
          (err: unknown) => isArtifactError(err, 'conflict'),
          `seed=${seed} case=${i} changed sibling asset must conflict`,
        );
      }
    }
  });

  it('keeps an explicit expected snapshot bound even if the active preview changes or caller mutates the listing', async () => {
    const store = startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>pinned</div>'),
    });
    const state = await preview();
    const pinnedFiles = state.preview!.files;
    // External mutation of the passed snapshot must not affect subsequent checks.
    const mutableCopy: FileListing = { ...pinnedFiles, [BOARD_B]: { ...pinnedFiles[BOARD_B]! } };

    // Close preview (simulates switching/clearing while an old iframe is still resolving dc-import).
    await designHistory.preview(null);
    const pending = versionSource(7, 'b.dc.html', mutableCopy);
    mutableCopy[BOARD_B]!.sha256 = sha(utf8('<div>hijacked</div>'));
    assert.equal(await pending, '<div>pinned</div>');

    // Now the underlying store mutates after preview closed; pinned snapshot must still refuse.
    store.set(BOARD_B, utf8('<div>other-rev</div>'));
    await assert.rejects(
      () => versionSource(7, 'b.dc.html', pinnedFiles),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });

  it('refuses with conflict when an expected listing entry lacks a valid SHA-256 digest', async () => {
    startVersionStore({
      [CANVAS]: utf8(canvas),
      [BOARD_A]: utf8('<main>a</main>'),
      [BOARD_B]: utf8('<div>v1</div>'),
    });
    await assert.rejects(
      () => versionSource(7, 'b.dc.html', { [BOARD_B]: { sha256: 'not-a-sha', size: 13 } }),
      (err: unknown) => isArtifactError(err, 'conflict'),
    );
  });
});
