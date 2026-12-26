/** Who uses an artifact's chat from the browser: its owner, and signed-in people who may comment. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APP, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from './mcp-fixture.ts';

test('a person who may comment takes part in the chat; one who may only view, or has no access, does not', async () => {
  const host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([{ client_id: CONFIG_CLIENT, client_name: 'Claude', redirect_uris: [CONFIG_REDIRECT] }]) } });
  try {
    const ian = await host.person('Ian');
    const bia = await host.person('Bia Souza');
    const vera = await host.person('Vera');
    const zeca = await host.person('Zeca');
    const artifact = await host.artifact(ian.user);
    const claude = (await host.connect(ian.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const call = (token: string, args: Record<string, unknown>) => host.tool(token, 'ArtifactChat', { ...args, url: 'open-artifacts://artifact/' + artifact.id }) as Promise<any>;
    const post = (cookie: string, body: Record<string, unknown>, origin: string | null = APP) => host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin, body: { ...body, id: artifact.id } });
    const api = async (cookie: string, body: Record<string, unknown>) => (await post(cookie, body)).json() as Promise<any>;
    await host.catalog.upsertGrant({ artifactId: artifact.id, subjectKind: 'user', subject: bia.user.id, role: 'commenter', createdBy: ian.user.id });
    await host.catalog.upsertGrant({ artifactId: artifact.id, subjectKind: 'user', subject: vera.user.id, role: 'viewer', createdBy: ian.user.id });

    // Before the owner turns the chat on, nobody else is in it.
    assert.equal((await post(bia.cookie, { action: 'participants' })).status, 403);

    await api(ian.cookie, { action: 'enable_chat', alias: 'Ian', connection: '' });
    for (const c of (await api(ian.cookie, { action: 'roster_options' })).candidates) await api(ian.cookie, { action: 'enroll_member', connection: c.ref, alias: c.label });

    // A commenter joins under their own name and writes and reads like the owner.
    const mine = await api(bia.cookie, { action: 'participants' });
    const me = mine.participants.find((p: any) => p.id === mine.self);
    assert.equal(me.alias, 'Bia');
    assert.equal(me.label, 'Bia Souza');
    assert.equal(me.person, true);
    assert.equal(mine.participants.find((p: any) => p.alias === 'Claude').person, undefined);
    const sent = await api(bia.cookie, { action: 'send', to: ['Ian', 'Claude'], text: 'Posso revisar?', request_id: 'people-send-0001' });
    assert.equal(sent.status, 'stored');
    assert.equal((await api(ian.cookie, { action: 'history' })).items.find((m: any) => m.id === sent.id).sender_label, 'Bia Souza');
    assert.equal((await call(claude, { action: 'pending' })).deliveries[0].text, 'Posso revisar?');
    await call(claude, { action: 'send', to: ['Bia'], text: 'Pode.', request_id: 'people-reply-001', reply_to: sent.id });
    assert.equal((await api(bia.cookie, { action: 'history' })).items.at(-1).text, 'Pode.');
    assert.equal((await api(bia.cookie, { action: 'react', message_id: sent.id, emoji: '👍' })).reacted, true);
    // What was sent to others only stays out of their history.
    const aside = await api(ian.cookie, { action: 'send', to: ['Claude'], text: 'Só para o Claude', request_id: 'people-aside-001' });
    assert.ok(!(await api(bia.cookie, { action: 'history' })).items.some((m: any) => m.id === aside.id));
    assert.equal((await post(bia.cookie, { action: 'edit', message_id: aside.id, text: 'x' })).status, 404);

    // Only the owner manages who takes part.
    for (const action of ['roster_options', 'enable_chat', 'enroll_member', 'disable_member']) {
      assert.equal((await post(bia.cookie, { action, alias: 'X', member_id: mine.self })).status, 403, action);
    }
    // A viewer, a stranger, a request from elsewhere and one with no session get nothing, and no row.
    assert.equal((await post(vera.cookie, { action: 'participants' })).status, 404);
    assert.equal((await post(vera.cookie, { action: 'send', to: ['Ian'], text: 'oi', request_id: 'people-view-0001' })).status, 404);
    assert.equal((await post(zeca.cookie, { action: 'history' })).status, 404);
    assert.ok((await post(bia.cookie, { action: 'history' }, 'https://evil.example')).status >= 400);
    assert.equal((await post('', { action: 'history' })).status, 401);
    const roster = await api(ian.cookie, { action: 'roster_options' });
    assert.deepEqual(roster.members.filter((m: any) => m.person).map((m: any) => m.alias), ['Bia']);
    assert.equal(roster.enabled, true);

    // The owner removes a person; they do not come back by themselves. Losing access shuts the door at once.
    assert.equal((await api(ian.cookie, { action: 'disable_member', member_id: mine.self })).disabled, true);
    assert.equal((await post(bia.cookie, { action: 'participants' })).status, 403);
    assert.equal((await post(bia.cookie, { action: 'history' })).status, 403);
    // The owner cannot remove their own row.
    const own = (await api(ian.cookie, { action: 'participants' })).self;
    assert.equal((await api(ian.cookie, { action: 'disable_member', member_id: own })).disabled, false);
  } finally { await host.close(); }
});

test('two people with the same first name get different @aliases', async () => {
  const host = await makeMcpHost();
  try {
    const ian = await host.person('Ana');
    const ana2 = await host.person('Ana Lima');
    const artifact = await host.artifact(ian.user);
    const api = async (cookie: string, body: Record<string, unknown>) => (await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { ...body, id: artifact.id } })).json() as Promise<any>;
    await host.catalog.upsertGrant({ artifactId: artifact.id, subjectKind: 'user', subject: ana2.user.id, role: 'editor', createdBy: ian.user.id });
    await api(ian.cookie, { action: 'enable_chat', alias: 'Ana', connection: '' });
    const mine = await api(ana2.cookie, { action: 'participants' });
    assert.equal(mine.participants.find((p: any) => p.id === mine.self).alias, 'Ana2');
  } finally { await host.close(); }
});

test('alias numbering continues past 99 collisions', async () => {
  const host = await makeMcpHost();
  try {
    const ian = await host.person('Ana');
    const late = await host.person('Ana Nova');
    const artifact = await host.artifact(ian.user);
    const api = async (cookie: string, body: Record<string, unknown>) => (await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { ...body, id: artifact.id } })).json() as Promise<any>;
    await host.catalog.upsertGrant({ artifactId: artifact.id, subjectKind: 'user', subject: late.user.id, role: 'commenter', createdBy: ian.user.id });
    await api(ian.cookie, { action: 'enable_chat', alias: 'Ana', connection: '' });
    for (let n = 2; n <= 100; n++) {
      await host.catalog.driver.run(
        "INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, '', '')",
        [artifact.id, `chatmember_seed_${n}`, `Ana${n}`, `Ana ${n}`, `usr_seed_${n}`],
      );
    }
    const mine = await api(late.cookie, { action: 'participants' });
    assert.equal(mine.participants.find((p: any) => p.id === mine.self).alias, 'Ana101');
  } finally { await host.close(); }
});
