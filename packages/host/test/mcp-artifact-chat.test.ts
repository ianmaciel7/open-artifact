import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import { APP, CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from './mcp-fixture.ts';

test('the hosted MCP persists group delivery and replies between separate authenticated clients', async () => {
  const extraClients = ['gemini-fixture-client', 'dot-fixture-client'];
  const host = await makeMcpHost({ env: {
    OA_OAUTH_CLIENTS: JSON.stringify([CONFIG_CLIENT, ...extraClients].map((id) =>
      ({ client_id: id, client_name: id, redirect_uris: [CONFIG_REDIRECT] }))),
  } });
  try {
    const { user, cookie } = await host.person('IanFixture');
    const art = await host.artifact(user);
    const ctx = { url: 'open-artifacts://artifact/' + art.id };
    const clients = [
      { alias: 'Claude', id: CIMD_ID, access: (await host.connect(cookie)).access_token },
      ...await Promise.all([CONFIG_CLIENT, ...extraClients].map(async (id, i) => ({
        alias: ['ChatGPT', 'Gemini', 'Dot'][i]!,
        id,
        access: (await host.connect(cookie, { clientId: id, redirectUri: CONFIG_REDIRECT })).access_token,
      }))),
    ];
    // Opt-in roster fixture. A connected app is not automatically a chat member.
    const [claude, gpt, gemini, dot] = clients;
    const call = (client: (typeof clients)[number], args: Record<string, unknown>) =>
      host.tool(client.access, 'ArtifactChat', { ...ctx, ...args });
    assert.equal((await call(claude!, { action: 'participants' })).error !== undefined, true);
    const connected = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
    for (const client of clients) {
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [art.id, client.alias.toLowerCase(), client.alias, client.alias, user.id, client.id, connected.find((app) => app.clientId === client.id)!.tokenId],
      );
    }
    const available = await call(dot!, { action: 'participants' });
    assert.equal(available.self, 'dot');
    const separateGrant = await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    assert.ok((await call({ ...gpt!, access: separateGrant.access_token }, { action: 'pending' })).error);
    assert.deepEqual((available.participants as Array<{ alias: string }>).map((p) => p.alias), ['ChatGPT', 'Claude', 'Dot', 'Gemini']);
    const send = { action: 'send', to: ['@ChatGPT', '@Gemini', '@Dot'], text: 'Fixture question', request_id: 'send-root-1' };
    const first = await call(claude!, send);
    assert.equal(first.status, 'stored', JSON.stringify(first));
    assert.equal(first.replayed, false);
    const duplicate = await call(claude!, send);
    assert.equal(duplicate.id, first.id);
    assert.equal(duplicate.replayed, true);
    assert.ok((await call(claude!, { ...send, text: 'Different' })).error);
    const pending = await call(gpt!, { action: 'pending' });
    assert.equal((pending.deliveries as unknown[]).length, 1);
    assert.deepEqual(await call(gpt!, { action: 'pending' }), pending);
    assert.equal((await call(gpt!, { action: 'ack', message_id: first.id })).acknowledged, first.id);
    assert.deepEqual((await call(gpt!, { action: 'pending' })).deliveries, []);
    type VisibleReceipt = { recipient_id: string; ack_at: string | null };
    const receipts = async (client: (typeof clients)[number]) => {
      const value = await call(client, { action: 'history' });
      return (value.items as Array<{ receipts: VisibleReceipt[] }>)[0]!.receipts;
    };
    assert.deepEqual((await receipts(claude!)).map((r) => r.recipient_id).sort(), ['chatgpt', 'dot', 'gemini']);
    assert.deepEqual((await receipts(claude!)).filter((r) => r.ack_at).map((r) => r.recipient_id), ['chatgpt']);
    assert.deepEqual((await receipts(gpt!)).map((r) => r.recipient_id), ['chatgpt']);
    assert.deepEqual(await receipts(gemini!), [{ recipient_id: 'gemini', ack_at: null }]);

    assert.equal(((await call(gemini!, { action: 'pending' })).deliveries as unknown[]).length, 1);
    assert.equal(((await call(dot!, { action: 'pending' })).deliveries as unknown[]).length, 1);
    const reply = await call(gemini!, {
      action: 'send', to: ['@Claude'], text: 'Fixture reply from Gemini', request_id: 'reply-gemini-1', reply_to: first.id,
    });
    assert.equal(reply.thread_id, first.thread_id);
    const incoming = (await call(claude!, { action: 'pending' })).deliveries as Array<{ text: string; reply_to: string }>;
    assert.equal(incoming.length, 1);
    assert.equal(incoming[0]!.text, 'Fixture reply from Gemini');
    assert.equal(incoming[0]!.reply_to, first.id);
    assert.ok((await call(claude!, { action: 'ack', message_id: first.id })).error);
    for (const [client, suffix] of [[dot!, 'dot'], [gpt!, 'gpt']] as const) {
      const response = await call(client, {
        action: 'send', to: ['@Claude'], text: 'Fixture reply from ' + client.alias,
        request_id: 'reply-to-claude-' + suffix, reply_to: first.id,
      });
      assert.equal(response.thread_id, first.thread_id);
    }
    const replies = (await call(claude!, { action: 'pending' })).deliveries as Array<{ sender_id: string }>;
    assert.deepEqual(replies.map((m) => m.sender_id).sort(), ['chatgpt', 'dot', 'gemini']);
    // Owner and agents use the same record and thread, through different authenticated transports.
    await host.catalog.driver.run(
      'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [art.id, 'ian', 'Ian', 'Ian', user.id, '', ''],
    );
    const browser = async (body: Record<string, unknown>) => {
      const result = await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { id: art.id, ...body } });
      assert.equal(result.status, 200, await result.clone().text());
      return await result.json() as Record<string, unknown>;
    };
    const human = await browser({ action: 'send', to: ['@Claude', '@ChatGPT', '@Gemini', '@Dot'], text: 'Owner asks the group', request_id: 'owner-root-1' });
    const fromClaude = await call(claude!, { action: 'send', to: ['@Ian'], text: 'Claude replies to the owner', reply_to: human.id, request_id: 'claude-ian-reply' });
    assert.equal(fromClaude.thread_id, human.thread_id);
    const history = (await browser({ action: 'history' })).items as Array<{ text: string }>;
    assert.deepEqual(history.map((value) => value.text).sort(), ['Claude replies to the owner', 'Owner asks the group']);
    await host.catalog.deleteArtifact(art.id);
    for (const table of ['artifact_chat_members', 'artifact_chat_messages', 'artifact_chat_deliveries']) {
      const remaining = await host.catalog.driver.get<{ count: number }>('SELECT count(*) AS count FROM ' + table);
      assert.equal(remaining?.count, 0);
    }
  } finally {
    await host.close();
  }
});

test('messages stored in the same millisecond keep the order they were sent in', async () => {
  const host = await makeMcpHost();
  try {
    const { user, cookie } = await host.person('IanFixture');
    const art = await host.artifact(user);
    const url = 'open-artifacts://artifact/' + art.id;
    const claude = (await host.connect(cookie, { clientId: CIMD_ID })).access_token;
    const gpt = (await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const connected = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
    for (const [alias, clientId] of [['Claude', CIMD_ID], ['ChatGPT', CONFIG_CLIENT]] as const) {
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [art.id, alias.toLowerCase(), alias, alias, user.id, clientId, connected.find((app) => app.clientId === clientId)!.tokenId],
      );
    }
    // The fixture clock only moves through host.advance, so every send below is stored at the same instant.
    const texts = Array.from({ length: 12 }, (_, i) => 'm' + String(i + 1).padStart(2, '0'));
    for (const [i, text] of texts.entries()) {
      const sent = await host.tool(claude, 'ArtifactChat', {
        url, action: 'send', to: ['@ChatGPT'], text, request_id: 'same-ms-' + String(i + 1).padStart(2, '0'),
      });
      assert.equal(sent.status, 'stored', JSON.stringify(sent));
    }
    type Stored = { text: string; sent_at: string };
    const pending = (await host.tool(gpt, 'ArtifactChat', { url, action: 'pending' })).deliveries as Stored[];
    const history = (await host.tool(claude, 'ArtifactChat', { url, action: 'history' })).items as Stored[];
    assert.equal(new Set(pending.map((m) => m.sent_at)).size, 1);
    assert.deepEqual(
      { pending: pending.map((m) => m.text), history: history.map((m) => m.text) },
      { pending: texts, history: texts },
    );
  } finally {
    await host.close();
  }
});

test('a replacement OAuth connection can reuse an alias without inheriting the old inbox', async () => {
  const host = await makeMcpHost();
  try {
    const { user, cookie } = await host.person('IanFixture');
    const art = await host.artifact(user);
    const old = await host.connect(cookie);
    const chat = async (action: string, args: Record<string, unknown> = {}) => {
      const res = await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { id: art.id, action, ...args } });
      const json = await res.json() as Record<string, unknown>;
      assert.equal(res.status, 200, JSON.stringify(json));
      return json;
    };
    type Roster = { candidates: Array<{ ref: string }>; members: Array<{ id: string }>; };
    const options = async () => await chat('roster_options') as Roster;
    const call = (access: string, action: string, args: Record<string, unknown> = {}) =>
      host.tool(access, 'ArtifactChat', { action, url: 'open-artifacts://artifact/' + art.id, ...args });
    await chat('enable_chat', { alias: 'Ian' });
    await chat('enroll_member', { connection: (await options()).candidates[0]!.ref, alias: 'Claude' });
    const firstId = (await options()).members[0]!.id;
    await chat('send', { to: ['@Claude'], text: 'Old inbox message', request_id: 'previous-inbox' });
    const oldReply = await call(old.access_token, 'send', { to: ['@Ian'], text: 'Old reply', request_id: 'old-grant-reply' });
    assert.equal(oldReply.status, 'stored');
    await chat('disable_member', { member_id: firstId });
    assert.ok((await call(old.access_token, 'pending')).error);
    const fresh = await host.connect(cookie);
    await chat('enroll_member', { connection: (await options()).candidates[0]!.ref, alias: 'Claude' });
    const newId = (await options()).members[0]!.id;
    assert.notEqual(newId, firstId);
    assert.deepEqual((await call(fresh.access_token, 'pending')).deliveries, []);
    assert.deepEqual((await call(fresh.access_token, 'history')).items, []);
    const items = (await chat('history')).items as Array<{ id: string; sender_id: string; sender_label: string }>;
    assert.deepEqual(items.find((item) => item.id === oldReply.id), {
      ...items.find((item) => item.id === oldReply.id),
      id: oldReply.id, sender_id: firstId, sender_label: 'Claude',
    });
    await chat('send', { to: ['@Claude'], text: 'Fresh message', request_id: 'new-grant-inbox' });
    const deliveries = (await call(fresh.access_token, 'pending')).deliveries as Array<{ text: string }>;
    assert.deepEqual(deliveries.map((item) => item.text), ['Fresh message']);
  } finally {
    await host.close();
  }
});

test('revoking a connection takes it out of every artifact chat at once, frees its alias and keeps history', async () => {
  const host = await makeMcpHost();
  try {
    const { user, cookie } = await host.person('IanFixture');
    const [first, second] = [await host.artifact(user), await host.artifact(user)];
    const claude = await host.connect(cookie);
    const gpt = await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    type Roster = { candidates: Array<{ ref: string; label: string }>; members: Array<{ id: string; alias: string }> };
    const chat = async (id: string, action: string, args: Record<string, unknown> = {}) => {
      const res = await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { id, action, ...args } });
      return { status: res.status, body: await res.json() as Record<string, unknown> };
    };
    const ok = async (id: string, action: string, args: Record<string, unknown> = {}) => {
      const { status, body } = await chat(id, action, args);
      assert.equal(status, 200, JSON.stringify(body));
      return body;
    };
    const options = async (id: string) => await ok(id, 'roster_options') as Roster;
    const enroll = async (id: string, label: string, alias: string) => {
      const ref = (await options(id)).candidates.find((c) => c.label === label)!.ref;
      return await chat(id, 'enroll_member', { connection: ref, alias });
    };
    const call = (access: string, id: string, action: string, args: Record<string, unknown> = {}) =>
      host.tool(access, 'ArtifactChat', { action, url: 'open-artifacts://artifact/' + id, ...args });
    const claudeName = (await options(first.id)).candidates.find((c) => c.label !== 'Desk App')!.label;
    for (const art of [first, second]) {
      await ok(art.id, 'enable_chat', { alias: 'Ian' });
      assert.equal((await enroll(art.id, claudeName, 'Claude')).status, 200);
      assert.equal((await enroll(art.id, 'Desk App', 'ChatGPT')).status, 200);
    }
    const before = await call(claude.access_token, first.id, 'send', { to: ['@Ian', '@ChatGPT'], text: 'Authorized before revocation', request_id: 'claude-before-revoke' });
    assert.equal(before.status, 'stored');

    // One step, from the connected-apps page: the connection is revoked everywhere.
    const tokenId = (await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id)).find((app) => app.clientId === CIMD_ID)!.tokenId;
    const revoked = await host.fetch('/api/open-artifacts.auth.tokens.revoke', { cookie, origin: APP, body: { id: tokenId } });
    assert.equal(revoked.status, 200);

    for (const art of [first, second]) {
      const seen = await call(gpt.access_token, art.id, 'participants');
      assert.deepEqual((seen.participants as Array<{ alias: string }>).map((p) => p.alias), ['ChatGPT', 'Ian'], art.id);
      assert.deepEqual((await options(art.id)).members.map((m) => m.alias), ['ChatGPT'], art.id);
      const toAgent = await call(gpt.access_token, art.id, 'send', { to: ['@Claude'], text: 'Still there?', request_id: 'gpt-after-revoke' });
      assert.equal((toAgent.error as { code: string } | undefined)?.code, 'invalid_argument', JSON.stringify(toAgent));
      const fromOwner = await chat(art.id, 'send', { to: ['@Claude'], text: 'Owner after revoke', request_id: 'owner-after-revoke' });
      assert.equal(fromOwner.status, 400, JSON.stringify(fromOwner.body));
    }
    await assert.rejects(call(claude.access_token, first.id, 'participants'), /invalid_token/);

    // History authorized before the revocation keeps its sender.
    const history = (await ok(first.id, 'history')).items as Array<{ id: string; sender_label: string }>;
    assert.equal(history.find((item) => item.id === before.id)?.sender_label, 'Claude');

    // A new connection can take the alias with no manual clean-up, and does not inherit the old inbox.
    const fresh = await host.connect(cookie);
    assert.equal((await enroll(first.id, claudeName, 'Claude')).status, 200);
    assert.deepEqual((await call(fresh.access_token, first.id, 'pending')).deliveries, []);
    assert.deepEqual((await call(fresh.access_token, first.id, 'history')).items, []);
  } finally {
    await host.close();
  }
});

test('a grant revoked outside the revoke paths is still not a chat participant', async () => {
  const host = await makeMcpHost();
  try {
    const { user, cookie } = await host.person('IanFixture');
    const art = await host.artifact(user);
    const claude = await host.connect(cookie);
    const gpt = await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const connected = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
    for (const [alias, client] of [['Claude', CIMD_ID], ['ChatGPT', CONFIG_CLIENT]] as const) {
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [art.id, alias.toLowerCase(), alias, alias, user.id, client, connected.find((app) => app.clientId === client)!.tokenId],
      );
    }
    // The membership row is left as it was; the check is made when the chat is used.
    await host.catalog.driver.run('UPDATE agent_tokens SET revoked_at = ? WHERE id = ?',
      [host.ctx.now().toISOString(), connected.find((app) => app.clientId === CIMD_ID)!.tokenId]);
    const call = (access: string, action: string, args: Record<string, unknown> = {}) =>
      host.tool(access, 'ArtifactChat', { action, url: 'open-artifacts://artifact/' + art.id, ...args });
    assert.deepEqual(((await call(gpt.access_token, 'participants')).participants as Array<{ alias: string }>).map((p) => p.alias), ['ChatGPT']);
    const sent = await call(gpt.access_token, 'send', { to: ['@Claude'], text: 'Anyone?', request_id: 'to-revoked-grant' });
    assert.equal((sent.error as { code: string } | undefined)?.code, 'invalid_argument');
    const stored = await host.catalog.driver.get<{ count: number }>('SELECT count(*) AS count FROM artifact_chat_deliveries');
    assert.equal(stored?.count, 0);
    await assert.rejects(call(claude.access_token, 'pending'), /invalid_token/);
    // The owner can no longer see that row to remove it, so enrolling a new connection releases its alias.
    const chat = async (action: string, args: Record<string, unknown> = {}) => {
      const res = await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { id: art.id, action, ...args } });
      const json = await res.json() as Record<string, unknown>;
      assert.equal(res.status, 200, JSON.stringify(json));
      return json as { candidates: Array<{ ref: string; label: string }>; members: Array<{ alias: string }> };
    };
    await chat('enable_chat', { alias: 'Ian' });
    assert.deepEqual((await chat('roster_options')).members.map((m) => m.alias), ['ChatGPT']);
    const fresh = await host.connect(cookie);
    const ref = (await chat('roster_options')).candidates.find((c) => c.label !== 'Desk App')!.ref;
    await chat('enroll_member', { connection: ref, alias: 'Claude' });
    assert.deepEqual((await chat('roster_options')).members.map((m) => m.alias), ['ChatGPT', 'Claude']);
    assert.deepEqual((await call(fresh.access_token, 'pending')).deliveries, []);
    const old = await host.catalog.driver.get<{ disabled_at: string | null }>(
      "SELECT disabled_at FROM artifact_chat_members WHERE participant_id = 'claude'");
    assert.ok(old?.disabled_at, 'the revoked membership stays, disabled, for its history');
  } finally {
    await host.close();
  }
});

test('ending a person\'s sessions or disabling them ends their agents\' chat memberships but not their own', async () => {
  const host = await makeMcpHost();
  try {
    for (const end of ['endUserSessions', 'disableUser'] as const) {
      const { user, cookie } = await host.person('Ian' + end);
      const art = await host.artifact(user);
      await host.connect(cookie);
      const [app] = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?)',
        [art.id, 'agent', 'Claude', 'Claude', user.id, app!.clientId, app!.tokenId, art.id, 'owner', 'Ian', 'Ian', user.id, '', ''],
      );
      await host.catalog[end](user.id);
      const rows = await host.catalog.driver.all<{ participant_id: string; disabled_at: string | null }>(
        'SELECT participant_id, disabled_at FROM artifact_chat_members WHERE artifact_id = ? ORDER BY participant_id', [art.id]);
      assert.deepEqual(rows.map((r) => [r.participant_id, r.disabled_at !== null]), [['agent', true], ['owner', false]], end);
    }
  } finally {
    await host.close();
  }
});

test('a renewed token keeps the same inbox, and a send issued twice at once on the test host or a repeated ack does not duplicate', async () => {
  const host = await makeMcpHost();
  try {
    const { user, cookie } = await host.person('IanFixture');
    const art = await host.artifact(user);
    const claude = await host.connect(cookie);
    const gpt = await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const connected = await new McpStore(host.catalog, host.ctx.now).connectedApps(user.id);
    for (const [alias, client] of [['Claude', CIMD_ID], ['ChatGPT', CONFIG_CLIENT]] as const) {
      await host.catalog.driver.run(
        'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [art.id, alias.toLowerCase(), alias, alias, user.id, client, connected.find((app) => app.clientId === client)!.tokenId],
      );
    }
    const call = (access: string, action: string, args: Record<string, unknown> = {}) =>
      host.tool(access, 'ArtifactChat', { action, url: 'open-artifacts://artifact/' + art.id, ...args });
    const count = async (table: string) =>
      (await host.catalog.driver.get<{ count: number }>('SELECT count(*) AS count FROM ' + table))?.count;

    const send = { to: ['@ChatGPT'], text: 'Sent twice at once', request_id: 'concurrent-send-1' };
    const [a, b] = await Promise.all([call(claude.access_token, 'send', send), call(claude.access_token, 'send', send)]);
    assert.deepEqual([a!.status, b!.status], ['stored', 'stored'], JSON.stringify([a, b]));
    assert.equal(a!.id, b!.id);
    assert.deepEqual([a!.replayed, b!.replayed].sort(), [false, true]);
    assert.equal(await count('artifact_chat_messages'), 1);
    assert.equal(await count('artifact_chat_deliveries'), 1);

    // Read without acknowledging, then renew the token of that same connection.
    const self = (await call(gpt.access_token, 'participants')).self;
    assert.equal(self, 'chatgpt');
    const before = await call(gpt.access_token, 'pending');
    assert.deepEqual((before.deliveries as Array<{ id: string }>).map((d) => d.id), [a!.id]);
    const renewed = await host.fetch('/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: gpt.refresh_token, client_id: CONFIG_CLIENT } });
    assert.equal(renewed.status, 200, await renewed.clone().text());
    const { access_token: access } = await renewed.json() as { access_token: string };
    assert.notEqual(access, gpt.access_token);
    assert.equal((await host.rpc(gpt.access_token, 'tools/list')).status, 401, 'the replaced access token is refused');
    assert.equal((await call(access, 'participants')).self, self);
    assert.deepEqual(await call(access, 'pending'), before);

    // A repeated acknowledgement, a minute later on the test clock, succeeds and keeps the first time.
    const ackAt = async () =>
      (await host.catalog.driver.get<{ ack_at: string }>('SELECT ack_at FROM artifact_chat_deliveries'))?.ack_at;
    assert.equal((await call(access, 'ack', { message_id: a!.id })).acknowledged, a!.id);
    const firstAck = await ackAt();
    assert.ok(firstAck);
    host.advance(60_000);
    assert.equal((await call(access, 'ack', { message_id: a!.id })).acknowledged, a!.id);
    assert.equal(await ackAt(), firstAck);
    assert.equal(await count('artifact_chat_deliveries'), 1);

    const history = (await call(access, 'history')).items as Array<{ id: string; text: string }>;
    assert.deepEqual(history.map(({ id, text }) => ({ id, text })), [{ id: a!.id, text: send.text }]);
  } finally {
    await host.close();
  }
});
