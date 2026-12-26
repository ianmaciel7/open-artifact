import { tempDir } from './helpers.ts';

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { CARD_URI, chatgptSecret, serveChatGpt } from '../src/chatgpt.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let server: Server;
let base: string;
const workspace = tempDir('open-artifacts-chatgpt-ws-');

before(async () => {
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: shellDir });
  const state = (await readDaemon()) as DaemonState;
  const secret = chatgptSecret();
  server = await serveChatGpt({ port: 0, workspace, secret, daemon: async () => state, log: () => undefined });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/${secret}`;
});

after(() => {
  server.close();
  daemon.close();
});

let id = 1;
async function rpc(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, url = base) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as { result?: Record<string, any>; error?: { message: string } } | null };
}

test('chatgpt: the secret is kept, and only its path answers', async () => {
  assert.equal(chatgptSecret(), chatgptSecret());
  assert.equal((await rpc('ping', {}, {}, base.replace(/[^/]+$/, 'wrong'))).status, 404);
  assert.equal((await rpc('ping', {}, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await rpc('ping', {}, { Origin: 'https://chatgpt.com' })).status, 200);
  assert.equal((await fetch(base)).status, 405);
});

test('chatgpt: initialize, the tools with ShowArtifact, and the card resource', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
  assert.ok(init.body?.result?.capabilities.resources);
  assert.match(String(init.body?.result?.instructions), /no file tools/);
  const tools = (await rpc('tools/list')).body?.result?.tools as Array<{ name: string; _meta?: Record<string, unknown> }>;
  assert.deepEqual(tools.map((t) => t.name), ['Artifact', 'ArtifactData', 'ArtifactComments', 'ShowArtifact']);
  assert.equal(tools.at(-1)?._meta?.['openai/outputTemplate'], CARD_URI);
  const card = (await rpc('resources/read', { uri: CARD_URI })).body?.result?.contents[0];
  assert.equal(card.mimeType, 'text/html;profile=mcp-app');
  assert.match(card.text, /sendFollowUpMessage/);
  // ChatGPT may still hold the tool metadata of a connector added before the rename: its card's older address.
  const older = 'ui://open-artifact/card.html';
  const oldCard = (await rpc('resources/read', { uri: older })).body?.result?.contents[0];
  assert.equal(oldCard.uri, older);
  assert.equal(oldCard.text, card.text);
  assert.match(String((await rpc('resources/read', { uri: 'ui://open-artifacts/other.html' })).body?.error?.message), /./);
});

test('chatgpt: publish with files, read, and ShowArtifact as harness chatgpt in the workspace', async () => {
  const call = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args })).body?.result as { content: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
  const made = JSON.parse((await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design', title: 'Web deck' })).content[0]!.text);
  const record = daemon.store.require(String(made.url).split('/').pop()!);
  assert.deepEqual(record.owner, { harness: 'chatgpt', session: null, workspace });
  await call('Artifact', { action: 'publish', url: made.url, files: { 'notes.txt': 'hi' } });
  assert.equal(JSON.parse((await call('Artifact', { action: 'read', url: made.url, path: 'notes.txt' })).content[0]!.text).content, 'hi');
  const shown = await call('ShowArtifact', { url: made.url });
  assert.equal(shown.structuredContent?.title, 'Web deck');
  assert.equal(shown.structuredContent?.type, 'design');
  assert.match(String(shown.structuredContent?.view_url), /\/a\/art_/);
});

test('ShowArtifact refuses false success before building a card, preserving valid document links', async () => {
  const url = 'open-artifacts://artifact/art_fixture';
  const view_url = 'https://fixture.example/a/art_fixture';
  const result = (data: unknown, extra: string[] = [], isError = false) => ({ result: { content: [{ type: 'text', text: JSON.stringify(data) }, ...extra.map((text) => ({ type: 'text', text }))], ...(isError ? { isError: true } : {}) } });
  const list = result({ artifacts: [{ url, title: 'Listed', type: 'design' }] }, ['list-note']);
  let openAnswer: unknown;
  let listAnswer: unknown;
  const calls: string[] = [];
  const fixture = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const action = String(request.params.arguments.action);
    calls.push(action);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...((action === 'open' ? openAnswer : listAnswer) as object) }));
  });
  await new Promise<void>((done) => fixture.listen(0, '127.0.0.1', done));
  const secret = 'synthetic-show-artifact';
  let connector: Server | undefined;
  try {
    connector = await serveChatGpt({ port: 0, workspace, secret, daemon: async () => ({ url: `http://127.0.0.1:${(fixture.address() as AddressInfo).port}`, token: 'synthetic' }) as DaemonState, log: () => undefined });
    const endpoint = `http://127.0.0.1:${(connector.address() as AddressInfo).port}/mcp/${secret}`;
    for (const [name, open, listed, good, expectedCalls] of [
      ['normal', result({ view_url, title: 'Open', type: 'design' }, ['open-note']), list, true, ['open', 'list']],
      ['document opened false', result({ view_url, opened: false, title: 'Doc', type: 'docs' }), result({ artifacts: [] }), true, ['open', 'list']],
      ['open isError', result({ view_url }, [], true), list, false, ['open']],
      ['open error object', result({ error: { message: 'denied' }, view_url }), list, false, ['open']],
      ['missing link', result({ opened: false }), list, false, ['open']],
      ['blank link', result({ view_url: ' ' }), list, false, ['open']],
      ['numeric link', result({ view_url: 5 }), list, false, ['open']],
      ['missing content', { result: { content: [] } }, list, false, ['open']],
      ['list isError', result({ view_url }), result({ artifacts: [] }, [], true), false, ['open', 'list']],
      ['list error object', result({ view_url }), result({ error: { message: 'denied' } }), false, ['open', 'list']],
      ['missing list', result({ view_url }), result({}), false, ['open', 'list']],
      ['empty list', result({ view_url, title: 'Fallback', type: 'docs' }), result({ artifacts: [] }), true, ['open', 'list']],
      ['RPC error', { error: { code: -32001, message: 'denied' } }, list, false, ['open']],
    ] as const) {
      openAnswer = open; listAnswer = listed; calls.length = 0;
      const response = await rpc('tools/call', { name: 'ShowArtifact', arguments: { url } }, {}, endpoint);
      assert.equal(response.status, 200, name);
      const shown = response.body?.result;
      assert.deepEqual(calls, expectedCalls, name);
      if (good) {
        assert.equal(shown?.isError, undefined, name);
        assert.equal(shown?.structuredContent?.view_url, view_url, name);
        if (name === 'normal') {
          assert.equal(shown?.structuredContent?.title, 'Listed');
          assert.deepEqual(shown?.content.slice(1).map((c: { text: string }) => c.text), ['open-note', 'list-note']);
        }
        if (name === 'document opened false') assert.equal(shown?.structuredContent?.title, 'Doc');
      } else {
        assert.equal(shown?.isError, true, name);
        assert.equal(shown?.structuredContent, undefined, name);
        assert.ok(JSON.parse(shown?.content[0].text).error, name);
      }
    }
  } finally {
    if (connector) { connector.close(); connector.closeAllConnections(); }
    fixture.close(); fixture.closeAllConnections();
  }
});
