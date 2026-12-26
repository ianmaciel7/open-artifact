/**
 * The site hub (`hub.ts`): events emitted to it reach every Library stream it serves, a stream that leaves releases its
 * listeners, an idle stream is written a heartbeat, and after a new instance (eviction, redeploy) a reconnecting
 * client is served again. The hub is driven as its object would be (`fetch`), and through {@link HubClient} the way the
 * Worker and the objects call it. With webhook delivery on, its one alarm serves both the refresh queue and the
 * deliveries (a retry's due time is the alarm's next time), and the cron's sweep removes expired subscriptions. With a
 * chat wake trigger, the same alarm sends the queued wakes.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog, HostEvents, MCP_PATH, McpStore, McpWebhooks, WEBHOOK_LEASE_MS, WEBHOOK_RETRY_MS, WEBHOOK_RUN_RETRY_MS, WEBHOOK_TTL, parseMcpConfig, type HostConfig, type WebhookFetch } from '@openartifactsai/host';
import { FEEDBACK_EVENT, MCP_EVENTS_EXTENSION, MCP_META, modernRequestHeaders, verifyWebhook, type McpMessage } from '@openartifactsai/protocol';
import { d1Driver, ensureMigrated } from '../src/d1.ts';
import { EVENTS_PATH, ForwardingEvents, HUB_CALL_HEADER, HubClient, LINK_EVENTS_PATH, SiteHub, WEBHOOK_USERS_TABLE, type HubStorage } from '../src/hub.ts';
import { fakeD1 } from './d1-fake.ts';
import { testStorage } from './sqlite.ts';

const KEYS = ['s'.repeat(40)];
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

async function site() {
  const driver = d1Driver(fakeD1());
  await ensureMigrated(driver, {});
  const catalog = new Catalog(driver, { signingKeys: KEYS });
  const ada = await catalog.createUser({ name: 'Ada' });
  const bob = await catalog.createUser({ name: 'Bob' });
  const board = await catalog.createArtifact({ type: 'whiteboard', title: 'Retro', ownerUser: ada.id });
  const other = await catalog.createArtifact({ type: 'whiteboard', title: 'Bob only', ownerUser: bob.id });
  const cookie = async (userId: string): Promise<string> => `oa_session=${(await catalog.createSession({ userId, ttlMs: 3_600_000 })).token}`;
  // The Library tests count listeners: the outbox feed (its own two) is off there, on in the Link test.
  const hub = (heartbeatMs?: number, linkFeed = false) => new SiteHub({ config, catalog: async () => catalog, log: () => undefined, linkFeed, ...(heartbeatMs ? { heartbeatMs } : {}) });
  return { catalog, ada, bob, board, other, cookie, hub };
}

/** A Library stream of the hub, read as text. */
async function open(hub: SiteHub, cookie: string, path = EVENTS_PATH, headers: Record<string, string> = {}) {
  const response = await hub.fetch(new Request(`http://localhost:8787${path}`, { headers: { cookie, accept: 'text/event-stream', ...headers } }));
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  let text = '';
  const decoder = new TextDecoder();
  return {
    async until(match: RegExp, ms = 3000): Promise<string> {
      const deadline = Date.now() + ms;
      while (!match.test(text)) {
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`Not seen in ${ms} ms: ${match}. Got: ${text}`);
        const next = await Promise.race([reader.read(), new Promise<null>((done) => setTimeout(() => done(null), left))]);
        if (next && !next.done) text += decoder.decode(next.value);
        if (next?.done) throw new Error(`Ended before ${match}. Got: ${text}`);
      }
      return text;
    },
    get text() {
      return text;
    },
    close: () => reader.cancel(),
  };
}

const tick = (ms = 30): Promise<void> => new Promise((done) => setTimeout(done, ms));

test('an emitted event reaches every stream that may see the artifact, and only those', async () => {
  const { ada, bob, board, other, cookie, hub: make } = await site();
  const hub = make();
  const one = await open(hub, await cookie(ada.id));
  const two = await open(hub, await cookie(ada.id));
  const bobs = await open(hub, await cookie(bob.id));
  for (const stream of [one, two, bobs]) await stream.until(/: hello/);
  assert.equal(hub.stats().streams, 3);
  assert.equal(hub.stats().listeners['artifact-touched'], 3);

  hub.emit('artifact-touched', { id: board.id, author: 'owner', paths: ['db/x'] });
  await one.until(new RegExp(board.id));
  await two.until(new RegExp(board.id));
  hub.emit('artifact-changed', { id: other.id });
  await bobs.until(new RegExp(other.id));
  await tick(100);
  assert.doesNotMatch(bobs.text, new RegExp(board.id), "Bob does not hear of Ada's artifact");
  assert.doesNotMatch(one.text, new RegExp(other.id));
  for (const stream of [one, two, bobs]) await stream.close();
});

test('a stream that leaves releases its listeners; an idle one is written a heartbeat', async () => {
  const { ada, cookie, hub: make } = await site();
  const hub = make(60);
  const stream = await open(hub, await cookie(ada.id));
  await stream.until(/: hello/);
  await stream.until(/: ping/, 1000);
  assert.equal(hub.stats().listeners['artifact-changed'], 1);
  await stream.close();
  const deadline = Date.now() + 2000;
  while (hub.stats().streams !== 0 && Date.now() < deadline) await tick(20);
  assert.deepEqual(hub.stats().listeners, { 'artifact-touched': 0, 'artifact-changed': 0, 'access-changed': 0, 'folders-changed': 0, outbox: 0, 'agent-changed': 0, 'request-state': 0, 'chat-wake': 0 });
  assert.equal(hub.stats().streams, 0);
});

test('a client that reconnects to a new instance (eviction, redeploy) is served again', async () => {
  const { ada, board, cookie, hub: make } = await site();
  const session = await cookie(ada.id);
  const first = make();
  const stream = await open(first, session);
  await stream.until(/: hello/);
  // The old instance is gone: its streams end (here: the client sees it end and reconnects).
  await stream.close();
  const second = make();
  const again = await open(second, session);
  await again.until(/: hello/);
  // An event emitted to the old instance is not heard on the new one (what the Library then reads again is the list).
  first.emit('artifact-changed', { id: board.id });
  second.emit('artifact-touched', { id: board.id, author: 'owner', paths: [] });
  await again.until(new RegExp(`"author":"owner"`));
  assert.equal((again.text.match(new RegExp(board.id, 'g')) ?? []).length, 1);
  await again.close();
});

test('without a session the stream still serves public events only; an unknown bearer is refused', async () => {
  const { catalog, ada, hub: make } = await site();
  const hub = make();
  const pub = await catalog.createArtifact({ type: 'whiteboard', title: 'Public', ownerUser: ada.id, generalAccess: 'public' });
  const anon = await open(hub, '');
  await anon.until(/: hello/);
  hub.emit('artifact-changed', { id: pub.id });
  await anon.until(new RegExp(pub.id));
  await anon.close();
  const bearer = await hub.fetch(new Request(`http://localhost:8787${EVENTS_PATH}`, { headers: { authorization: 'Bearer nope' } }));
  assert.equal(bearer.status, 401);
});

test('the client: emit, presence and stats go over the hub calls; a browser cannot make a hub call', async () => {
  const { ada, board, cookie, hub: make } = await site();
  const hub = make();
  const stubs: number[] = [];
  const client = new HubClient(() => {
    stubs.push(stubs.length);
    return { fetch: (request: Request) => hub.fetch(request) };
  });
  const stream = await open(hub, await cookie(ada.id));
  await stream.until(/: hello/);
  await client.emit('artifact-touched', { id: board.id, author: 'owner', paths: [] });
  await stream.until(new RegExp(board.id));
  assert.equal(await client.online(ada.id), false);
  await client.setOnline(ada.id, 'link-1', true);
  await client.setOnline(ada.id, 'link-2', true);
  await client.setOnline(ada.id, 'link-1', false);
  assert.equal(await client.online(ada.id), true, 'one connection still holds them online');
  await client.setOnline(ada.id, 'link-2', false);
  assert.equal(await client.online(ada.id), false);
  const stats = await client.stats();
  assert.equal(stats.emitted, 1);
  assert.equal(stubs.length, 9, 'a stub per call (a stub cannot cross requests in a Worker)');
  // A browser's request to the stream path with the hub-call header stripped is the stream, not a call.
  const forwarded = await client.stream(new Request(`http://localhost:8787${EVENTS_PATH}`, { headers: { [HUB_CALL_HEADER]: '1', cookie: await cookie(ada.id) } }));
  assert.match(forwarded.headers.get('content-type') ?? '', /event-stream/);
  await forwarded.body?.cancel();
  assert.equal((await hub.fetch(new Request('http://hub.internal/emit', { method: 'POST', headers: { [HUB_CALL_HEADER]: '1' }, body: JSON.stringify({ name: 'nope', payload: {} }) }))).status, 400);
  await stream.close();
});

test("the Worker's events hear their own emit and forward it to the hub after the answer", async () => {
  const sent: Array<{ name: string; payload: unknown }> = [];
  const later: Promise<unknown>[] = [];
  const events = new ForwardingEvents({ emit: async (name, payload) => void sent.push({ name, payload }), online: async () => false }, (p) => later.push(p), () => undefined);
  assert.ok(events instanceof HostEvents);
  const heard: unknown[] = [];
  events.on('outbox', (payload) => heard.push(payload));
  events.emit('outbox', { userId: 'u1' });
  await Promise.all(later);
  assert.deepEqual(heard, [{ userId: 'u1' }]);
  assert.deepEqual(sent, [{ name: 'outbox', payload: { userId: 'u1' } }]);
  // A hub that fails does not fail the request.
  const failing = new ForwardingEvents({ emit: async () => Promise.reject(new Error('down')), online: async () => false }, (p) => later.push(p), () => undefined);
  failing.emit('outbox', { userId: 'u2' });
  await Promise.all(later);
});

test('the Link stream: every connection of the owner gets each edit, never its own pushes, until acknowledged', async () => {
  const { catalog, ada, bob, board, other, hub: make } = await site();
  const hub = make(undefined, true);
  await hub.feedReady();
  const issued = await catalog.issueAgentToken({ userId: ada.id, label: 'laptop', scopes: ['link'], accessTtlMs: 3600_000, refreshTtlMs: 86400_000 });
  const link = (after?: string) => open(hub, '', `${LINK_EVENTS_PATH}${after ? `?after=${after}` : ''}`, { authorization: `Bearer ${issued.accessToken}` });
  const one = await link();
  const two = await link();
  await one.until(/: hello/);
  await two.until(/: hello/);
  assert.equal(hub.stats().links, 2);
  assert.equal(hub.isOnline(ada.id), true, 'a Link stream holds its owner online');
  assert.equal(hub.isOnline(bob.id), false);

  // A person's edit reaches both connections; the Link's own push (author agent) is not echoed; Bob's artifact
  // (no Link token) queues nothing.
  hub.emit('artifact-touched', { id: board.id, author: 'agent', paths: ['db/pushed'] });
  hub.emit('artifact-touched', { id: board.id, author: 'owner', paths: ['db/edited'] });
  hub.emit('artifact-touched', { id: other.id, author: 'owner', paths: ['db/bob'] });
  const seen = await one.until(/db\/edited/);
  await two.until(/db\/edited/);
  await tick(100);
  assert.doesNotMatch(one.text + two.text, /db\/pushed|db\/bob/);
  const id = /id: (\d+)/.exec(seen)![1]!;
  assert.match(seen, new RegExp(`"type":"files","artifact":"${board.id}","author":"owner","paths":\\["db/edited"\\]`));
  await one.close();
  await two.close();
  const deadline = Date.now() + 2000;
  while (hub.stats().links !== 0 && Date.now() < deadline) await tick(20);
  assert.equal(hub.isOnline(ada.id), false);

  // Not acknowledged: a new connection is sent it again. Acknowledged: not any more.
  const again = await link();
  await again.until(/db\/edited/);
  await again.close();
  await catalog.ackOutbox(ada.id, [Number(id)]);
  hub.emit('artifact-changed', { id: board.id });
  const last = await link();
  await last.until(/"type":"artifact"/);
  assert.doesNotMatch(last.text, /db\/edited/);
  await last.close();
});

test('a room that asked about its owner is told when their agent comes or goes, until it forgets', async () => {
  const { ada, bob } = await site();
  const told: string[] = [];
  const hub = new SiteHub({ config, catalog: async () => { throw new Error('unused'); }, log: () => undefined, linkFeed: false, notifyRoom: async (room) => void told.push(room) });
  const client = new HubClient(() => ({ fetch: (request: Request) => hub.fetch(request) }));
  // The Shells' streams hear the same flips (`agent-changed`: the Ask pane's words), and only the flips.
  const flips: string[] = [];
  hub.events.on('agent-changed', ({ userId }) => void flips.push(userId));
  assert.equal(await client.online(ada.id, 'art-a'), false);
  assert.equal(await client.online(ada.id, 'art-b'), false);
  assert.equal(await client.online(bob.id, 'art-c'), false);
  assert.equal(hub.stats().watchingRooms, 3);
  await client.setOnline(ada.id, 'link-1', true);
  assert.deepEqual(told.splice(0).sort(), ['art-a', 'art-b'], "Ada's rooms, not Bob's");
  // A second connection changes nothing a page shows: no call.
  await client.setOnline(ada.id, 'link-2', true);
  await client.setOnline(ada.id, 'link-1', false);
  assert.deepEqual(told, []);
  // A room whose artifact closed is not called (it would wake a sleeping object).
  await client.forget('art-b');
  await client.setOnline(ada.id, 'link-2', false);
  assert.deepEqual(told.splice(0), ['art-a']);
  assert.equal(hub.stats().watchingRooms, 2);
  assert.equal(hub.stats().notified, 3);
  assert.deepEqual(flips, [ada.id, ada.id]);
  // Asking again watches again; a failing room does not fail the hub.
  const failing = new SiteHub({ config, catalog: async () => { throw new Error('unused'); }, log: () => undefined, linkFeed: false, notifyRoom: async () => Promise.reject(new Error('gone')) });
  failing.online(ada.id, 'art-a');
  failing.setOnline(ada.id, 'x', true);
});

/** An MCP connection's token, as OAuth issues it (a grant for this server's `/mcp`). */
async function mcpToken(catalog: Catalog, userId: string, resource: string) {
  const issued = await catalog.issueAgentToken({ userId, label: 'mcp', harness: 'mcp', scopes: ['artifacts.read', 'artifacts.write', 'comments'], accessTtlMs: 3600_000 });
  await new McpStore(catalog).addGrant({ tokenId: issued.token.id, clientId: 'client', userId, resource });
  return issued;
}

/** An `events/stream` request of revision 2026-07-28 for `artifact.feedback`, with its headers. */
function eventStream(token: string, params: Record<string, unknown> = {}): Request {
  const message = {
    jsonrpc: '2.0',
    id: 'sub-1',
    method: 'events/stream',
    params: { name: FEEDBACK_EVENT, arguments: {}, ...params, _meta: { [MCP_META.protocolVersion]: '2026-07-28', [MCP_META.clientCapabilities]: { extensions: { [MCP_EVENTS_EXTENSION]: {} } } } },
  } as McpMessage;
  return new Request(`http://localhost:8787${MCP_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...modernRequestHeaders(message) },
    body: JSON.stringify(message),
  });
}

test("an MCP connection's event stream: the hub answers it, and the outbox event it hears takes the connection's feedback", async () => {
  const { catalog, ada, board } = await site();
  const mcp = parseMcpConfig({ OA_MCP_EVENTS: 'push' }, config);
  const hub = new SiteHub({ config, catalog: async () => catalog, log: () => undefined, linkFeed: false, mcp });
  const issued = await mcpToken(catalog, ada.id, mcp.resource);
  await new McpStore(catalog).saw(issued.token.id, board.id, {});

  // A refusal is no stream: it goes back as it is (an unknown event type is a JSON-RPC error, HTTP 200).
  const refused = await hub.fetch(eventStream('nope'));
  assert.equal(refused.status, 401);
  const unknown = await hub.fetch(eventStream(issued.accessToken, { name: 'other.event' }));
  assert.equal(unknown.status, 200);
  assert.equal(unknown.headers.get('content-type')?.split(';')[0], 'application/json');
  assert.equal((await unknown.json()).error.code, -32023);

  const response = await hub.fetch(eventStream(issued.accessToken));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  assert.equal(hub.stats().streams, 1);
  assert.equal(hub.stats().listeners.outbox, 1);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (match: RegExp): Promise<string> => {
    const deadline = Date.now() + 3000;
    while (!match.test(text)) {
      if (Date.now() > deadline) throw new Error(`Not seen: ${match}. Got: ${text}`);
      const next = await Promise.race([reader.read(), tick(200).then(() => null)]);
      if (next && !next.done) text += decoder.decode(next.value);
    }
    return text;
  };
  await until(/notifications\/events\/active/);
  const wake = await catalog.appendOutbox({ artifactId: board.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: 'r1', text: 'Make it blue' }] } });
  hub.emit('outbox', { userId: ada.id });
  await until(/notifications\/events\/event/);
  assert.match(text, new RegExp(`"eventId":"fb_${wake.id}"`));
  assert.match(text, /"_meta":\{"io.modelcontextprotocol\/subscriptionId":"sub-1"\}/);
  assert.match(text, /Make it blue/);
  // Taken: no Link can take it any more.
  assert.equal(await catalog.claimOutbox(wake.id, ada.id, 'link'), false);

  await reader.cancel();
  const deadline = Date.now() + 2000;
  while (hub.stats().streams !== 0 && Date.now() < deadline) await tick(20);
  assert.equal(hub.stats().streams, 0);
  assert.equal(hub.stats().listeners.outbox, 0);
});

test('without push in OA_MCP_EVENTS the hub serves no MCP stream', async () => {
  const { catalog, ada } = await site();
  const hub = new SiteHub({ config, catalog: async () => catalog, log: () => undefined, linkFeed: false, mcp: parseMcpConfig({ OA_MCP_EVENTS: 'poll' }, config) });
  const issued = await mcpToken(catalog, ada.id, `${config.appOrigin}${MCP_PATH}`);
  const response = await hub.fetch(eventStream(issued.accessToken));
  assert.equal(response.status, 404);
  await response.body?.cancel();
});

test('with webhook delivery, the one alarm serves the refresh queue and the deliveries; a retry is its next time; the sweep removes expired subscriptions', async () => {
  const { catalog, ada, board } = await site();
  const mcp = parseMcpConfig({ OA_MCP_EVENTS: 'poll,push,webhook' }, config);
  // The hub's clock (the catalog keeps the real one: requests' states are read against it).
  let clock = Date.now();
  const sql = testStorage();
  let alarm: number | null = null;
  const storage: HubStorage = {
    sql: sql.sql,
    getAlarm: async () => alarm,
    setAlarm: async (at) => {
      alarm = at;
    },
  };
  const posts: Array<{ headers: Headers; body: string }> = [];
  const answers: Array<() => Response> = [];
  const webhookFetch: WebhookFetch = {
    async fetch(_url, init) {
      const body = String(init.body);
      posts.push({ headers: new Headers(init.headers), body });
      const parsed = JSON.parse(body) as { type?: string; challenge?: string };
      if (parsed.type === 'verification') return Response.json({ challenge: parsed.challenge });
      return answers.shift()?.() ?? new Response(null, { status: 204 });
    },
  };
  const refreshed: string[] = [];
  const hub = new SiteHub({
    config,
    catalog: async () => catalog,
    log: () => undefined,
    linkFeed: false,
    mcp,
    storage,
    clock: () => clock,
    webhookFetch,
    refreshRoom: async (room) => {
      refreshed.push(room);
      return { connections: 1 };
    },
  });
  const fire = async (): Promise<number> => {
    let fired = 0;
    while (alarm !== null && alarm <= clock) {
      alarm = null;
      await hub.alarm();
      if (++fired > 100) throw new Error('the alarm never settles');
    }
    return fired;
  };

  // The Worker answers events/subscribe (here: the core's McpWebhooks, as its route makes it); its outbox event reaches the hub.
  const issued = await mcpToken(catalog, ada.id, mcp.resource);
  await new McpStore(catalog).saw(issued.token.id, board.id, {});
  const secret = `whsec_${Buffer.alloc(32, 9).toString('base64')}`;
  const worker = new McpWebhooks({ catalog, config: mcp, signingKeys: KEYS, events: hub.events, deps: webhookFetch, now: () => new Date(clock) });
  const agent = { kind: 'agent' as const, id: issued.token.id, user: { kind: 'user' as const, id: ada.id, name: 'Ada', siteRole: 'member' as const }, label: 'mcp', scopes: issued.token.scopes };
  const subscribed = await worker.subscribe(agent, { name: FEEDBACK_EVENT, arguments: {}, url: 'http://127.0.0.1:9/hook', secret, cursor: null });
  assert.equal(posts.length, 1, 'the handshake');
  assert.equal(alarm, clock, 'the subscription asked for a run now');
  assert.equal(await fire(), 1);
  assert.equal(posts.length, 1, 'nothing waited');
  assert.equal(alarm, null);

  // A live room's refresh and a comment, both at once: one alarm makes both.
  hub.live('room-1');
  assert.equal(await hub.refreshMany(['room-1']), 1);
  const wake = await catalog.appendOutbox({ artifactId: board.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: 'r1', text: 'Make it blue' }] } });
  answers.push(() => new Response(null, { status: 503 }));
  hub.emit('outbox', { userId: ada.id });
  assert.equal(alarm, clock);
  assert.equal(await fire(), 1);
  assert.deepEqual(refreshed, ['room-1']);
  assert.equal(posts.length, 2, 'the first attempt');
  assert.equal(hub.stats().queuedRefreshes, 0);
  // The failed POST is retried at the alarm's next time.
  assert.equal(alarm, clock + WEBHOOK_RETRY_MS[0]!);
  assert.equal(hub.stats().webhooksDue, clock + WEBHOOK_RETRY_MS[0]!);
  assert.equal(await fire(), 0, 'not yet');
  clock += WEBHOOK_RETRY_MS[0]!;
  assert.equal(await fire(), 1);
  assert.equal(posts.length, 3);
  const delivered = posts[2]!;
  assert.equal(JSON.parse(delivered.body).eventId, `fb_${wake.id}`);
  assert.equal(delivered.headers.get('x-mcp-subscription-id'), subscribed.id);
  assert.ok(
    await verifyWebhook(secret, { id: delivered.headers.get('webhook-id')!, timestamp: delivered.headers.get('webhook-timestamp')!, signature: delivered.headers.get('webhook-signature')! }, delivered.body, {
      nowSec: Math.floor(clock / 1000),
    }),
  );
  assert.equal((await catalog.requestsOf(board.id)).find((r) => r.id === 'r1')?.state, 'taken');
  assert.equal(alarm, null, 'nothing left');
  assert.equal(hub.stats().webhooksDue, null);

  // The cron's sweep (through the hub's call): an expired subscription is removed.
  clock += WEBHOOK_TTL.defaultMs + 1;
  const client = new HubClient(() => ({ fetch: (request: Request) => hub.fetch(request) }));
  assert.equal(await client.sweepWebhooks(), 1);
  assert.equal(await new McpStore(catalog).webhookSubscription(subscribed.id), undefined);
  assert.equal(await client.sweepWebhooks(), 0);
});

test('without webhook in OA_MCP_EVENTS the sweep does nothing and an outbox event sets no alarm', async () => {
  const { catalog, ada } = await site();
  let alarm: number | null = null;
  const hub = new SiteHub({
    config,
    catalog: async () => catalog,
    log: () => undefined,
    linkFeed: false,
    mcp: parseMcpConfig({ OA_MCP_EVENTS: '1' }, config),
    storage: { sql: testStorage().sql, getAlarm: async () => alarm, setAlarm: async (at) => void (alarm = at) },
  });
  hub.emit('outbox', { userId: ada.id });
  await tick();
  assert.equal(alarm, null);
  assert.equal(await hub.sweepWebhooks(), 0);
});

test('webhook delivery in the hub survives an alarm cut short and a failed run: the due time falls back, the wants stay', async () => {
  const { catalog, ada, board } = await site();
  const mcp = parseMcpConfig({ OA_MCP_EVENTS: 'poll,push,webhook' }, config);
  let clock = Date.now();
  const sql = testStorage();
  let alarm: number | null = null;
  const storage: HubStorage = {
    sql: sql.sql,
    getAlarm: async () => alarm,
    setAlarm: async (at) => {
      alarm = at;
    },
  };
  let hang = true;
  const posts: string[] = [];
  const webhookFetch: WebhookFetch = {
    fetch(_url, init) {
      const parsed = JSON.parse(String(init.body)) as { type?: string; challenge?: string; eventId?: string };
      if (parsed.type === 'verification') return Promise.resolve(Response.json({ challenge: parsed.challenge }));
      posts.push(parsed.eventId ?? '');
      // The first POST never ends (the object is evicted under it).
      if (hang) return new Promise<Response>(() => undefined);
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  };
  const make = () => new SiteHub({ config, catalog: async () => catalog, log: () => undefined, linkFeed: false, mcp, storage, clock: () => clock, webhookFetch });
  const hub = make();
  const issued = await mcpToken(catalog, ada.id, mcp.resource);
  await new McpStore(catalog).saw(issued.token.id, board.id, {});
  const agent = { kind: 'agent' as const, id: issued.token.id, user: { kind: 'user' as const, id: ada.id, name: 'Ada', siteRole: 'member' as const }, label: 'mcp', scopes: issued.token.scopes };
  await new McpWebhooks({ catalog, config: mcp, signingKeys: KEYS, events: hub.events, deps: webhookFetch, now: () => new Date(clock) }).subscribe(agent, {
    name: FEEDBACK_EVENT,
    arguments: {},
    url: 'http://127.0.0.1:9/hook',
    secret: `whsec_${Buffer.alloc(32, 3).toString('base64')}`,
    cursor: null,
  });
  const wake = await catalog.appendOutbox({ artifactId: board.id, toUser: ada.id, kind: 'wake', payload: { requests: [{ id: 'r-cut', text: 'Cut short' }] } });
  hub.emit('outbox', { userId: ada.id });
  const wanted = () => sql.sql.exec<{ user: string }>(`SELECT user FROM ${WEBHOOK_USERS_TABLE}`).toArray().map((r) => r.user);
  assert.equal(alarm, clock);
  // The alarm starts a run whose POST never answers: the object is evicted then.
  alarm = null;
  void hub.alarm();
  // Wait for the POST itself rather than a fixed delay: slow runners (Windows CI) can take longer than 50 ms.
  for (const until = Date.now() + 5000; posts.length === 0 && Date.now() < until; ) await tick(10);
  assert.deepEqual(posts, [`fb_${wake.id}`]);
  assert.equal(hub.stats().webhooksDue, clock + WEBHOOK_LEASE_MS, 'a fallback due time');
  assert.ok(wanted().includes(ada.id), 'the wants stay until a run ends');
  // A new instance on the same storage: at the fallback time its alarm runs again, and the attempt's lease has ended.
  hang = false;
  const again = make();
  clock += WEBHOOK_LEASE_MS;
  await again.alarm();
  assert.deepEqual(posts, [`fb_${wake.id}`, `fb_${wake.id}`]);
  assert.equal((await catalog.requestsOf(board.id)).find((r) => r.id === 'r-cut')?.state, 'taken');
  assert.deepEqual(wanted(), []);
  assert.equal(again.stats().webhooksDue, null);

  // A run that fails keeps who it was for, and is tried again after WEBHOOK_RUN_RETRY_MS.
  const real = McpWebhooks.prototype.run;
  McpWebhooks.prototype.run = async () => {
    throw new Error('the catalog is away');
  };
  try {
    again.emit('outbox', { userId: ada.id });
    await tick(10);
    assert.equal(alarm, clock);
    // The alarm fires (a fired alarm is no longer set).
    alarm = null;
    await again.alarm();
    assert.deepEqual(wanted(), [ada.id]);
    assert.equal(again.stats().webhooksDue, clock + WEBHOOK_RUN_RETRY_MS);
    assert.equal(alarm, clock + WEBHOOK_RUN_RETRY_MS);
  } finally {
    McpWebhooks.prototype.run = real;
  }
  clock += WEBHOOK_RUN_RETRY_MS;
  alarm = null;
  await again.alarm();
  assert.deepEqual(wanted(), []);
});

test('with a chat wake trigger, a chat-wake event sets the alarm, the alarm sends the wake, and a retry is its next time; without one nothing is set', async () => {
  const { catalog, ada, board } = await site();
  let clock = Date.now();
  let alarm: number | null = null;
  const storage: HubStorage = { sql: testStorage().sql, getAlarm: async () => alarm, setAlarm: async (at) => void (alarm = at) };
  const posts: string[] = [];
  const answers: Array<() => Response> = [];
  const wake = { ...config, chatWake: { url: 'https://api.anthropic.com/v1/claude_code/routines/trig_fixture/fire', token: 'fixture-token', perHour: 20 } };
  const hub = new SiteHub({
    config: wake,
    catalog: async () => catalog,
    log: () => undefined,
    linkFeed: false,
    storage,
    clock: () => clock,
    chatWakeFetch: { fetch: async (url, init) => (posts.push(`${url} ${String(init.body)}`), answers.shift()?.() ?? Response.json({})) },
  });
  const fire = async (): Promise<void> => {
    for (let fired = 0; alarm !== null && alarm <= clock; fired++) {
      alarm = null;
      await hub.alarm();
      if (fired > 100) throw new Error('the alarm never settles');
    }
  };
  // What the Worker's `send` writes in one batch: the message, its delivery and the wake (an owner-chosen participant).
  const issued = await mcpToken(catalog, ada.id, `${config.appOrigin}${MCP_PATH}`);
  const run = (sql: string, params: Array<string | number>) => catalog.driver.run(sql, params);
  await run("INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id, wake) VALUES (?, 'claude', 'Claude', 'Claude', ?, 'client', ?, 'claude-routine')", [board.id, ada.id, issued.token.id]);
  const queue = async (id: string) => {
    await run("INSERT INTO artifact_chat_messages (id, artifact_id, thread_id, sender_id, request_id, payload, text, sent_at) VALUES (?, ?, ?, 'owner', ?, '', 'hello', ?)", [id, board.id, id, id, new Date(clock).toISOString()]);
    await run("INSERT INTO artifact_chat_deliveries (message_id, recipient_id) VALUES (?, 'claude')", [id]);
    await run("INSERT INTO artifact_chat_wakes (message_id, recipient_id, artifact_id, provider, state, attempts, due_at, queued_at) VALUES (?, 'claude', ?, 'claude-routine', 'queued', 0, ?, ?)", [id, board.id, clock, clock]);
  };
  const states = async () => (await catalog.driver.all<{ state: string }>('SELECT state FROM artifact_chat_wakes ORDER BY rowid')).map((row) => row.state);

  await queue('chatmsg_one');
  hub.emit('chat-wake', { id: board.id });
  await tick();
  assert.equal(alarm, clock);
  assert.equal(hub.stats().chatWakesDue, clock);
  await fire();
  assert.equal(posts.length, 1);
  assert.ok(posts[0]!.includes('chatmsg_one') && !posts[0]!.includes('hello'));
  assert.deepEqual(await states(), ['fired']);
  assert.equal(alarm, null);
  assert.equal(hub.stats().chatWakesDue, null);

  // A failed POST: the alarm's next time is the retry's.
  await queue('chatmsg_two');
  answers.push(() => new Response('', { status: 503 }));
  hub.emit('chat-wake', { id: board.id });
  await tick();
  await fire();
  assert.deepEqual(await states(), ['fired', 'queued']);
  assert.equal(alarm, clock + 60_000);
  clock += 60_000;
  await fire();
  assert.deepEqual(await states(), ['fired', 'fired']);
  assert.equal(posts.length, 3);

  // The hourly sweep asks for a run too (an event that was lost).
  await queue('chatmsg_three');
  assert.equal(await hub.sweepWebhooks(), 0);
  await tick();
  await fire();
  assert.deepEqual(await states(), ['fired', 'fired', 'fired']);

  // A site without the trigger: the event sets nothing.
  let none: number | null = null;
  const off = new SiteHub({ config, catalog: async () => catalog, log: () => undefined, linkFeed: false, storage: { sql: testStorage().sql, getAlarm: async () => none, setAlarm: async (at) => void (none = at) } });
  off.emit('chat-wake', { id: board.id });
  await tick();
  assert.equal(none, null);
  assert.equal(await off.sweepWebhooks(), 0);
});
