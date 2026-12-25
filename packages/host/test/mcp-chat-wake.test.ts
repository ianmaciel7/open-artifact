import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseConfig } from '../src/core/config.ts';
import { CHAT_WAKE_AGENT_STREAK, CHAT_WAKE_RETRY_MS, ChatWakes } from '../src/core/mcp/chat-wake.ts';
import { McpStore } from '../src/core/mcp/store.ts';
import { APP, CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

const FIRE = 'https://api.anthropic.com/v1/claude_code/routines/trig_fixture/fire';
const TOKEN = 'fixture-token-not-a-secret';
const CHAT = '/api/open-artifacts.artifacts.chat';
type Wake = { message_id: string; recipient_id: string; state: string; reason: string | null; attempts: number; due_at: number };

/** A host whose site wakes agents, two agent participants (Claude, Dot) of one artifact, and a recording trigger. */
async function setup(options: { perHour?: number; on?: boolean } = {}) {
  const host = await makeMcpHost();
  if (options.on !== false) host.config.chatWake = { url: FIRE, token: TOKEN, perHour: options.perHour ?? 20 };
  const { user, cookie } = await host.person('OwnerFixture');
  const art = await host.artifact(user);
  const claude = { alias: 'Claude', access: (await host.connect(cookie)).access_token, clientId: CIMD_ID };
  const dot = { alias: 'Dot', access: (await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token, clientId: CONFIG_CLIENT };
  const enroll = async (artifactId: string) => {
    const connected = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
    await host.catalog.driver.run(
      "INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, 'owner', 'Owner', 'Owner', ?, '', '')",
      [artifactId, user.id],
    );
    for (const client of [claude, dot]) {
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [artifactId, client.alias.toLowerCase(), client.alias, client.alias, user.id, client.clientId, connected.find((app) => app.clientId === client.clientId)!.tokenId],
      );
    }
  };
  await enroll(art.id);
  const posts: Array<{ url: string; init: RequestInit }> = [];
  let answer = (): Response => Response.json({ type: 'routine_fire', claude_code_session_id: 'session_fixture' });
  const wakes = new ChatWakes({
    catalog: host.catalog,
    config: host.config.chatWake ?? { url: FIRE, token: TOKEN, perHour: 20 },
    now: host.ctx.now,
    deps: { fetch: async (url, init) => (posts.push({ url, init }), answer()) },
  });
  const owner = async (body: Record<string, unknown>, id = art.id) => {
    const response = await host.fetch(CHAT, { cookie, origin: APP, body: { id, ...body } });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  let n = 0;
  const send = (from: { access: string }, to: string, id = art.id) =>
    host.tool(from.access, 'ArtifactChat', { url: 'open-artifacts://artifact/' + id, action: 'send', to: [to], text: 'private words ' + ++n, request_id: 'wake-test-' + n });
  const rows = () => host.catalog.driver.all<Wake>('SELECT message_id, recipient_id, state, reason, attempts, due_at FROM artifact_chat_wakes ORDER BY rowid');
  return { host, user, cookie, art, claude, dot, enroll, posts, wakes, owner, send, rows, answers: (next: () => Response) => { answer = next; } };
}
const closing = async (host: McpHost, body: () => Promise<void>) => {
  try { await body(); } finally { await host.close(); }
};

test('chat wake: nothing is offered, queued or settable while the site has no trigger', async () => {
  const s = await setup({ on: false });
  await closing(s.host, async () => {
    const options = (await s.owner({ action: 'roster_options' })).body;
    assert.equal('wake_available' in options, false);
    assert.deepEqual((options.members as unknown[]).map((m) => Object.keys(m as object).sort()), [['alias', 'id', 'label'], ['alias', 'id', 'label']]);
    assert.equal((await s.owner({ action: 'set_wake', member_id: 'claude', wake: true })).status, 400);
    // Even a row that somehow carries the choice queues nothing while the site is off.
    await s.host.catalog.driver.run("UPDATE artifact_chat_members SET wake = 'claude-routine' WHERE participant_id = 'claude'");
    assert.equal((await s.send(s.dot, '@Claude')).status, 'stored');
    assert.deepEqual(await s.rows(), []);
  });
});

test('chat wake: the owner chooses who is woken; one POST per message, with no text, and none twice', async () => {
  const s = await setup();
  await closing(s.host, async () => {
    const events: string[] = [];
    s.host.events.on('chat-wake', ({ id }) => events.push(id));
    // Not chosen yet: a message queues nothing.
    await s.send(s.dot, '@Claude');
    assert.deepEqual(await s.rows(), []);
    // An agent has no way to choose: the tool has no such action, and the owner's route needs the owner's session.
    assert.ok((await s.host.tool(s.claude.access, 'ArtifactChat', { url: 'open-artifacts://artifact/' + s.art.id, action: 'set_wake', member_id: 'claude', wake: true })).error);
    assert.equal((await s.host.fetch(CHAT, { token: s.claude.access, origin: APP, body: { id: s.art.id, action: 'set_wake', member_id: 'claude', wake: true } })).status, 401);
    assert.equal((await s.owner({ action: 'set_wake', member_id: 'owner', wake: true })).status, 404);
    assert.deepEqual((await s.owner({ action: 'set_wake', member_id: 'claude', wake: true })).body, { wake: true });
    const options = (await s.owner({ action: 'roster_options' })).body;
    assert.equal(options.wake_available, true);
    assert.deepEqual((options.members as Array<{ alias: string; wake: boolean }>).map((m) => [m.alias, m.wake]), [['Claude', true], ['Dot', false]]);

    const sent = await s.send(s.dot, '@Claude');
    assert.deepEqual(events, [s.art.id]);
    assert.deepEqual((await s.rows()).map((r) => [r.message_id, r.recipient_id, r.state]), [[sent.id, 'claude', 'queued']]);
    // The same send again is a replay: no second wake, no second event.
    const again = await s.host.tool(s.dot.access, 'ArtifactChat', { url: 'open-artifacts://artifact/' + s.art.id, action: 'send', to: ['@Claude'], text: 'private words 2', request_id: 'wake-test-2' });
    assert.equal(again.replayed, true);
    assert.equal((await s.rows()).length, 1);
    assert.equal(events.length, 1);
    // Claude writing to Dot, who is not chosen, queues nothing; nor does an ack.
    await s.send(s.claude, '@Dot');
    assert.equal((await s.rows()).length, 1);

    const run = await s.wakes.run();
    assert.deepEqual({ posts: run.posts, more: run.more, next: run.next }, { posts: 1, more: false, next: null });
    assert.equal(s.posts.length, 1);
    const { url, init } = s.posts[0]!;
    assert.equal(url, FIRE);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.authorization, 'Bearer ' + TOKEN);
    assert.equal(headers['anthropic-beta'], 'experimental-cc-routine-2026-04-01');
    const body = JSON.parse(String(init.body)) as { text: string };
    assert.deepEqual(Object.keys(body), ['text']);
    assert.deepEqual(JSON.parse(body.text), { event: 'artifact.chat_message', url: 'open-artifacts://artifact/' + s.art.id, message_id: sent.id });
    assert.equal(String(init.body).includes('private words'), false);
    assert.deepEqual((await s.rows()).map((r) => [r.state, r.attempts]), [['fired', 1]]);
    assert.equal((await s.wakes.run()).posts, 0);
    assert.equal(s.posts.length, 1);
    // The woken session reads and confirms through the chat itself.
    const pending = await s.host.tool(s.claude.access, 'ArtifactChat', { url: 'open-artifacts://artifact/' + s.art.id, action: 'pending' });
    assert.ok((pending.deliveries as Array<{ id: string }>).some((d) => d.id === sent.id));
  });
});

test('chat wake: read again before sending: read, switched off, revoked or trashed is not sent', async () => {
  const s = await setup();
  await closing(s.host, async () => {
    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    const url = 'open-artifacts://artifact/' + s.art.id;
    const reasons = async () => (await s.rows()).map((r) => [r.state, r.reason]);

    const read = await s.send(s.dot, '@Claude');
    await s.host.tool(s.claude.access, 'ArtifactChat', { url, action: 'ack', message_id: read.id });
    await s.wakes.run();
    assert.deepEqual(await reasons(), [['skipped', 'already_read']]);

    await s.send(s.dot, '@Claude');
    assert.deepEqual((await s.owner({ action: 'set_wake', member_id: 'claude', wake: false })).body, { wake: false });
    await s.wakes.run();
    assert.deepEqual((await reasons())[1], ['skipped', 'not_allowed']);

    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    await s.send(s.dot, '@Claude');
    await s.host.catalog.driver.run("UPDATE agent_tokens SET revoked_at = ? WHERE id = (SELECT grant_id FROM artifact_chat_members WHERE artifact_id = ? AND participant_id = 'claude')", [s.host.ctx.now().toISOString(), s.art.id]);
    await s.wakes.run();
    assert.deepEqual((await reasons())[2], ['skipped', 'not_allowed']);
    assert.equal(s.posts.length, 0);
  });
  const t = await setup();
  await closing(t.host, async () => {
    await t.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    await t.send(t.dot, '@Claude');
    await t.host.catalog.driver.run('UPDATE artifacts SET trashed_at = ? WHERE id = ?', [t.host.ctx.now().toISOString(), t.art.id]);
    await t.wakes.run();
    assert.deepEqual((await t.rows()).map((r) => [r.state, r.reason]), [['skipped', 'gone']]);
    assert.equal(t.posts.length, 0);
  });
});

test('chat wake: a choice in one artifact wakes nobody in another', async () => {
  const s = await setup();
  await closing(s.host, async () => {
    const other = await s.host.artifact(s.user);
    await s.enroll(other.id);
    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    await s.send(s.dot, '@Claude', other.id);
    assert.deepEqual(await s.rows(), []);
    await s.send(s.dot, '@Claude');
    assert.equal((await s.rows()).length, 1);
  });
});

test('chat wake: a failed POST is tried again later, a refused token is not, and the error text is not kept', async () => {
  const s = await setup();
  await closing(s.host, async () => {
    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    await s.send(s.dot, '@Claude');
    s.answers(() => new Response('upstream said ' + TOKEN, { status: 503 }));
    const first = await s.wakes.run();
    assert.equal(first.posts, 1);
    assert.equal(first.more, false);
    assert.equal(first.next, s.host.ctx.now().getTime() + CHAT_WAKE_RETRY_MS[0]!);
    assert.deepEqual((await s.rows()).map((r) => [r.state, r.reason, r.attempts]), [['queued', 'http_503', 1]]);
    assert.equal((await s.wakes.run()).posts, 0);
    s.host.advance(CHAT_WAKE_RETRY_MS[0]!);
    s.answers(() => { throw new Error('connect failed to ' + FIRE); });
    await s.wakes.run();
    assert.deepEqual((await s.rows()).map((r) => [r.state, r.reason, r.attempts]), [['queued', 'network', 2]]);
    s.host.advance(CHAT_WAKE_RETRY_MS[1]!);
    s.answers(() => Response.json({}));
    await s.wakes.run();
    assert.deepEqual((await s.rows()).map((r) => [r.state, r.reason, r.attempts]), [['fired', null, 3]]);
    assert.equal(s.posts.length, 3);

    await s.send(s.dot, '@Claude');
    s.answers(() => new Response('', { status: 401 }));
    const refused = await s.wakes.run();
    assert.equal(refused.next, null);
    assert.deepEqual((await s.rows()).map((r) => [r.state, r.reason])[1], ['failed', 'http_401']);
    s.host.advance(CHAT_WAKE_RETRY_MS[3]! * 2);
    assert.equal((await s.wakes.run()).posts, 0);
  });
});

test('chat wake: at most perHour wakes leave the site in an hour; the rest wait', async () => {
  const s = await setup({ perHour: 2 });
  await closing(s.host, async () => {
    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    const start = s.host.ctx.now().getTime();
    for (let i = 0; i < 3; i++) await s.send(s.dot, '@Claude');
    const run = await s.wakes.run();
    assert.equal(run.posts, 2);
    assert.equal(run.more, false);
    assert.equal(run.next, start + 60 * 60_000 + 1);
    assert.equal((await s.wakes.run()).posts, 0);
    s.host.advance(60 * 60_000 + 1);
    assert.equal((await s.wakes.run()).posts, 1);
    assert.deepEqual((await s.rows()).map((r) => r.state), ['fired', 'fired', 'fired']);
  });
});

test('chat wake: agents answering each other stop being woken until a person writes', async () => {
  const s = await setup();
  await closing(s.host, async () => {
    await s.owner({ action: 'set_wake', member_id: 'claude', wake: true });
    await s.owner({ action: 'set_wake', member_id: 'dot', wake: true });
    for (let i = 0; i < CHAT_WAKE_AGENT_STREAK; i++) {
      await s.send(i % 2 ? s.claude : s.dot, i % 2 ? '@Dot' : '@Claude');
      await s.wakes.run();
    }
    const states = (await s.rows()).map((r) => [r.state, r.reason]);
    assert.deepEqual(states.slice(0, CHAT_WAKE_AGENT_STREAK - 1), Array.from({ length: CHAT_WAKE_AGENT_STREAK - 1 }, () => ['fired', null]));
    assert.deepEqual(states[CHAT_WAKE_AGENT_STREAK - 1], ['skipped', 'agent_loop']);
    await s.send(s.dot, '@Claude');
    await s.wakes.run();
    assert.deepEqual((await s.rows()).at(-1)!.reason, 'agent_loop');
    assert.equal(s.posts.length, CHAT_WAKE_AGENT_STREAK - 1);
    // The owner writes in the chat: the next agent message wakes again.
    const said = await s.owner({ action: 'send', to: ['@Claude'], text: 'carry on', request_id: 'owner-says-1' });
    assert.equal(said.body.status, 'stored');
    await s.wakes.run();
    await s.send(s.dot, '@Claude');
    await s.wakes.run();
    assert.deepEqual((await s.rows()).slice(-2).map((r) => r.state), ['fired', 'fired']);
  });
});

test('chat wake: the settings are both or neither, and the token can only go to the task trigger', () => {
  const base = { OA_APP_ORIGIN: APP, OA_SIGNING_KEYS: 's'.repeat(40) };
  assert.equal(parseConfig(base).chatWake, undefined);
  assert.deepEqual(parseConfig({ ...base, OA_CHAT_WAKE_CLAUDE_URL: FIRE, OA_CHAT_WAKE_CLAUDE_TOKEN: TOKEN }).chatWake, { url: FIRE, token: TOKEN, perHour: 20 });
  assert.equal(parseConfig({ ...base, OA_CHAT_WAKE_CLAUDE_URL: FIRE, OA_CHAT_WAKE_CLAUDE_TOKEN: TOKEN, OA_CHAT_WAKE_CLAUDE_PER_HOUR: '5' }).chatWake!.perHour, 5);
  const bad = (env: Record<string, string>, name: string) =>
    assert.throws(() => parseConfig({ ...base, ...env }), (error: Error) => error.message.includes(name) && !error.message.includes(TOKEN));
  bad({ OA_CHAT_WAKE_CLAUDE_URL: FIRE }, 'OA_CHAT_WAKE_CLAUDE_TOKEN');
  bad({ OA_CHAT_WAKE_CLAUDE_TOKEN: TOKEN }, 'OA_CHAT_WAKE_CLAUDE_URL');
  bad({ OA_CHAT_WAKE_CLAUDE_PER_HOUR: '5' }, 'OA_CHAT_WAKE_CLAUDE_PER_HOUR');
  for (const url of ['https://example.com/v1/claude_code/routines/trig_x/fire', 'http://api.anthropic.com/v1/claude_code/routines/trig_x/fire', 'https://api.anthropic.com/v1/messages', FIRE + '?x=1', 'https://user:pw@api.anthropic.com/v1/claude_code/routines/trig_x/fire', 'not a url']) {
    bad({ OA_CHAT_WAKE_CLAUDE_URL: url, OA_CHAT_WAKE_CLAUDE_TOKEN: TOKEN }, 'OA_CHAT_WAKE_CLAUDE_URL');
  }
  bad({ OA_CHAT_WAKE_CLAUDE_URL: FIRE, OA_CHAT_WAKE_CLAUDE_TOKEN: TOKEN, OA_CHAT_WAKE_CLAUDE_PER_HOUR: '31' }, 'OA_CHAT_WAKE_CLAUDE_PER_HOUR');
});
