/**
 * Account conversations (#137, third slice): the roster's owner routes. The owner is always a participant, agents join
 * from the account's own OAuth grants (a real code flow here), and a send's `recipients` are checked against the roster.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import { APP, CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Answer = { status: number; body: Record<string, unknown> };
type Participant = { id: string; role: string; alias: string | null; label: string };
type Roster = { self: string; participants: Participant[]; candidates: Array<{ ref: string; label: string }> };

async function call(host: McpHost, route: string, cookie: string, body?: unknown, origin: string | null = APP): Promise<Answer> {
  const response = await host.fetch(`/api/open-artifacts.${route}`, { cookie, origin, ...(body === undefined ? { method: 'GET' } : { body }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function expect(answer: Answer, status: number, code?: string): Record<string, unknown> {
  assert.equal(answer.status, status, JSON.stringify(answer.body));
  if (code) assert.equal(answer.body.code, code);
  return answer.body;
}

test('the owner manages who takes part, and a send reaches only current participants', async () => {
  const host = await makeMcpHost();
  try {
    const ian = await host.person('Ian');
    const bob = await host.person('Bob');
    await host.connect(ian.cookie);
    await host.connect(ian.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const conversation = expect(await call(host, 'conversations.create', ian.cookie, { request_id: 'ian-roster-01', title: 'Team' }), 201).conversation as { id: string };
    const id = conversation.id;
    const roster = async (cookie = ian.cookie) => expect(await call(host, `conversation.participants?id=${id}`, cookie), 200) as Roster;

    const first = await roster();
    assert.equal(first.self, ian.user.id);
    assert.deepEqual(first.participants, [{ id: ian.user.id, role: 'owner', alias: null, label: 'Ian' }], 'the owner is always there, by user id');
    assert.equal(first.candidates.length, 2, 'both of the account’s connections may be enrolled');
    const desk = first.candidates.find((c) => c.label === 'Desk App')!;
    const other = first.candidates.find((c) => c !== desk)!;

    const added = expect(await call(host, 'conversations.participants.add', ian.cookie, { id, connection: desk.ref, alias: 'Desk' }), 201).participant as Participant;
    assert.deepEqual({ ...added, id: '' }, { id: '', role: 'agent', alias: 'Desk', label: 'Desk App' });
    expect(await call(host, 'conversations.participants.add', ian.cookie, { id, connection: desk.ref, alias: 'Again' }), 409, 'conflict');
    expect(await call(host, 'conversations.participants.add', ian.cookie, { id, connection: other.ref, alias: 'desk' }), 409, 'conflict');
    const claude = expect(await call(host, 'conversations.participants.add', ian.cookie, { id, connection: other.ref, alias: 'Claude' }), 201).participant as Participant;
    assert.deepEqual((await roster()).participants.map((p) => p.alias), [null, 'Claude', 'Desk']);

    const sent = expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-send', text: 'hi both', recipients: [added.id, claude.id, added.id] }), 201);
    const page = expect(await call(host, `conversation?id=${id}`, ian.cookie), 200) as { items: Array<{ id: string; receipts: Array<{ recipient_id: string; ack_at: null }> }> };
    assert.deepEqual(page.items.find((m) => m.id === sent.id)?.receipts.map((r) => r.recipient_id).sort(), [added.id, claude.id].sort());
    expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-none', text: 'note to self' }), 201);

    for (const recipients of [['acp_unknown'], [ian.user.id], [], 'Desk', ['@Desk']]) {
      expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-bad', text: 'x', recipients }), 400, 'invalid_argument');
    }
    expect(await call(host, 'conversations.participants.remove', ian.cookie, { id, participant_id: ian.user.id }), 400, 'invalid_argument');
    expect(await call(host, 'conversations.participants.remove', ian.cookie, { id }), 400, 'invalid_argument');

    // Bob reaches none of it; his own conversation is offered none of Ian's connections.
    expect(await call(host, `conversation.participants?id=${id}`, bob.cookie), 404, 'not_found');
    expect(await call(host, 'conversations.participants.add', bob.cookie, { id, connection: desk.ref, alias: 'Bob' }), 404, 'not_found');
    expect(await call(host, 'conversations.participants.remove', bob.cookie, { id, participant_id: added.id }), 404, 'not_found');
    expect(await call(host, 'conversations.send', bob.cookie, { id, request_id: 'bob-roster-send', text: 'x', recipients: [added.id] }), 404, 'not_found');
    const bobs = expect(await call(host, 'conversations.create', bob.cookie, { request_id: 'bob-roster-01' }), 201).conversation as { id: string };
    assert.deepEqual((expect(await call(host, `conversation.participants?id=${bobs.id}`, bob.cookie), 200) as Roster).candidates, []);
    expect(await call(host, 'conversations.participants.add', bob.cookie, { id: bobs.id, connection: desk.ref, alias: 'Desk' }), 400, 'invalid_argument');
    expect(await call(host, 'conversations.send', bob.cookie, { id: bobs.id, request_id: 'bob-roster-send', text: 'x', recipients: [added.id] }), 400, 'invalid_argument');

    // A signed-in browser of the same origin only.
    expect(await call(host, 'conversations.participants.add', ian.cookie, { id, connection: desk.ref, alias: 'Elsewhere' }, 'https://evil.example'), 403);
    const anonymous = await host.fetch(`/api/open-artifacts.conversation.participants?id=${id}`, { method: 'GET' });
    assert.equal(anonymous.status, 401);

    // A revoked connection is out at once; a removed one too, and it stays removed.
    const tokenId = (await new McpStore(host.catalog, host.ctx.now).connectedApps(ian.user.id)).find((app) => app.clientId === CIMD_ID)!.tokenId;
    assert.equal((await host.fetch('/api/open-artifacts.auth.tokens.revoke', { cookie: ian.cookie, origin: APP, body: { id: tokenId } })).status, 200);
    assert.deepEqual((await roster()).participants.map((p) => p.alias), [null, 'Desk']);
    expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-revoked', text: 'x', recipients: [claude.id] }), 400, 'invalid_argument');
    assert.deepEqual(expect(await call(host, 'conversations.participants.remove', ian.cookie, { id, participant_id: added.id }), 200), { removed: true });
    assert.deepEqual(expect(await call(host, 'conversations.participants.remove', ian.cookie, { id, participant_id: added.id }), 200), { removed: false });
    assert.deepEqual((await roster()).participants.map((p) => p.id), [ian.user.id]);
    expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-removed', text: 'x', recipients: [added.id] }), 400, 'invalid_argument');

    // A retry of a send stored while its recipients took part is still its replay; other content is a conflict.
    const again = expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-send', text: 'hi both', recipients: [added.id, claude.id, added.id] }), 200);
    assert.deepEqual({ id: again.id, replayed: again.replayed }, { id: sent.id, replayed: true });
    expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-send', text: 'hi both', recipients: [added.id] }), 409, 'conflict');
    expect(await call(host, 'conversations.send', ian.cookie, { id, request_id: 'ian-roster-send', text: 'hi both', recipients: 'Desk' }), 400, 'invalid_argument');
  } finally {
    await host.close();
  }
});
