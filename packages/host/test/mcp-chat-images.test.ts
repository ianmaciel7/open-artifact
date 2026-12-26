/** Images in the artifact chat: upload, send, who may read them, and the limits. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_IMAGE_MAX_BYTES, sniffChatImage } from '../src/core/mcp/chat-images.ts';
import { APP, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from './mcp-fixture.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

test('sniffing goes by the bytes', () => {
  assert.equal(sniffChatImage(PNG), 'image/png');
  assert.equal(sniffChatImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffChatImage(new TextEncoder().encode('GIF89a......')), 'image/gif');
  assert.equal(sniffChatImage(new TextEncoder().encode('RIFF0000WEBPVP8 ')), 'image/webp');
  assert.equal(sniffChatImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
});

test('an image is uploaded, sent with a message, and read only by the people of that message', async () => {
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
    const post = (body: Record<string, unknown>, query = '') => host.fetch('/api/open-artifacts.artifacts.chat' + query, { cookie, origin: APP, body: { ...body, id: artifact.id } });
    const api = async (body: Record<string, unknown>, query = '') => (await post(body, query)).json() as Promise<any>;
    await api({ action: 'enable_chat', alias: 'Ian', connection: '' });
    for (const c of (await api({ action: 'roster_options' })).candidates) await api({ action: 'enroll_member', connection: c.ref, alias: c.label });

    // The large body is accepted at its own address only, and only for an upload.
    const uploadQuery = `?upload=image&id=${encodeURIComponent(artifact.id)}`;
    assert.equal((await post({ action: 'upload_image', data: b64(PNG) })).status, 400);
    assert.equal((await post({ action: 'participants' }, uploadQuery)).status, 400);
    assert.equal((await post({ action: 'upload_image', data: b64(PNG) }, '?upload=image')).status, 400);
    assert.equal((await post({ action: 'upload_image', data: b64(PNG) }, '?upload=image&id=art_other')).status, 404);
    const up = await api({ action: 'upload_image', data: b64(PNG), width: 1, height: 1 }, uploadQuery);
    assert.equal(up.image.type, 'image/png');
    assert.equal(up.image.bytes, PNG.length);
    assert.match(up.image.id, /^chatimg_/);

    // Unsent: its uploader reads it, nobody else does, and nobody else can send it.
    assert.equal((await api({ action: 'image', image_id: up.image.id })).image.data, b64(PNG));
    assert.ok((await call(claude, { action: 'image', image_id: up.image.id })).error);
    assert.ok((await call(claude, { action: 'send', to: ['Ian'], text: 'x', request_id: 'steal-image-01', images: [up.image.id] })).error);

    // Sent to Claude only, with no words.
    const sent = await api({ action: 'send', to: ['Claude'], text: '', request_id: 'image-send-0001', images: [up.image.id] });
    assert.equal(sent.status, 'stored');
    const again = await api({ action: 'send', to: ['Claude'], text: '', request_id: 'image-send-0001', images: [up.image.id] });
    assert.equal(again.id, sent.id);
    assert.equal(again.replayed, true);
    // In a message, it cannot go in another one.
    assert.equal((await post({ action: 'send', to: ['Dot'], text: 'again', request_id: 'image-send-0002', images: [up.image.id] })).status, 400);

    const pending = (await call(claude, { action: 'pending' })).deliveries;
    assert.deepEqual(pending[0].images.map((i: any) => i.id), [up.image.id]);
    // An agent gets the picture as an MCP image block, not as base64 inside the JSON text.
    const seen = (await host.rpc(claude, 'tools/call', { name: 'ArtifactChat', arguments: { action: 'image', image_id: up.image.id, url: 'open-artifacts://artifact/' + artifact.id } })).body.result as any;
    assert.deepEqual(seen.content[1], { type: 'image', data: b64(PNG), mimeType: 'image/png' });
    assert.equal(JSON.parse(seen.content[0].text).image.id, up.image.id);
    assert.ok(!seen.content[0].text.includes(b64(PNG)));
    assert.ok((await call(dot, { action: 'image', image_id: up.image.id })).error, 'not a recipient');
    const history = (await api({ action: 'history' })).items;
    assert.equal(history.find((m: any) => m.id === sent.id).images[0].width, 1);

    // An agent uploads and sends too.
    const mine = await call(claude, { action: 'upload_image', data: b64(PNG) });
    const reply = await call(claude, { action: 'send', to: ['Ian'], text: 'Veja', request_id: 'image-reply-001', images: [mine.image.id], reply_to: sent.id });
    assert.equal(reply.status, 'stored');
    assert.equal((await api({ action: 'image', image_id: mine.image.id })).image.type, 'image/png');

    // Invalid base64 is 400, not an image is 400, too large is 413, too many in one message, and dropping an unsent one.
    assert.equal((await post({ action: 'upload_image', data: 'not-valid-base64!' }, uploadQuery)).status, 400);
    assert.equal((await post({ action: 'upload_image', data: '' }, uploadQuery)).status, 400);
    assert.equal((await post({ action: 'upload_image', data: b64(new TextEncoder().encode('<svg/>')) }, uploadQuery)).status, 400);
    const big = new Uint8Array(CHAT_IMAGE_MAX_BYTES + 1); big.set(PNG);
    assert.equal((await post({ action: 'upload_image', data: b64(big) }, uploadQuery)).status, 413);
    const spare = await api({ action: 'upload_image', data: b64(PNG) }, uploadQuery);
    assert.equal((await post({ action: 'send', to: ['Claude'], text: 'x', request_id: 'image-many-0001', images: Array(5).fill(spare.image.id) })).status, 400);
    assert.equal((await api({ action: 'drop_image', image_id: spare.image.id })).dropped, spare.image.id);
    assert.equal((await post({ action: 'image', image_id: spare.image.id })).status, 404);
  } finally { await host.close(); }
});

test('upload_image checks artifact role before reading the request body', async () => {
  const { artifactChatRoutes } = await import('../src/core/app/chat.ts');
  const { Router } = await import('../src/core/http.ts');
  const host = await makeMcpHost();
  try {
    const ian = await host.person('Ian');
    const vera = await host.person('Vera');
    const artifact = await host.artifact(ian.user);
    await host.catalog.upsertGrant({ artifactId: artifact.id, subjectKind: 'user', subject: vera.user.id, role: 'viewer', createdBy: ian.user.id });

    const router = new Router<typeof host.ctx & { access: typeof host.services.access }>();
    artifactChatRoutes(router);

    const spyRequest = (url: string, cookie: string) => {
      let read = false;
      const req = new Request(url, {
        method: 'POST',
        headers: { cookie, origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'upload_image', data: 'ignored' }),
      });
      for (const method of ['json', 'text', 'arrayBuffer', 'blob', 'bytes'] as const) {
        const orig = req[method].bind(req);
        Object.defineProperty(req, method, { value: () => { read = true; return orig(); } });
      }
      const body = req.body;
      if (body) {
        const origGetReader = body.getReader.bind(body);
        Object.defineProperty(body, 'getReader', { value: (...args: Parameters<typeof body.getReader>) => { read = true; return origGetReader(...args); } });
      }
      return { req, wasRead: () => read || req.bodyUsed };
    };

    const unauthorized = spyRequest(`${APP}/api/open-artifacts.artifacts.chat?upload=image&id=${encodeURIComponent(artifact.id)}`, vera.cookie);
    const res = await router.handle(unauthorized.req, { ...host.ctx, access: host.services.access });
    assert.equal(res.status, 404);
    assert.equal(unauthorized.wasRead(), false, 'body must not be read for unauthorized viewer');

    // Missing id in query string also refuses before reading the body.
    const missing = spyRequest(`${APP}/api/open-artifacts.artifacts.chat?upload=image`, ian.cookie);
    const missingRes = await router.handle(missing.req, { ...host.ctx, access: host.services.access });
    assert.equal(missingRes.status, 400);
    assert.equal(missing.wasRead(), false, 'body must not be read when id query param is missing');
  } finally { await host.close(); }
});

test('two concurrent sends naming the same image_id attach it to only one message', async () => {
  const { directedChat } = await import('../src/core/mcp/chat.ts');
  const host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([{ client_id: CONFIG_CLIENT, client_name: 'Claude', redirect_uris: [CONFIG_REDIRECT] }]) } });
  try {
    const { user, cookie } = await host.person('Ian');
    const artifact = await host.artifact(user);
    await host.connect(cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const post = (body: Record<string, unknown>, query = '') => host.fetch('/api/open-artifacts.artifacts.chat' + query, { cookie, origin: APP, body: { ...body, id: artifact.id } });
    const api = async (body: Record<string, unknown>, query = '') => (await post(body, query)).json() as Promise<any>;
    await api({ action: 'enable_chat', alias: 'Ian', connection: '' });
    for (const c of (await api({ action: 'roster_options' })).candidates) await api({ action: 'enroll_member', connection: c.ref, alias: c.label });
    const up = await api({ action: 'upload_image', data: b64(PNG) }, `?upload=image&id=${encodeURIComponent(artifact.id)}`);

    // Force the race: when the losing send reaches batch(), let the winning send commit first.
    const real = host.catalog.driver;
    let raced = false;
    const racingDriver = {
      ...real,
      get: real.get.bind(real),
      all: real.all.bind(real),
      run: real.run.bind(real),
      async batch(statements: Array<{ sql: string; params?: any[] }>) {
        if (!raced && statements.some((s) => s.sql.includes('INSERT INTO artifact_chat_messages'))) {
          raced = true;
          await directedChat(real, { kind: 'owner', userId: user.id }, artifact.id, {
            action: 'send', to: ['Claude'], text: '', request_id: 'race-winner-0001', images: [up.image.id],
          }, () => host.ctx.now());
        }
        return real.batch(statements);
      },
    };
    await assert.rejects(
      () => directedChat(racingDriver, { kind: 'owner', userId: user.id }, artifact.id, {
        action: 'send', to: ['Claude'], text: '', request_id: 'race-loser-00001', images: [up.image.id],
      }, () => host.ctx.now()),
      (err: any) => err.status === 400 && /unsent upload/.test(err.message),
    );
    const messages = await real.all<{ id: string; request_id: string }>('SELECT id, request_id FROM artifact_chat_messages WHERE artifact_id = ?', [artifact.id]);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.request_id, 'race-winner-0001');
    const attached = await real.get<{ message_id: string }>('SELECT message_id FROM artifact_chat_images WHERE id = ?', [up.image.id]);
    assert.equal(attached?.message_id, messages[0]!.id);
  } finally { await host.close(); }
});
