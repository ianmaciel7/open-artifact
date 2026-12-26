/**
 * Settings → Trash → Empty trash on a site's home page: when the button can be pressed, what the confirmation and the
 * result say (all of it, part of it with what was kept by name, nothing), and the store's flow through the host: a
 * preview first (nothing deleted), the confirmation with its count, then exactly the preview's plan; a host that
 * cannot delete for good stops offering it.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { TrashEmptyPreview, TrashEmptyResult } from '@openartifactsai/protocol';
import { ApiError, createLibraryApi } from '../src/lib/api.ts';
import { translate } from '../src/lib/i18n.ts';
import { emptyTrashNote, emptyTrashTitle, offersEmptyTrash } from '../src/home/trash.ts';

describe('Empty trash: what the Trash section offers and says', () => {
  it('offers it only with something of one’s own in the trash, on a host that deletes for good, while nothing runs', () => {
    assert.equal(offersEmptyTrash(null, false), false, 'not loaded yet');
    assert.equal(offersEmptyTrash([], false), false, 'empty: disabled');
    assert.equal(offersEmptyTrash([{ mine: false }], false), false, 'nothing of one’s own');
    assert.equal(offersEmptyTrash([{ mine: true }], false), true);
    assert.equal(offersEmptyTrash([{ mine: true }], true), false, 'the host said it cannot (501)');
    assert.equal(offersEmptyTrash([{ mine: true }], false, true), false, 'a preview or deletion is under way');
  });

  it('titles the confirmation with the count, and says it cannot be undone, in both languages', () => {
    const many = emptyTrashTitle(3);
    assert.equal(translate('en', many.key, many.vars), 'Delete 3 artifacts forever?');
    const one = emptyTrashTitle(1);
    assert.equal(translate('en', one.key, one.vars), 'Delete 1 artifact forever?');
    assert.match(translate('en', 'emptyTrashBody'), /cannot be undone/);
    assert.equal(translate('zh-CN', many.key, many.vars), '永久删除这 3 个作品？');
    assert.match(translate('zh-CN', 'emptyTrashBody'), /无法撤销/);
  });

  it('says how it went: all of it, part of it with each one kept by name, or nothing', () => {
    const all = emptyTrashNote({ purged: 2, results: [{ id: 'a', title: 'A', status: 'purged' }, { id: 'b', title: 'B', status: 'purged' }] });
    assert.deepEqual(all, { tone: 'success', said: { key: 'trashEmptied', vars: { count: 2 } } });
    assert.deepEqual(emptyTrashNote({ purged: 1, results: [{ id: 'a', title: 'A', status: 'purged' }, { id: 'b', title: 'B', status: 'gone' }] }).said, { key: 'trashEmptiedOne' }, 'what was gone already is not counted, nor kept');
    const partly = emptyTrashNote({
      purged: 1,
      results: [
        { id: 'a', title: 'A', status: 'purged' },
        { id: 'b', title: 'Back', status: 'conflict' },
        { id: 'c', title: '', status: 'failed', message: 'disk' },
      ],
    });
    assert.equal(partly.tone, 'danger');
    assert.equal(translate('en', partly.said.key, partly.said.vars), 'Deleted 1 forever; 2 kept: "Back", c. Restored ones are back in your library; try again for the others.');
    assert.deepEqual(emptyTrashNote({ purged: 0, results: [] }).said, { key: 'trashNothingToEmpty' });
  });

  it('the API previews with an empty body and confirms with the plan and confirm: true', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const api = createLibraryApi({
      fetch: async (url, init) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return Response.json({});
      },
    });
    await api.emptyTrash();
    await api.emptyTrash('p1');
    assert.deepEqual(calls, [
      { url: '/api/open-artifacts.trash.empty', body: {} },
      { url: '/api/open-artifacts.trash.empty', body: { plan: 'p1', confirm: true } },
    ]);
  });
});

/** One artifact as a site lists it in the trash. */
const trashedItem = { id: 'art_1', title: 'Board', typeTitle: 'Whiteboard', owner: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', openedAt: null, contentAt: '2026-11-02T00:00:00Z', role: 'owner', trashedAt: '2026-11-03T00:00:00Z' };

describe('the trash’s list', () => {
  const read = (body: string) => createLibraryApi({ fetch: async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }) }).trashed();

  it('is an error, not an empty trash, when the answer is cut off, is not JSON, has no list or has a malformed item', async () => {
    const good = JSON.stringify(trashedItem);
    for (const body of ['{"artifacts":[', '<html>', '{}', '{"artifacts":null}', '{"artifacts":[null]}', '{"artifacts":[{}]}', `{"artifacts":[${good},${good}]}`]) {
      await assert.rejects(read(body), (error: unknown) => error instanceof ApiError, body);
    }
  });

  it('is what the site lists otherwise, an empty trash included', async () => {
    assert.deepEqual(await read('{"artifacts":[]}'), []);
    assert.deepEqual(await read(JSON.stringify({ artifacts: [trashedItem] })), [trashedItem]);
  });
});

describe('Empty trash: the home page store through the host', () => {
  const realFetch = globalThis.fetch;
  const g = globalThis as unknown as Record<string, unknown>;
  let answers: Array<(body: Record<string, unknown>) => Response | Promise<Response>> = [];
  let trashReads: Promise<Response>[] = [];
  let trashAnswer: unknown = { artifacts: [] };
  const sent: Array<Record<string, unknown>> = [];
  let actions: typeof import('../src/home/actions.ts');
  let store: typeof import('../src/home/store.ts');

  before(async () => {
    // The home page's modules read the page's globals as they load: a bare stand-in for each.
    if (!('window' in g)) g.window = {};
    if (!('location' in g)) g.location = new URL('https://site.example/');
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('artifacts?trashed=1')) return trashReads.shift() ?? Response.json(trashAnswer);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sent.push(body);
      const next = answers.shift();
      return next ? next(body) : Response.json({ code: 'error', message: 'unexpected' }, { status: 500 });
    }) as typeof fetch;
    store = await import('../src/home/store.ts');
    actions = await import('../src/home/actions.ts');
  });
  after(() => {
    globalThis.fetch = realFetch;
  });

  const preview = (count: number): TrashEmptyPreview => ({ dryRun: true, count, items: [], plan: count ? 'plan-1' : '', digest: 'd', expiresAt: '', more: false });

  it('a failed read keeps the list shown and says it could not load', async () => {
    trashAnswer = { artifacts: [trashedItem] };
    await actions.loadTrash();
    trashAnswer = {};
    await actions.loadTrash();
    assert.deepEqual(store.useHome.getState().trash?.map((a) => a.id), ['art_1']);
    assert.notEqual(store.useHome.getState().trashError, '');
    trashAnswer = { artifacts: [] };
    await actions.loadTrash();
    assert.deepEqual(store.useHome.getState().trash, []);
    assert.equal(store.useHome.getState().trashError, '');
  });

  it('a preview opens the confirmation with its count; Cancel deletes nothing', async () => {
    sent.length = 0;
    answers = [() => Response.json(preview(2))];
    await actions.startEmptyTrash();
    assert.deepEqual(store.useHome.getState().emptying, { count: 2, plan: 'plan-1' });
    assert.deepEqual(sent, [{}], 'only the preview: nothing deleted');
    store.useHome.getState().setEmptying(null);
    await actions.confirmEmptyTrash(() => undefined);
    assert.equal(sent.length, 1, 'nothing sent once cancelled');
  });

  it('the confirmation sends exactly the preview’s plan and says what was kept', async () => {
    sent.length = 0;
    let restored = 0;
    const result: TrashEmptyResult = { dryRun: false, digest: 'd', purged: 1, kept: 1, failed: 0, results: [{ id: 'a', title: 'A', status: 'purged' }, { id: 'b', title: 'B', status: 'conflict' }] };
    answers = [() => Response.json(preview(2)), () => Response.json(result)];
    await actions.startEmptyTrash();
    await actions.confirmEmptyTrash(() => restored++);
    assert.deepEqual(sent, [{}, { plan: 'plan-1', confirm: true }]);
    const note = store.useHome.getState().trashNote;
    assert.equal(note?.tone, 'danger');
    assert.equal(note?.said.key, 'trashEmptiedPartly');
    assert.equal(restored, 1, 'one kept because it was restored: the library is read again');
    assert.equal(store.useHome.getState().emptying, null);
    assert.equal(store.useHome.getState().emptyBusy, false);
  });

  it('an empty trash says so without a confirmation; a host that cannot delete for good (501) stops offering it', async () => {
    answers = [() => Response.json(preview(0))];
    await actions.startEmptyTrash();
    assert.equal(store.useHome.getState().emptying, null);
    assert.equal(store.useHome.getState().trashNote?.said.key, 'trashNothingToEmpty');
    answers = [() => Response.json(preview(1)), () => Response.json({ code: 'unsupported', message: 'This host cannot delete artifacts for good.' }, { status: 501 })];
    await actions.startEmptyTrash();
    await actions.confirmEmptyTrash(() => undefined);
    assert.equal(store.useHome.getState().purgeUnsupported, true);
    answers = [() => Response.json({ code: 'error', message: 'Boom' }, { status: 500 })];
    await actions.startEmptyTrash();
    assert.equal(store.useHome.getState().trashNote?.said.key, 'couldNotEmptyTrash');
  });

  const deferredRead = () => {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => { resolve = done; });
    return { promise, resolve };
  };
  const other = { ...trashedItem, id: 'art_2', title: 'Other' };
  const ids = () => store.useHome.getState().trash?.map((a) => a.id);
  const turn = () => new Promise<void>((done) => setImmediate(done));

  for (const staleError of [false, true]) {
    it(`a confirmed purge ignores an earlier ${staleError ? 'failed' : 'successful'} read`, async () => {
      store.useHome.getState().setTrash([trashedItem, other] as never);
      const old = deferredRead();
      const fresh = deferredRead();
      trashReads = [old.promise, fresh.promise];
      answers = [() => Response.json({ purged: trashedItem.id })];
      const reading = actions.loadTrash();
      await actions.purgeTrashed(trashedItem);
      old.resolve(Response.json(staleError ? {} : { artifacts: [trashedItem, other] }));
      await reading;
      const beforeFresh = { ids: ids(), error: store.useHome.getState().trashError };
      fresh.resolve(Response.json({ artifacts: [other] }));
      await turn();
      trashReads = [];
      assert.deepEqual(beforeFresh, { ids: [other.id], error: '' });
      assert.deepEqual(ids(), [other.id]);
    });
  }

  it('a confirmed restore removes the item again while refreshing after a stale read', async () => {
    store.useHome.getState().setTrash([trashedItem, other] as never);
    const old = deferredRead();
    const fresh = deferredRead();
    const restore = deferredRead();
    trashReads = [old.promise, fresh.promise];
    answers = [() => restore.promise];
    const reading = actions.loadTrash();
    const restoring = actions.restoreTrashed(trashedItem, () => undefined);
    old.resolve(Response.json({ artifacts: [trashedItem, other] }));
    await reading;
    restore.resolve(Response.json(trashedItem));
    await turn();
    const beforeFresh = ids();
    fresh.resolve(Response.json({ artifacts: [other] }));
    await restoring;
    trashReads = [];
    assert.deepEqual(beforeFresh, [other.id]);
    assert.deepEqual(ids(), [other.id]);
  });

  it('a failed restore does not undo a successful concurrent purge', async () => {
    store.useHome.getState().setTrash([trashedItem, other] as never);
    const restore = deferredRead();
    const afterPurge = deferredRead();
    const afterFailure = deferredRead();
    trashReads = [afterPurge.promise, afterFailure.promise];
    answers = [() => restore.promise, () => Response.json({ purged: other.id })];
    const restoring = actions.restoreTrashed(trashedItem, () => undefined);
    await actions.purgeTrashed(other);
    restore.resolve(Response.json({ code: 'error', message: 'restore failed' }, { status: 500 }));
    await restoring;
    const beforeFresh = ids();
    afterPurge.resolve(Response.json({ artifacts: [] }));
    afterFailure.resolve(Response.json({ artifacts: [trashedItem] }));
    await turn();
    trashReads = [];
    assert.deepEqual(beforeFresh, []);
    assert.deepEqual(ids(), [trashedItem.id]);
  });
});
