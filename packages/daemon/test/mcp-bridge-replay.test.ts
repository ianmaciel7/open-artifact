/**
 * A tool call is never sent to the daemon twice on a guess. When the connection to the daemon breaks after the call was
 * sent (its answer lost, or cut off midway), the call may have run: making an artifact, posting a comment. The stdio
 * MCP bridge (`open-artifacts mcp`) and the ChatGPT connector then say that its result is unknown, and do not repeat it.
 * A call that never reached the daemon (no connection) is still sent again once a daemon runs, and every other request
 * (`tools/list`, `initialize`, …), which changes nothing, is still sent again when its answer is lost.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { DaemonState } from '@openartifactsai/protocol';
import { chatgptSecret, serveChatGpt } from '../src/chatgpt.ts';
import { mayResend, neverSent, unknownResult } from '../src/mcp-resend.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

/** How the fake daemon answers a POST to `/mcp`: `break` closes the connection before any answer, `cut` after half of it. */
type Fault = 'break' | 'cut' | 'none';

/** A fake daemon: answers its health check, counts each `/mcp` request by method, and fails them as `faultOf` says. */
async function fakeDaemon(faultOf: (method: string, count: number) => Fault) {
  const counts = new Map<string, number>();
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url?.startsWith('/__open-artifacts/health')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ openArtifacts: 1, version: '999.0.0' }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown; method: string };
      const count = (counts.get(message.method) ?? 0) + 1;
      counts.set(message.method, count);
      const answer = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { method: message.method, count, tools: [] } });
      const fault = faultOf(message.method, count);
      if (fault === 'break') return void req.socket.destroy();
      if (fault === 'cut') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(answer.length) });
        res.write(answer.slice(0, 10));
        setTimeout(() => req.socket.destroy(), 20);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(answer);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as AddressInfo).port;
  const state: DaemonState = { url: `http://127.0.0.1:${port}`, port, pid: process.pid, token: 'fake', version: '999.0.0', startedAt: new Date().toISOString() };
  return { state, counts, close: () => (server.closeAllConnections(), server.close()) };
}

/** The stdio bridge on a home whose `daemon.json` names `state`; `send` writes a message, `replies` holds the answers. */
function bridge(state: DaemonState): { send: (message: object) => void; replies: Array<{ id?: unknown; result?: any; error?: { code: number; message: string } }>; child: ChildProcess } {
  const home = tempDir('open-artifacts-replay-home-');
  writeFileSync(join(home, 'daemon.json'), JSON.stringify(state));
  const child = spawn(process.execPath, [BIN, 'mcp', '--harness', 'mcp'], { cwd: tempDir('open-artifacts-replay-ws-'), env: { ...process.env, OPEN_ARTIFACTS_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies: Array<{ id?: unknown; result?: any; error?: { code: number; message: string } }> = [];
  let buffer = '';
  child.stdout!.on('data', (chunk) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) replies.push(JSON.parse(line));
    }
  });
  return { send: (message) => void child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`), replies, child };
}

const CALL = { name: 'Artifact', arguments: { action: 'publish', type_url: 'open-artifacts://type/design', title: 'once' } };

test('which requests may be sent again, and which failures show that a request never left', async () => {
  assert.equal(mayResend({ method: 'tools/call' }), false);
  assert.equal(mayResend([{ method: 'tools/list' }, { method: 'tools/call' }]), false);
  for (const method of ['initialize', 'tools/list', 'resources/read', 'prompts/get', 'ping', 'notifications/initialized']) assert.equal(mayResend({ method }), true, method);
  // A port nothing listens on: the connection is refused, so the request never reached anyone.
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done));
  const port = (closed.address() as AddressInfo).port;
  await new Promise((done) => closed.close(done));
  const refused = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' }).catch((error: unknown) => error);
  assert.equal(neverSent(refused), true);
  // The daemon took the request and closed the connection: it may have acted on it.
  const fake = await fakeDaemon(() => 'break');
  try {
    const broken = await fetch(`${fake.state.url}/mcp`, { method: 'POST', body: JSON.stringify({ method: 'tools/call' }) }).catch((error: unknown) => error);
    assert.ok(broken instanceof Error);
    assert.equal(neverSent(broken), false);
  } finally {
    fake.close();
  }
  assert.equal(neverSent(new Error('anything else')), false);
  assert.deepEqual(unknownResult(7).id, 7);
  assert.equal(unknownResult(7).error.code, -32002);
});

for (const fault of ['break', 'cut'] as const) {
  test(`mcp bridge: a tool call whose connection ${fault === 'break' ? 'broke before its answer' : 'broke midway through its answer'} is not repeated`, { timeout: 30_000 }, async () => {
    const fake = await fakeDaemon((method) => (method === 'tools/call' ? fault : 'none'));
    const { send, replies, child } = bridge(fake.state);
    try {
      send({ id: 1, method: 'tools/call', params: CALL });
      const reply = await until(() => replies.find((r) => r.id === 1), 20_000);
      assert.equal(reply.error?.code, -32002, JSON.stringify(reply));
      assert.match(String(reply.error?.message), /may have run.*not sent again/);
      // A moment for a repeat that should not come.
      await new Promise((done) => setTimeout(done, 300));
      assert.equal(fake.counts.get('tools/call'), 1, 'the daemon got the call once');
    } finally {
      child.kill();
      fake.close();
    }
  });
}

test('mcp bridge: tools/list whose answer was cut off is sent again, and answered', { timeout: 30_000 }, async () => {
  const fake = await fakeDaemon((method, count) => (method === 'tools/list' && count === 1 ? 'cut' : 'none'));
  const { send, replies, child } = bridge(fake.state);
  try {
    send({ id: 1, method: 'tools/list', params: {} });
    const reply = await until(() => replies.find((r) => r.id === 1), 20_000);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    assert.equal(reply.result?.count, 2);
    // An answered tool call is passed on as it is, once.
    send({ id: 2, method: 'tools/call', params: CALL });
    const called = await until(() => replies.find((r) => r.id === 2), 20_000);
    assert.equal(called.result?.count, 1);
    assert.equal(fake.counts.get('tools/call'), 1);
  } finally {
    child.kill();
    fake.close();
  }
});

test('chatgpt connector: a tool call whose connection broke is not repeated', { timeout: 30_000 }, async () => {
  const fake = await fakeDaemon((method) => (method === 'tools/call' ? 'break' : 'none'));
  const secret = chatgptSecret();
  const server = await serveChatGpt({ port: 0, workspace: tempDir('open-artifacts-replay-chatgpt-'), secret, daemon: async () => fake.state, log: () => undefined });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/${secret}`;
    const response = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: CALL }) });
    const answer = (await response.json()) as { id?: unknown; error?: { code: number; message: string } };
    assert.equal(answer.id, 3);
    assert.equal(answer.error?.code, -32002, JSON.stringify(answer));
    assert.equal(fake.counts.get('tools/call'), 1, 'the daemon got the call once');
    // tools/list, which changes nothing, is still answered after a lost answer.
    const listed = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }) });
    assert.equal(listed.status, 200);
  } finally {
    server.close();
    fake.close();
  }
});
