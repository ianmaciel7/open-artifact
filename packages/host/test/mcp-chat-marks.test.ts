/** Reactions, edits and deletion of directed chat messages. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatEmoji } from '../src/core/mcp/chat-marks.ts';
import { APP, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from './mcp-fixture.ts';

test('a reaction is one emoji, never text', () => {
  for (const ok of ['👍', '❤️', '🇧🇷', '👍🏽', '👨‍👩‍👧']) assert.equal(chatEmoji(ok), ok);
  for (const bad of ['', 'ok', '👍 sim', ':+1:', '<b>', 5, '1']) assert.throws(() => chatEmoji(bad));
});

test('participants react to what they see; only the sender edits and deletes', async () => {
  const host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([
    { client_id: CONFIG_CLIENT, client_name: 'Claude', redirect_uris: [CONFIG_REDIRECT] },
    { client_id: 'dot-fixture-client', client_name: 'Dot', redirect_uris: [CONFIG_REDIRECT] },
  ]) } });
  try {
    const { user, cookie } = await host.person('Ian');
    const artifact = await host.artifact(user);
    const claude = (await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const dot = (await host.connect(cookie, { clientId: 'dot-fixture-client', redirectUri: CONFIG_REDIRECT })).access_token;
    const call = (token: string, args: Record<string, unknown>) => host.tool(token, 'ArtifactChat', { ...args, url: 'open-artifacts://artifact/' + artifact.id }) as Promise<any>;
    const post = (body: Record<string, unknown>) => host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { ...body, id: artifact.id } });
    const api = async (body: Record<string, unknown>) => (await post(body)).json() as Promise<any>;
    await api({ action: 'enable_chat', alias: 'Ian', connection: '' });
    for (const c of (await api({ action: 'roster_options' })).candidates) await api({ action: 'enroll_member', connection: c.ref, alias: c.label });
    const people = (await api({ action: 'participants' }));
    const idOf = (alias: string) => people.participants.find((p: any) => p.alias === alias).id;

    const sent = await api({ action: 'send', to: ['Claude'], text: 'Primeira versão', request_id: 'marks-send-0001' });
    const item = async () => (await api({ action: 'history' })).items.find((m: any) => m.id === sent.id);

    // Reactions: the sender and the recipient, not an outsider; twice is once; remove takes it away.
    assert.equal((await call(claude, { action: 'react', message_id: sent.id, emoji: '👍' })).reacted, true);
    await call(claude, { action: 'react', message_id: sent.id, emoji: '👍' });
    await api({ action: 'react', message_id: sent.id, emoji: '👍' });
    await api({ action: 'react', message_id: sent.id, emoji: '🎉' });
    assert.ok((await call(dot, { action: 'react', message_id: sent.id, emoji: '👍' })).error, 'not in this message');
    assert.equal((await post({ action: 'react', message_id: sent.id, emoji: 'ok' })).status, 400);
    assert.deepEqual((await item()).reactions, [{ emoji: '👍', by: [idOf('Claude'), idOf('Ian')] }, { emoji: '🎉', by: [idOf('Ian')] }]);
    await api({ action: 'react', message_id: sent.id, emoji: '🎉', remove: true });
    assert.deepEqual((await item()).reactions.map((r: any) => r.emoji), ['👍']);
    assert.deepEqual((await call(claude, { action: 'pending' })).deliveries[0].reactions.length, 1);

    // Pin: anyone in the message, not an outsider; unpin by anyone in it; pinning twice keeps the first pinner.
    assert.equal((await call(claude, { action: 'pin', message_id: sent.id })).pinned, true);
    await api({ action: 'pin', message_id: sent.id });
    assert.ok((await call(dot, { action: 'pin', message_id: sent.id })).error);
    assert.equal((await item()).pinned_by, idOf('Claude'));
    assert.ok((await item()).pinned_at);
    await api({ action: 'pin', message_id: sent.id, remove: true });
    assert.equal((await item()).pinned_at, undefined);
    await api({ action: 'pin', message_id: sent.id });

    // Edit: the sender only; recipients read the new words and when they changed.
    assert.ok((await call(claude, { action: 'edit', message_id: sent.id, text: 'Não é minha' })).error);
    const edited = await api({ action: 'edit', message_id: sent.id, text: 'Segunda versão' });
    assert.ok(edited.edited_at);
    const pending = (await call(claude, { action: 'pending' })).deliveries[0];
    assert.equal(pending.text, 'Segunda versão');
    assert.equal(pending.edited_at, edited.edited_at);
    assert.equal((await post({ action: 'edit', message_id: sent.id, text: '   ' })).status, 400);
    // A retry of the original send still finds its message.
    assert.equal((await api({ action: 'send', to: ['Claude'], text: 'Primeira versão', request_id: 'marks-send-0001' })).id, sent.id);

    // Delete: the sender only; the words and reactions go, the place stays; then no edit and no reaction.
    assert.ok((await call(claude, { action: 'delete', message_id: sent.id })).error);
    const gone = await api({ action: 'delete', message_id: sent.id });
    assert.equal((await api({ action: 'delete', message_id: sent.id })).deleted_at, gone.deleted_at);
    const after = await item();
    assert.equal(after.text, '');
    assert.equal(after.deleted_at, gone.deleted_at);
    assert.equal(after.reactions, undefined);
    assert.equal(after.pinned_at, undefined, 'a deleted message is unpinned');
    assert.equal((await post({ action: 'pin', message_id: sent.id })).status, 400);
    assert.equal((await post({ action: 'edit', message_id: sent.id, text: 'De volta' })).status, 400);
    assert.equal((await post({ action: 'react', message_id: sent.id, emoji: '👍' })).status, 400);

    // An agent edits and deletes its own.
    const reply = await call(claude, { action: 'send', to: ['Ian'], text: 'Resposta', request_id: 'marks-reply-001' });
    assert.ok((await call(claude, { action: 'edit', message_id: reply.id, text: 'Resposta corrigida' })).edited_at);
    assert.equal((await post({ action: 'delete', message_id: reply.id })).status, 403);
    assert.ok((await call(claude, { action: 'delete', message_id: reply.id })).deleted_at);
  } finally { await host.close(); }
});

test('edit, react and pin never race past a concurrent delete or exceed 20-item caps', async () => {
  const { CHAT_PINS_PER_ARTIFACT, CHAT_REACTIONS_PER_MESSAGE, deleteChatMessage, editChatMessage, pinChatMessage, reactToChatMessage } = await import('../src/core/mcp/chat-marks.ts');
  const host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([{ client_id: CONFIG_CLIENT, client_name: 'Claude', redirect_uris: [CONFIG_REDIRECT] }]) } });
  try {
    const { user, cookie } = await host.person('Ian');
    const artifact = await host.artifact(user);
    await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const api = async (body: Record<string, unknown>) => (await host.fetch('/api/open-artifacts.artifacts.chat', { cookie, origin: APP, body: { ...body, id: artifact.id } })).json() as Promise<any>;
    await api({ action: 'enable_chat', alias: 'Ian', connection: '' });
    for (const c of (await api({ action: 'roster_options' })).candidates) await api({ action: 'enroll_member', connection: c.ref, alias: c.label });
    const self = (await api({ action: 'participants' })).self as string;
    const real = host.catalog.driver;
    const now = () => host.ctx.now();

    // Edit racing after delete must neither resurrect text nor set edited_at.
    const m1 = await api({ action: 'send', to: ['Claude'], text: 'original', request_id: 'race-edit-00001' });
    let deletedBeforeEdit = false;
    const editRaceDriver = {
      ...real,
      get: real.get.bind(real),
      all: real.all.bind(real),
      run: real.run.bind(real),
      async batch(statements: Array<{ sql: string; params?: any[] }>) {
        if (!deletedBeforeEdit) {
          deletedBeforeEdit = true;
          await deleteChatMessage(real, artifact.id, self, { message_id: m1.id }, now);
        }
        return real.batch(statements);
      },
    };
    await assert.rejects(
      () => editChatMessage(editRaceDriver, artifact.id, self, { message_id: m1.id, text: 'resurrected' }, now),
      (err: any) => err.status === 400 && /deleted/.test(err.message),
    );
    const afterEdit = await real.get<{ text: string; edited_at: string | null; deleted_at: string | null }>(
      'SELECT m.text, k.edited_at, k.deleted_at FROM artifact_chat_messages m LEFT JOIN artifact_chat_marks k ON k.message_id = m.id WHERE m.id = ?', [m1.id]);
    assert.equal(afterEdit?.text, '');
    assert.equal(afterEdit?.edited_at, null);
    assert.ok(afterEdit?.deleted_at);

    // React racing after delete must not store a reaction.
    const m2 = await api({ action: 'send', to: ['Claude'], text: 'para reagir', request_id: 'race-react-0001' });
    let deletedBeforeReact = false;
    const reactRaceDriver = {
      ...real,
      get: real.get.bind(real),
      all: real.all.bind(real),
      batch: real.batch.bind(real),
      async run(sql: string, params?: any[]) {
        if (!deletedBeforeReact && sql.includes('INSERT INTO artifact_chat_reactions')) {
          deletedBeforeReact = true;
          await deleteChatMessage(real, artifact.id, self, { message_id: m2.id }, now);
        }
        return real.run(sql, params);
      },
    };
    await assert.rejects(
      () => reactToChatMessage(reactRaceDriver, artifact.id, self, { message_id: m2.id, emoji: '👍' }, now),
      (err: any) => err.status === 400 && /deleted/.test(err.message),
    );
    assert.deepEqual(await real.all('SELECT * FROM artifact_chat_reactions WHERE message_id = ?', [m2.id]), []);

    // Pin racing after delete must not pin.
    const m3 = await api({ action: 'send', to: ['Claude'], text: 'para fixar', request_id: 'race-pin-000001' });
    let deletedBeforePin = false;
    const pinRaceDriver = {
      ...real,
      get: real.get.bind(real),
      all: real.all.bind(real),
      batch: real.batch.bind(real),
      async run(sql: string, params?: any[]) {
        if (!deletedBeforePin && sql.includes('INSERT INTO artifact_chat_marks')) {
          deletedBeforePin = true;
          await deleteChatMessage(real, artifact.id, self, { message_id: m3.id }, now);
        }
        return real.run(sql, params);
      },
    };
    await assert.rejects(
      () => pinChatMessage(pinRaceDriver, artifact.id, self, { message_id: m3.id }, now),
      (err: any) => err.status === 400 && /deleted/.test(err.message),
    );
    const afterPin = await real.get<{ pinned_at: string | null }>('SELECT pinned_at FROM artifact_chat_marks WHERE message_id = ?', [m3.id]);
    assert.equal(afterPin?.pinned_at, null);

    // 20-reaction and 20-pin caps are enforced atomically in SQL.
    const emojis = ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '🙃', '😉', '😌', '😍', '🥰', '😘', '😗', '😙', '😚'];
    const m4 = await api({ action: 'send', to: ['Claude'], text: 'caps', request_id: 'race-caps-00001' });
    for (const emoji of emojis) await reactToChatMessage(real, artifact.id, self, { message_id: m4.id, emoji }, now);
    await assert.rejects(
      () => reactToChatMessage(real, artifact.id, self, { message_id: m4.id, emoji: '👍' }, now),
      (err: any) => err.status === 400,
    );
    const rxCount = await real.get<{ n: number }>('SELECT COUNT(DISTINCT emoji) AS n FROM artifact_chat_reactions WHERE message_id = ?', [m4.id]);
    assert.equal(rxCount?.n, CHAT_REACTIONS_PER_MESSAGE);

    for (let i = 0; i < CHAT_PINS_PER_ARTIFACT; i++) {
      const m = await api({ action: 'send', to: ['Claude'], text: `p${i}`, request_id: `pin-cap-00000${String(i).padStart(2, '0')}` });
      await pinChatMessage(real, artifact.id, self, { message_id: m.id }, now);
    }
    const extraPin = await api({ action: 'send', to: ['Claude'], text: 'extra', request_id: 'pin-cap-extra01' });
    await assert.rejects(
      () => pinChatMessage(real, artifact.id, self, { message_id: extraPin.id }, now),
      (err: any) => err.status === 400,
    );
    const pinCount = await real.get<{ n: number }>('SELECT COUNT(*) AS n FROM artifact_chat_marks k JOIN artifact_chat_messages m ON m.id = k.message_id WHERE m.artifact_id = ? AND k.pinned_at IS NOT NULL', [artifact.id]);
    assert.equal(pinCount?.n, CHAT_PINS_PER_ARTIFACT);
  } finally { await host.close(); }
});
