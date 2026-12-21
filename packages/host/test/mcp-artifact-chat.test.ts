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
