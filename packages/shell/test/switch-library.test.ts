/**
 * Switch artifact's list (`loadLibrary`): a read that failed is not an empty library, and a list read before an
 * artifact changed (a rename) is not shown after it.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { ShellBoot } from '@openartifactsai/protocol';
import { ApiError, createLibraryApi } from '../src/lib/api.ts';
import { forgetLibrary, loadLibrary } from '../src/shell/library-list.ts';
import { useShell } from '../src/shell/store.ts';

const json = (body: string | ReadableStream) => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
/** An answer cut off after its headers, as when the read's time runs out inside the body. */
const cutOff = () => json(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"artifacts":[')), c.error(new DOMException('timed out', 'TimeoutError'))) }));
const list = (title: string) => json(JSON.stringify({ artifacts: [{ id: 'art_2', title }] }));
const tick = () => new Promise((resolve) => setImmediate(resolve));

let pending: ((answer: Response) => void)[] = [];
const originalFetch = globalThis.fetch;

before(() => {
  globalThis.fetch = () => new Promise<Response>((resolve) => pending.push(resolve));
  useShell.getState().setBoot({ id: 'art_1', title: 'Deck', type: 'slides', typeTitle: 'Slides' } as ShellBoot);
});

after(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  pending = [];
  useShell.getState().setMenuOpen(true);
  useShell.getState().setLibrary(null);
});

const changed = () => forgetLibrary();
const titles = () => useShell.getState().library?.map((a) => a.title) ?? null;

describe('the artifact list’s answer', () => {
  it('is an error, not an empty list, when it is cut off, is not JSON or has no list', async () => {
    for (const answer of [cutOff(), json('<html>'), json('{}')]) {
      await assert.rejects(createLibraryApi({ fetch: async () => answer }).artifacts(), (error: unknown) => error instanceof ApiError);
    }
    assert.deepEqual(await createLibraryApi({ fetch: async () => json('{"artifacts":[]}') }).artifacts(), []);
  });
});

describe('Switch artifact’s list', () => {
  it('says the read failed and reads again the next time', async () => {
    const first = loadLibrary();
    await tick();
    pending[0]!(cutOff());
    await first;
    assert.equal(useShell.getState().library, null);
    assert.equal(useShell.getState().libraryFailed, true);
    const again = loadLibrary();
    await tick();
    pending[1]!(list('Deck'));
    await again;
    assert.equal(useShell.getState().libraryFailed, false);
    assert.deepEqual(titles(), ['Deck']);
  });

  it('drops a list read before a rename and reads once more for any number of events', async () => {
    const read = loadLibrary();
    void loadLibrary();
    await tick();
    for (let i = 0; i < 20; i++) changed();
    await tick();
    assert.equal(pending.length, 1);
    pending[0]!(list('Old name'));
    await tick();
    assert.equal(titles(), null);
    assert.equal(pending.length, 2);
    pending[1]!(list('New name'));
    await read;
    assert.deepEqual(titles(), ['New name']);
  });

  it('reads again while the menu is open when the list on screen changes, and waits for the menu otherwise', async () => {
    useShell.getState().setLibrary([]);
    changed();
    await tick();
    assert.equal(pending.length, 1);
    pending[0]!(list('New name'));
    await tick();
    assert.deepEqual(titles(), ['New name']);
    useShell.getState().setMenuOpen(false);
    changed();
    await tick();
    assert.equal(titles(), null);
    assert.equal(pending.length, 1);
  });
});
