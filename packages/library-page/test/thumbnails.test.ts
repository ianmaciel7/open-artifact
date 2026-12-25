/**
 * Which artifacts get a new picture: one whose thumbnail is older than its files, never one whose thumbnail the
 * person chose.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { pageView } from '../src/library/shape.ts';
import type { PageArtifact } from '../src/library/routes.ts';
import { createPageStore, type PageHost } from '../src/store.ts';
import type { PageApi } from '../src/api.ts';

const artifact = (id: string, change: Partial<PageArtifact> = {}): PageArtifact => ({
  ...pageView({ id, root: `/tmp/${id}`, type: 'design', createdAt: '2026-01-01T00:00:00.000Z', contentAt: '2026-01-02T00:00:00.000Z' }, 'test'),
  ...change,
});

describe('thumbnails', () => {
  it('marks a chosen thumbnail as picked', () => {
    assert.equal(pageView({ id: 'a', thumbnail: '/x?id=a&v=1', thumbnailPicked: true }, 'test').picked, true);
    assert.equal(pageView({ id: 'b', thumbnail: '/x?id=b&v=1' }, 'test').picked, undefined);
  });

  it('takes a picture of a page whose thumbnail is old, not of one whose thumbnail was chosen', async () => {
    const taken: string[] = [];
    const saved: string[] = [];
    const api: PageApi = {
      list: async () => ({ artifacts: [artifact('chosen', { thumbnail: 'older', picked: true }), artifact('stale', { thumbnail: 'older' })], types: [] }),
      open: async () => ({ viewUrl: '' }) as never,
      preview: async (id) => `http://127.0.0.1:1/${id}`,
      update: async () => artifact('x'),
      remove: async () => ({}) as never,
      restore: async () => artifact('x'),
      saveThumbnail: async (id, version) => {
        saved.push(id);
        return version;
      },
      thumbnailUrl: () => '',
      events: () => null,
    };
    const host: PageHost = {
      canCreate: () => false,
      create: () => {},
      away: () => false,
      pendingWindow: () => null,
      show: async () => ({ sessionGone: false }),
      copy: async () => {},
      capture: async (url) => {
        taken.push(url);
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
      visible: () => true,
    };
    const store = createPageStore({ api, host, t: (key) => key });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    for (let i = 0; i < 20 && saved.length === 0; i++) await new Promise((done) => setTimeout(done, 5));
    stop();
    assert.deepEqual(taken, ['http://127.0.0.1:1/stale']);
    assert.deepEqual(saved, ['stale']);
  });

  /**
   * A store whose capture waits until the test lets it finish, with the list the test changes meanwhile. With
   * `honorsAbort`, the capture fails as soon as the page stops watching; otherwise it finishes anyway. With `gateSave`,
   * the save waits too, until `finishSave`.
   */
  function gated(listed: PageArtifact[], { honorsAbort = false, gateSave = false } = {}) {
    const taken: string[] = [];
    const saved: Array<[string, string]> = [];
    let release: (() => void) | null = null;
    let releaseSave: (() => void) | null = null;
    const api: PageApi = {
      list: async () => ({ artifacts: listed.map((a) => ({ ...a })), types: [] }),
      open: async () => ({ viewUrl: '' }) as never,
      preview: async (id) => `http://127.0.0.1:1/${id}`,
      update: async () => artifact('x'),
      remove: async () => ({}) as never,
      restore: async () => artifact('x'),
      saveThumbnail: async (id, version) => {
        if (gateSave) await new Promise<void>((done) => { releaseSave = done; });
        saved.push([id, version]);
        return version;
      },
      thumbnailUrl: () => '',
      events: () => null,
    };
    const host: PageHost = {
      canCreate: () => false,
      create: () => {},
      away: () => false,
      pendingWindow: () => null,
      show: async () => ({ sessionGone: false }),
      copy: async () => {},
      // By default a capture that finishes even once the page stopped watching (an adapter that ignores the signal).
      capture: async (url, _type, signal) => {
        taken.push(url);
        await new Promise<void>((done, fail) => {
          release = done;
          if (honorsAbort) signal?.addEventListener('abort', () => fail(signal.reason), { once: true });
        });
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
      visible: () => true,
    };
    const store = createPageStore({ api, host, t: (key) => key });
    const settle = async (until: () => boolean) => {
      for (let i = 0; i < 40 && !until(); i++) await new Promise((done) => setTimeout(done, 5));
    };
    const finish = async () => {
      await settle(() => release !== null);
      assert.ok(release, 'a capture is running');
      const go = release;
      release = null;
      go();
      await settle(() => false);
    };
    const finishSave = async () => {
      await settle(() => releaseSave !== null);
      assert.ok(releaseSave, 'a save is running');
      const go = releaseSave;
      releaseSave = null;
      go();
      await settle(() => false);
    };
    return { store, taken, saved, settle, finish, finishSave };
  }

  it('does not save a picture of a revision that changed while it was taken, and takes the new one', async () => {
    const listed = [artifact('moving', { thumbnail: 'older', updatedAt: 'r1' })];
    const { store, taken, saved, finish } = gated(listed);
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    // The files change while the first picture is being taken.
    listed[0] = { ...listed[0]!, updatedAt: 'r2' };
    await store.getState().reload();
    await finish();
    assert.deepEqual(saved, [], 'the picture of r1 is not saved once r2 is the artifact');
    await finish();
    stop();
    assert.equal(taken.length, 2);
    assert.deepEqual(saved, [['moving', 'r2']]);
    assert.equal(store.getState().artifacts[0]!.thumbnail, 'r2');
  });

  it('saves nothing once the page stopped watching, and never over a thumbnail the person chose meanwhile', async () => {
    const stopped = gated([artifact('closing', { thumbnail: 'older', updatedAt: 'r1' })]);
    await stopped.store.getState().reload();
    const stop = stopped.store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    stop();
    await stopped.finish();
    assert.equal(stopped.taken.length, 1);
    assert.deepEqual(stopped.saved, []);

    const listed = [artifact('chosen-later', { thumbnail: 'older', updatedAt: 'r1' })];
    const chosen = gated(listed);
    await chosen.store.getState().reload();
    const stopChosen = chosen.store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    listed[0] = { ...listed[0]!, thumbnail: 'picked-by-person', picked: true };
    await chosen.store.getState().reload();
    await chosen.finish();
    stopChosen();
    assert.deepEqual(chosen.saved, []);
    assert.equal(chosen.store.getState().artifacts[0]!.thumbnail, 'picked-by-person');
  });

  it('takes the picture again when the page stops and watches again on the same revision, the old capture finishing after', async () => {
    const { store, taken, saved, finish } = gated([artifact('remount', { thumbnail: 'older', updatedAt: 'r1' })]);
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    stop();
    const watchAgain = store.getState().watchThumbnails();
    assert.equal(taken.length, 1, 'the new watch waits for the capture still running');
    // The old capture ends after the restart: it is dropped, and the watch that runs now takes the picture again.
    await finish();
    assert.deepEqual(saved, [], 'the cancelled capture is not saved');
    assert.equal(taken.length, 2, 'the same revision is captured again for the new watch');
    await finish();
    watchAgain();
    assert.deepEqual(saved, [['remount', 'r1']]);
    assert.equal(store.getState().artifacts[0]!.thumbnail, 'r1');
  });

  it('takes the picture again when the page stops and watches again on the same revision, the old capture finishing before', async () => {
    const { store, taken, saved, finish } = gated([artifact('remount', { thumbnail: 'older', updatedAt: 'r1' })]);
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    stop();
    await finish();
    assert.deepEqual(saved, [], 'the cancelled capture is not saved');
    const watchAgain = store.getState().watchThumbnails();
    await finish();
    watchAgain();
    assert.equal(taken.length, 2);
    assert.deepEqual(saved, [['remount', 'r1']]);
    assert.equal(store.getState().artifacts[0]!.thumbnail, 'r1');
  });

  it('takes the picture again after a restart when the capture fails on the abort', async () => {
    const { store, taken, saved, finish, settle } = gated([artifact('remount', { thumbnail: 'older', updatedAt: 'r1' })], { honorsAbort: true });
    await store.getState().reload();
    const stop = store.getState().watchThumbnails();
    await new Promise((done) => setTimeout(done, 5));
    stop();
    const watchAgain = store.getState().watchThumbnails();
    await settle(() => taken.length === 2);
    await finish();
    watchAgain();
    assert.equal(taken.length, 2);
    assert.deepEqual(saved, [['remount', 'r1']]);
    assert.equal(store.getState().artifacts[0]!.thumbnail, 'r1');
  });

  it('after the save, leaves the list alone when the picture was chosen meanwhile, and shows a save that finished after the page stopped', async () => {
    const listed = [artifact('chosen-during-save', { thumbnail: 'older', updatedAt: 'r1' })];
    const chosen = gated(listed, { gateSave: true });
    await chosen.store.getState().reload();
    const stopChosen = chosen.store.getState().watchThumbnails();
    await chosen.finish();
    // The capture is done and the save is on its way when the person chooses a picture.
    listed[0] = { ...listed[0]!, thumbnail: 'picked-by-person', picked: true };
    await chosen.store.getState().reload();
    await chosen.finishSave();
    stopChosen();
    assert.deepEqual(chosen.saved, [['chosen-during-save', 'r1']]);
    assert.equal(chosen.store.getState().artifacts[0]!.thumbnail, 'picked-by-person', 'the saved capture does not replace the chosen picture');

    // A save that finishes after the page stopped is saved all the same: the list shows it, and a new watch does not
    // take the same revision again.
    const stopped = gated([artifact('saved-after-stop', { thumbnail: 'older', updatedAt: 'r1' })], { gateSave: true });
    await stopped.store.getState().reload();
    const stop = stopped.store.getState().watchThumbnails();
    await stopped.finish();
    stop();
    await stopped.finishSave();
    assert.deepEqual(stopped.saved, [['saved-after-stop', 'r1']]);
    assert.equal(stopped.store.getState().artifacts[0]!.thumbnail, 'r1');
    const watchAgain = stopped.store.getState().watchThumbnails();
    await stopped.settle(() => false);
    watchAgain();
    assert.equal(stopped.taken.length, 1);
  });

  it('loads every library picture lazily and decodes it off the main thread', () => {
    // The hosted library has an address for every thumbnail at once; offscreen ones wait until they scroll near.
    for (const file of ['ArtifactsPage.tsx', 'Folders.tsx']) {
      const source = readFileSync(new URL(`../src/components/${file}`, import.meta.url), 'utf8');
      const images = source.match(/<img\b[^>]*>/g) ?? [];
      assert.ok(images.length > 0, file);
      for (const image of images) {
        assert.match(image, /loading="lazy"/, `${file}: ${image}`);
        assert.match(image, /decoding="async"/, `${file}: ${image}`);
      }
    }
  });
});
