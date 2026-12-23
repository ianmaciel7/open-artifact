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
/** One artifact as the daemon lists it, with what the menu reads. */
const item = { id: 'art_2', title: 'Deck', typeTitle: 'Slides', owner: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', openedAt: null, contentAt: null };
const listOf = (artifacts: unknown[]) => json(JSON.stringify({ artifacts }));
const list = (title: string) => listOf([{ ...item, title }]);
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

describe('an artifact list with a malformed item', () => {
  const read = (artifacts: unknown[]) => createLibraryApi({ fetch: async () => listOf(artifacts) }).artifacts();
  const owner = { harness: 'claude-code', session: 's1' };

  it('is refused whole, not filtered', async () => {
    const bad: [string, unknown][] = [
      ['null', null],
      ['a string', 'art_3'],
      ['an array', []],
      ['an empty object', {}],
      ['an empty id', { ...item, id: '' }],
      ['an id that is not a string', { ...item, id: 3 }],
      ['a repeated id', item],
      ['a title that is not a string', { ...item, id: 'art_3', title: 3 }],
      ['no typeTitle', { ...item, id: 'art_3', typeTitle: undefined }],
      ['an owner that is not an object', { ...item, id: 'art_3', owner: 'claude-code' }],
      ['an owner with no session', { ...item, id: 'art_3', owner: { harness: 'claude-code' } }],
      ['an owner with no harness', { ...item, id: 'art_3', owner: { session: 's1' } }],
      ['no updatedAt', { ...item, id: 'art_3', updatedAt: undefined }],
      ['a createdAt that is not a string', { ...item, id: 'art_3', createdAt: 1 }],
      ['an openedAt that is not a string', { ...item, id: 'art_3', openedAt: 1 }],
      ['a contentAt that is not a string', { ...item, id: 'art_3', contentAt: {} }],
    ];
    for (const [name, value] of bad) {
      await assert.rejects(read([item, value]), (error: unknown) => error instanceof ApiError, name);
    }
  });

  it('is read with an owner, with none, and with none of the optional times', async () => {
    const good = [
      { ...item, id: 'art_3', owner },
      { ...item, id: 'art_4', owner: undefined, openedAt: undefined, contentAt: undefined },
      { ...item, id: 'art_5', title: '', openedAt: '2026-01-03T00:00:00Z', contentAt: '2026-01-03T00:00:00Z' },
    ];
    assert.deepEqual((await read(good)).map((a) => a.id), ['art_3', 'art_4', 'art_5']);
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
