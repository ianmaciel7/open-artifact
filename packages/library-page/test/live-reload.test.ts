/**
 * The list read again for library events that keep coming: it still shows, is read a limited number of times, and
 * always ends on what the last event told of.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { FOLDER_LIMITS } from '@openartifactsai/protocol';
import type { PageApi } from '../src/api.ts';
import { en, fill, type Translate } from '../src/i18n.ts';
import type { PageArtifact } from '../src/library/routes.ts';
import { createPageStore, type PageHost } from '../src/store.ts';

const t: Translate = (key, params) => fill(en[key], params);

const art = (id: string, title: string): PageArtifact => ({
  id,
  root: `/work/${id}`,
  type: 'docs',
  typeTitle: 'Docs',
  sessionId: '',
  ownerStatus: null,
  title,
  openedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  pinned: false,
  shared: false,
  thumbnail: null,
  openable: true,
  viewUrl: `http://127.0.0.1:1/a/${id}`,
  folderId: null,
});

const host: PageHost = {
  canCreate: () => true,
  create: () => {},
  away: () => false,
  pendingWindow: () => null,
  show: async () => ({ sessionGone: false }),
  copy: async () => {},
  visible: () => true,
};

/** Where a busy library stops sending events: a page that reads without end fails the test instead of hanging it. */
const RUNAWAY = 50;

/** A page over a library of one artifact, whose events the test sends. */
function makePage() {
  let title = 'First';
  let reads = 0;
  let failing = false;
  let duringRead: (() => void) | null = null;
  let onEvent: (() => void) | undefined;
  const api = {
    list: async () => {
      reads++;
      const answer = { artifacts: [art('a1', title)], types: [] };
      if (reads < RUNAWAY) duringRead?.();
      if (failing) throw new Error('The site is away.');
      return answer;
    },
    update: async (id: string, patch: { title?: string }) => {
      title = patch.title ?? title;
      return art(id, title);
    },
    events: (listener: () => void) => {
      onEvent = listener;
      return () => { onEvent = undefined; };
    },
    folders: { list: async () => ({ folders: [], limits: FOLDER_LIMITS }) },
  } as unknown as PageApi;
  const store = createPageStore({ api, host, t });
  return {
    store,
    reads: () => reads,
    title: () => store.getState().artifacts[0]?.title,
    emit: () => onEvent?.(),
    set: (next: string) => { title = next; },
    fail: (now: boolean) => { failing = now; },
    during: (run: (() => void) | null) => { duringRead = run; },
  };
}

describe('library events that keep coming', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  /** Lets `ms` pass in small steps, what is under way answering between them; `each` runs at every step. */
  const pass = async (ms: number, each?: () => void) => {
    for (let at = 0; at < ms; at += 50) {
      each?.();
      mock.timers.tick(50);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };

  it('shows the list when an event arrives during every read', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(page.emit);
    await page.store.getState().reload();
    assert.equal(page.store.getState().status, 'ready');
    assert.equal(page.title(), 'First');
    assert.ok(page.reads() <= 2, `${page.reads()} reads`);
    stop();
  });

  it('reads at a limited rate while events keep coming, and once more after the last one', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(page.emit);
    await page.store.getState().reload();
    await pass(30_000);
    assert.ok(page.reads() > 4, `${page.reads()} reads: the list is not read again`);
    assert.ok(page.reads() <= 26, `${page.reads()} reads in 30 s`);
    page.during(null);
    page.set('Last');
    await pass(4_000);
    assert.equal(page.title(), 'Last');
    const settled = page.reads();
    await pass(30_000);
    assert.equal(page.reads(), settled);
    stop();
  });

  it('reads again though the events are closer together than the wait after one', async () => {
    const page = makePage();
    await page.store.getState().reload();
    const stop = page.store.getState().watchEvents();
    page.set('Second');
    await pass(1_000, page.emit);
    assert.equal(page.title(), 'Second');
    await pass(29_000, page.emit);
    assert.ok(page.reads() <= 24, `${page.reads()} reads in 30 s`);
    stop();
  });

  it('says a read failed when an event arrives during every one, and recovers', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.fail(true);
    page.during(page.emit);
    await page.store.getState().reload();
    assert.equal(page.store.getState().status, 'error');
    assert.ok(page.reads() <= 2, `${page.reads()} reads`);
    page.fail(false);
    await pass(1_000);
    assert.equal(page.store.getState().status, 'ready');
    stop();
  });

  it('never puts an old name back when a rename ends during a read, however many events arrive', async () => {
    const page = makePage();
    await page.store.getState().reload();
    const stop = page.store.getState().watchEvents();
    const first = page.store.getState().artifacts[0]!;
    // The rename ends during the second read of the reload, the one the page would show whatever the events.
    let renamed: Promise<void> | undefined;
    page.during(() => {
      page.emit();
      if (page.reads() === 3) renamed = page.store.getState().rename(first, 'Renamed');
    });
    const seen: (string | undefined)[] = [];
    const unsubscribe = page.store.subscribe(() => { if (renamed) seen.push(page.title()); });
    await page.store.getState().reload();
    await renamed;
    assert.ok(seen.length > 0);
    assert.deepEqual([...new Set(seen)], ['Renamed']);
    assert.ok(page.reads() <= 4, `${page.reads()} reads`);
    unsubscribe();
    stop();
  });

  it('reads nothing more once the page stops listening', async () => {
    const page = makePage();
    const stop = page.store.getState().watchEvents();
    page.during(() => {
      page.emit();
      if (page.reads() === 2) stop();
    });
    await page.store.getState().reload();
    await pass(10_000);
    assert.equal(page.reads(), 2);

    const again = page.store.getState().watchEvents();
    page.emit();
    again();
    await pass(10_000);
    assert.equal(page.reads(), 2);
  });
});
