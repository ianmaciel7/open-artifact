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

  /** A store whose capture waits until the test lets it finish, with the list the test changes meanwhile. */
  function gated(listed: PageArtifact[]) {
    const taken: string[] = [];
    const saved: Array<[string, string]> = [];
    let release: (() => void) | null = null;
    const api: PageApi = {
      list: async () => ({ artifacts: listed.map((a) => ({ ...a })), types: [] }),
      open: async () => ({ viewUrl: '' }) as never,
      preview: async (id) => `http://127.0.0.1:1/${id}`,
      update: async () => artifact('x'),
      remove: async () => ({}) as never,
      restore: async () => artifact('x'),
      saveThumbnail: async (id, version) => {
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
      // A capture that finishes even once the page stopped watching (an adapter that ignores the signal).
      capture: async (url) => {
        taken.push(url);
        await new Promise<void>((done) => { release = done; });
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
      const go = release!;
      release = null;
      go();
      await settle(() => false);
    };
    return { store, taken, saved, settle, finish };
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
