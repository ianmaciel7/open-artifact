/**
 * Access refresh for many artifacts at once (`hub.ts`'s live rooms and refresh queue, `site.ts`'s `refreshAccessMany`,
 * the core's `refreshArtifacts`):
 *
 * - the access of 500 artifacts changes at once: the Worker's request makes one call (to the hub) and no room call; the
 *   events it emits go to the hub in one call;
 * - only live rooms are queued; the hub's alarm refreshes them a batch at a time, never more than `REFRESH_BATCH` calls
 *   in one alarm; a room whose refresh failed is retried later and refreshed; one that keeps failing is given up after
 *   about a minute; one that reports no connection left stops counting as live;
 * - the queue is in the hub's storage: a new hub instance (the old one died mid-way) works what is left.
 *
 * The hub's storage is `node:sqlite` with a fake alarm (the time it is set for; the test runs it).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Catalog, refreshArtifacts, type HostConfig } from '@openartifactsai/host';
import { d1Driver, ensureMigrated } from '../src/d1.ts';
import { HUB_CALL_HEADER, REFRESH_BATCH, REFRESH_QUEUE_TABLE, REFRESH_RETRY_MS, REFRESH_TIMEOUT_MS, SiteHub, type HubStorage } from '../src/hub.ts';
import { ROOM_CALL_HEADER } from '../src/room-calls.ts';
import { Site } from '../src/site.ts';
import { fakeD1 } from './d1-fake.ts';
import { testStorage } from './sqlite.ts';

const KEYS = ['q'.repeat(40)];
const config: HostConfig = {
  appOrigin: 'http://localhost:8787',
  contentOrigin: 'http://{id}.content.localhost:8787',
  signingKeys: KEYS,
  auth: [{ kind: 'owner-key' }],
  owners: [],
  signup: 'invite',
  linkMaxRole: 'editor',
  publicAccess: true,
};

/** A hub object's storage: SQLite, and an alarm the test fires. */
function hubStorage() {
  const storage = testStorage();
  let alarm: number | null = null;
  const out: HubStorage & { alarm: number | null; queued(): number } = {
    sql: storage.sql,
    async getAlarm() {
      return alarm;
    },
    async setAlarm(at: number) {
      alarm = at;
    },
    get alarm() {
      return alarm;
    },
    set alarm(value) {
      alarm = value;
    },
    queued: () => Number(storage.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${REFRESH_QUEUE_TABLE}`).toArray()[0]?.n ?? 0),
  };
  return out;
}

/** Fires the alarm as the platform does (it is cleared, then the handler runs) while one is due at `now`. */
async function fireAlarms(hub: SiteHub, storage: ReturnType<typeof hubStorage>, now: () => number): Promise<number> {
  let fired = 0;
  while (storage.alarm !== null && storage.alarm <= now()) {
    storage.alarm = null;
    await hub.alarm();
    fired++;
    if (fired > 1000) throw new Error('the alarm never settles');
  }
  return fired;
}

describe('the hub refreshes live rooms from a queue', () => {
  const catalog = async () => {
    const driver = d1Driver(fakeD1());
    await ensureMigrated(driver, {});
    return new Catalog(driver, { signingKeys: KEYS });
  };

  it('queues only live rooms; makes no call before its alarm; retries a failure; forgets a room left empty', async () => {
    let clock = 1_000_000;
    const storage = hubStorage();
    const called: string[] = [];
    let failB = 1;
    const hub = new SiteHub({
      config,
      catalog,
      linkFeed: false,
      log: () => undefined,
      storage,
      clock: () => clock,
      refreshRoom: async (id) => {
        called.push(id);
        if (id === 'b' && failB-- > 0) throw new Error('the room did not answer');
        return { dropped: 0, connections: id === 'c' ? 0 : 1 };
      },
    });
    for (const room of ['a', 'b', 'c']) hub.live(room, clock);
    const ids = ['a', 'b', 'c', ...Array.from({ length: 497 }, (_, i) => `idle${i}`)];
    assert.equal(await hub.refreshMany(ids), 3);
    assert.deepEqual(called, [], 'nothing is called while the change is answered');
    assert.equal(storage.alarm, clock);
    assert.equal(await fireAlarms(hub, storage, () => clock), 1);
    assert.deepEqual(called.sort(), ['a', 'b', 'c']);
    assert.equal(storage.queued(), 1, 'b waits for its retry');
    assert.equal(storage.alarm, clock + REFRESH_RETRY_MS[0]!);
    assert.equal(hub.stats().liveRooms, 2, 'c had no connection left');
    clock += REFRESH_RETRY_MS[0]!;
    await fireAlarms(hub, storage, () => clock);
    assert.deepEqual(called.filter((id) => id === 'b').length, 2);
    assert.equal(storage.queued(), 0);
    assert.equal(storage.alarm, null);
  });

  it('works a large queue a batch per alarm, and goes on in a new instance after the old one died', async () => {
    const clock = 5_000_000;
    const storage = hubStorage();
    const perAlarm: number[] = [];
    let current = 0;
    const make = () =>
      new SiteHub({ config, catalog, linkFeed: false, log: () => undefined, storage, clock: () => clock, refreshRoom: async () => {
        current++;
        return { dropped: 0, connections: 1 };
      } });
    const first = make();
    const ids = Array.from({ length: 500 }, (_, i) => `room${i}`);
    for (const id of ids) first.live(id, clock);
    assert.equal(await first.refreshMany(ids), 500);
    // One alarm of the first instance, then it is gone.
    storage.alarm = null;
    await first.alarm();
    perAlarm.push(current);
    assert.equal(current, REFRESH_BATCH);
    assert.equal(storage.queued(), 500 - REFRESH_BATCH);
    const second = make();
    while (storage.alarm !== null) {
      current = 0;
      storage.alarm = null;
      await second.alarm();
      perAlarm.push(current);
    }
    assert.ok(perAlarm.every((n) => n <= REFRESH_BATCH), String(perAlarm));
    assert.equal(perAlarm.reduce((a, b) => a + b, 0), 500);
    assert.equal(storage.queued(), 0);
  });

  it('gives a room that keeps failing up after about a minute, and logs it', async () => {
    let clock = 9_000_000;
    const storage = hubStorage();
    const logs: string[] = [];
    let calls = 0;
    const hub = new SiteHub({ config, catalog, linkFeed: false, log: (line) => logs.push(line), storage, clock: () => clock, refreshRoom: async () => {
      calls++;
      throw new Error('down');
    } });
    hub.live('x', clock);
    await hub.refreshMany(['x']);
    const start = clock;
    while (storage.alarm !== null) {
      clock = Math.max(clock, storage.alarm);
      await fireAlarms(hub, storage, () => clock);
    }
    assert.equal(calls, REFRESH_RETRY_MS.length + 1);
    assert.ok(clock - start <= 75_000, `${clock - start} ms`);
    assert.ok(logs.some((line) => /refreshing x failed .* times/.test(line)), logs.join('\n'));
  });

  it('a room call that never answers counts as a failed attempt after its timeout; the others in the batch are made', async () => {
    assert.equal(REFRESH_TIMEOUT_MS, 10_000);
    const clock = 3_000_000;
    const storage = hubStorage();
    const refreshed: string[] = [];
    const hub = new SiteHub({ config, catalog, linkFeed: false, log: () => undefined, storage, clock: () => clock, refreshTimeoutMs: 50, refreshRoom: async (id) => {
      if (id.startsWith('hang')) return new Promise(() => {});
      refreshed.push(id);
      return { dropped: 1, connections: 1 };
    } });
    const ids = [...Array.from({ length: 8 }, (_, i) => `hang${i}`), 'victim'];
    for (const id of ids) hub.live(id, clock);
    await hub.refreshMany(ids);
    storage.alarm = null;
    // (Without a timeout the alarm never ends: it is given 2 s here.)
    const ended = await Promise.race([hub.alarm().then(() => true), new Promise<false>((done) => setTimeout(() => done(false), 2000))]);
    assert.ok(ended, 'the alarm waited on the stuck rooms');
    assert.deepEqual(refreshed, ['victim']);
    // The stuck ones wait for their retry, as a failure does.
    assert.equal(storage.queued(), 8);
    assert.equal(storage.alarm, clock + REFRESH_RETRY_MS[0]!);
  });

  it('a refresh queued again while one is being made is kept', async () => {
    const clock = 1;
    const storage = hubStorage();
    let hub: SiteHub | null = null;
    let again = true;
    hub = new SiteHub({ config, catalog, linkFeed: false, log: () => undefined, storage, clock: () => clock + (again ? 0 : 1), refreshRoom: async (id) => {
      if (again) {
        again = false;
        // Another change of the same artifact arrives meanwhile (a later time).
        await hub!.refreshMany([id]);
      }
      return { dropped: 0, connections: 1 };
    } });
    hub.live('y', clock);
    await hub.refreshMany(['y']);
    storage.alarm = null;
    await hub.alarm();
    assert.equal(storage.queued(), 1, 'the second change is still to be made');
  });
});

/** The product Worker over the D1 fake, its hub (with storage and a fake alarm) and rooms that record each call. */
async function workerSite(options: { failFirstRefresh?: boolean; hubFails?: number } = {}) {
  const db = fakeD1();
  const state = { clock: 20_000_000, hubCalls: 0, failOnce: options.failFirstRefresh === true, hubFails: options.hubFails ?? 0 };
  const logs: string[] = [];
  const storage = hubStorage();
  const roomCalls: string[] = [];
  let hub: SiteHub | null = null;
  const site = new Site(
    {
      OA_SIGNING_KEYS: KEYS[0],
      OA_OWNER_KEY: 'o'.repeat(40),
      OA_APP_ORIGIN: config.appOrigin,
      OA_CONTENT_ORIGIN: config.contentOrigin,
      DB: db,
      ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
      HUB: {
        idFromName: (name: string) => ({ toString: () => name, name }),
        get: () => ({
          fetch: (request: Request) => {
            if (request.headers.get(HUB_CALL_HEADER) === '1') state.hubCalls++;
            if (new URL(request.url).pathname === '/rooms/refresh-many' && state.hubFails > 0) {
              state.hubFails--;
              return Promise.resolve(Response.json({ code: 'unavailable', message: 'the hub is restarting' }, { status: 503 }));
            }
            return hub!.fetch(request);
          },
        }),
      },
      ROOMS: {
        idFromName: (name: string) => ({ toString: () => name, name }),
        get: (objectId: { toString(): string }) => ({
          async fetch(request: Request): Promise<Response> {
            assert.equal(request.headers.get(ROOM_CALL_HEADER), '1');
            const call = new URL(request.url).pathname.slice(1);
            roomCalls.push(`${call}:${objectId.toString()}`);
            if (call === 'refresh' && state.failOnce) {
              state.failOnce = false;
              return Response.json({ code: 'unavailable', message: 'overloaded' }, { status: 503 });
            }
            return Response.json({ dropped: 1, connections: 1 });
          },
        }),
      },
    },
    { version: '0.0.0-test', types: [{ id: 'whiteboard', title: 'Whiteboard' }], shellHtml: '', homeHtml: '' },
    { log: (line) => logs.push(line) },
  );
  if (site.configError) throw site.configError;
  const catalog = await site.ready();
  hub = new SiteHub({
    config: site.config,
    catalog: async () => catalog,
    linkFeed: false,
    log: () => undefined,
    storage,
    clock: () => state.clock,
    // As the product hub calls a room (`worker.ts`).
    refreshRoom: (id) => site.room(id).refresh(),
  });
  const owner = await catalog.createUser({ name: 'Ada' });
  const members: string[] = [];
  for (let i = 0; i < 500; i++) members.push((await catalog.createArtifact({ type: 'whiteboard', title: `Board ${i}`, ownerUser: owner.id })).id);
  return { site, catalog, hub, storage, state, roomCalls, owner, members, logs };
}

describe("the Worker's side: the access of 500 artifacts changes at once", () => {
  it('makes one hub call and no room call in the request; every live room is refreshed by the alarm, a failed one on its retry', async () => {
    const { site, catalog, hub, storage, state, roomCalls, members } = await workerSite({ failFirstRefresh: true });
    // Three of them have pages open: their rooms said so.
    const open = [members[3]!, members[250]!, members[499]!];
    for (const id of open) hub.live(id, state.clock);

    const pending: Promise<unknown>[] = [];
    const ctx = { config: site.config, catalog, now: () => new Date(state.clock), log: () => undefined, ...site.services({ waitUntil: (promise) => void pending.push(promise) }) };
    state.hubCalls = 0;
    await refreshArtifacts(ctx, members);
    // What the request handed `waitUntil` (the 500 `access-changed` events) is done too.
    await Promise.all(pending);
    assert.equal(state.hubCalls, 2, 'one call to queue the refreshes, one with the 500 events');
    assert.equal(roomCalls.length, 0, 'no room call in the request');

    // The alarm refreshes the three live rooms; the first call fails and is retried.
    await fireAlarms(hub, storage, () => state.clock);
    assert.equal(roomCalls.length, 3);
    assert.equal(storage.queued(), 1);
    state.clock += REFRESH_RETRY_MS[0]!;
    await fireAlarms(hub, storage, () => state.clock);
    assert.equal(storage.queued(), 0);
    assert.deepEqual(new Set(roomCalls.map((c) => c.split(':')[1])), new Set(open));
    assert.ok(roomCalls.every((c) => c.startsWith('refresh:')));
  });

  it('a hub call that fails is made once more after the answer; one that fails twice is logged as a warning with the count', async () => {
    for (const fails of [1, 2]) {
      const { site, catalog, hub, storage, state, roomCalls, members, logs } = await workerSite({ hubFails: fails });
      hub.live(members[1]!, state.clock);
      const pending: Promise<unknown>[] = [];
      const services = site.services({ waitUntil: (promise) => void pending.push(promise) });
      await services.refreshAccessMany!(members);
      assert.equal(pending.length, 1, 'the second try is kept alive past the answer');
      await Promise.all(pending);
      void catalog;
      await fireAlarms(hub, storage, () => state.clock);
      if (fails === 1) {
        assert.deepEqual(roomCalls, [`refresh:${members[1]}`], 'the second try queued the live room');
        assert.ok(!logs.some((line) => line.includes('warning')), logs.join('\n'));
      } else {
        assert.equal(roomCalls.length, 0);
        assert.ok(logs.some((line) => line.startsWith('warning:') && line.includes('500 artifact(s)')), logs.join('\n'));
      }
    }
  });
});

describe("the hub's rooms of published types outlive its eviction", () => {
  const catalog = async () => {
    const driver = d1Driver(fakeD1());
    await ensureMigrated(driver, {});
    return new Catalog(driver, { signingKeys: KEYS });
  };

  it('a new hub instance on the same storage still tells each room of the type; a forgotten room is not told', async () => {
    const storage = hubStorage();
    const told: Array<[string, string]> = [];
    const make = () => new SiteHub({ config, catalog, linkFeed: false, log: () => undefined, storage, notifyType: async (room, type) => void told.push([room, type]) });
    const first = make();
    first.watchType('a', 'poll-kit');
    first.watchType('b', 'poll-kit');
    first.watchType('c', 'quiz-kit');
    first.watchType('c', 'poll-kit');
    first.watchType('d', 'quiz-kit');
    first.forget('b');
    assert.equal(first.stats().typeRooms, 3);
    // The first instance was evicted: a new one, on the same storage, knows the rooms.
    const second = make();
    assert.equal(await second.typeChanged('poll-kit'), 2);
    assert.deepEqual(told.sort(), [['a', 'poll-kit'], ['c', 'poll-kit']]);
    told.length = 0;
    assert.equal(await second.typeChanged('quiz-kit'), 1);
    assert.deepEqual(told, [['d', 'quiz-kit']]);
  });
});
