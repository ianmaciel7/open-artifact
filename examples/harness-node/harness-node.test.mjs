/**
 * The headless host against a real daemon, in a temporary `OPEN_ARTIFACTS_HOME`: `main.mjs` makes an artifact of a
 * small user type, a page request (`artifacts.ask`, what the Shell's "Ask" sends) wakes its session, and the
 * session's line says it came from the owner. The shared modules (allowlist, wakes, cards, places) get their own
 * tests first: `examples/harness-electron` uses them as they are. `sample.mjs` answers model rounds from the kit's
 * fake daemon with a small local stand-in for an OpenAI-compatible endpoint.
 *
 * Run: node --test examples/harness-node/harness-node.test.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { api, createHarness, readDaemon } from '@openartifactsai/harness-kit';
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';
import { OriginAllowlist } from './allowlist.mjs';
import { cardOf, followArtifacts } from './artifacts.mjs';
import { hostRuntime, runtimeFolders } from './harness.mjs';
import { PlaceMemory } from './places.mjs';
import { modelFromEnv } from './sample.mjs';
import { lentServersFromEnv, notesServer } from './mcp.mjs';
import { describeWake, requestBubbles, routeOf, wakeHandler } from './wakes.mjs';
import { ScriptedAgent } from './agent.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');

const source = (from, extra = {}) => ({ kind: 'open-artifacts.event', artifactId: 'a1', url: 'open-artifacts://artifact/a1', title: 'Deck', root: '', viewUrl: '', threads: [], requests: [], summary: 'Bigger title', reason: 'comment', from, ...extra });

describe('shared modules', () => {
  it('lets in exactly the listed origins and per-artifact patterns, and follows changes', () => {
    const list = new OriginAllowlist(['http://127.0.0.1:4123', 'http://*.frame.localhost:4123']);
    assert.ok(list.allows('http://127.0.0.1:4123/a/abc?oa_view=1'));
    assert.ok(list.allows('http://a1b2.frame.localhost:4123/index.html'));
    assert.ok(!list.allows('http://frame.localhost:4123/'));
    assert.ok(!list.allows('http://127.0.0.1:4124/'));
    assert.ok(!list.allows('http://localhost:4123/'));
    assert.ok(!list.allows('https://127.0.0.1:4123/'));
    assert.ok(!list.allows('file:///etc/passwd'));
    assert.ok(!list.allows('not a url'));
    list.set(['http://127.0.0.1:5000']);
    assert.ok(!list.allows('http://127.0.0.1:4123/'));
    assert.ok(list.allows('http://127.0.0.1:5000/'));
  });

  it('follows embed/origins events from the connection', async () => {
    const listeners = [];
    const oa = { on: (_name, listener) => (listeners.push(listener), () => undefined), embedOrigins: async () => ({ origins: ['http://127.0.0.1:1'], entries: [] }) };
    const list = new OriginAllowlist();
    await list.follow(oa);
    assert.ok(list.allows('http://127.0.0.1:1/'));
    listeners[0]({ type: 'embed/origins', origins: ['http://127.0.0.1:2'], entries: [] });
    assert.ok(list.allows('http://127.0.0.1:2/') && !list.allows('http://127.0.0.1:1/'));
  });

  it('leaves out a remote origin until the person trusts it', () => {
    const list = new OriginAllowlist();
    list.fromDaemon({
      origins: ['http://127.0.0.1:1', 'https://types.example.com'],
      entries: [
        { origin: 'http://127.0.0.1:1', kind: 'daemon', remote: false },
        { origin: 'https://types.example.com', kind: 'url', type: 'slides', remote: true },
      ],
    });
    assert.ok(list.allows('http://127.0.0.1:1/'));
    assert.ok(!list.allows('https://types.example.com/deck'));
    // A declined origin is not kept as refused: a later event keeps it out, and a later yes lets it in.
    list.fromDaemon(list.last);
    assert.ok(!list.allows('https://types.example.com/deck'));
    list.trust('https://types.example.com');
    assert.ok(list.allows('https://types.example.com/deck'));
  });

  it('shows each request as the owner typed it, with a chip of what was selected', () => {
    const snapshot = { kind: 'elements', label: '3 selected elements', count: 3, items: [{ id: 'hero', kind: 'text', label: 'Welcome' }, { id: 'cta' }], where: 'Page "Home"' };
    const requests = [
      { id: 'r1', label: 'Send to agent', text: 'Warmer\nplease\n\n<selected>…</selected>', userText: 'Warmer\nplease', selectionSnapshot: snapshot },
      { id: 'r2', label: 'Ask agent to fix', text: 'Fix the errors' },
    ];
    assert.deepEqual(requestBubbles({ source: source({ kind: 'owner' }, { requests }) }), [
      { role: 'user', text: 'Warmer\nplease', tag: 'Deck · Send to agent', chip: { label: '3 selected elements', items: ['Welcome · text', 'cta'], more: 1, where: 'Page "Home"' } },
      { role: 'user', text: 'Fix the errors', tag: 'Deck · Ask agent to fix' },
    ]);
    const theirs = requestBubbles({ source: source({ kind: 'collaborator', name: 'Ann', role: 'editor' }, { requests }) });
    assert.equal(theirs[0].role, 'notice');
    assert.equal(theirs[0].text, requests[0].text, 'a collaborator’s words are never shown as the owner’s');
  });

  it('routes the owner to a turn and everyone else to a notice', () => {
    assert.equal(routeOf({ source: source({ kind: 'owner' }) }), 'turn');
    assert.equal(routeOf({ source: source({ kind: 'collaborator', name: 'Ann', role: 'commenter' }) }), 'notice');
    assert.equal(routeOf({ source: source({ kind: 'system' }, { reason: 'task' }) }), 'notice');
    assert.equal(describeWake({ artifactId: 'a1', source: source({ kind: 'collaborator', name: 'Ann', role: 'commenter' }) }), 'comment from Ann (commenter) on "Deck": Bigger title');
    const agent = new ScriptedAgent({ id: 's1', workspace: '/w' });
    const wake = wakeHandler(new Map([['s1', agent]]));
    assert.equal(wake({ session: 's1', text: 'owner text', source: source({ kind: 'owner' }) }), 'delivered');
    assert.equal(wake({ session: 's1', text: 'outside', source: source({ kind: 'system' }, { reason: 'task' }) }), 'delivered');
    assert.equal(wake({ session: 'gone', text: 'x', source: source({ kind: 'owner' }) }), 'failed');
    assert.deepEqual(agent.transcript, [
      { role: 'user', text: 'owner text' },
      { role: 'notice', text: 'outside' },
    ]);
  });

  it('keeps one card per artifact and session', () => {
    const listeners = [];
    const { cards } = followArtifacts({ on: (_name, listener) => (listeners.push(listener), () => undefined) });
    const artifact = { url: 'open-artifacts://artifact/a1', id: 'a1', title: 'Deck', type: 'slides', viewUrl: null, thumbnail: null, updatedAt: 't' };
    listeners[0]({ session: 's1', workspace: '/w', artifact, change: 'created' });
    listeners[0]({ session: 's1', workspace: '/w', artifact: { ...artifact, title: 'Deck 2' }, change: 'updated' });
    assert.equal(cards.get('s1').get(artifact.url).title, 'Deck 2');
    // The kit reports a removal with no session: the card still leaves its session's table.
    listeners[0]({ session: null, workspace: null, artifact, change: 'removed' });
    assert.equal(cards.get('s1').size, 0);
    assert.ok(!cards.has(''));
    assert.equal(cardOf({ artifact, change: 'removed' }), null);
  });

  it('carries a runtime: the installed @openartifactsai/cli or the repository\'s built one, else says what to install', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-runtime-'));
    const saved = process.env.OPEN_ARTIFACTS_DAEMON_BIN;
    try {
      const runtime = join(dir, 'cli');
      mkdirSync(join(runtime, 'scripts'), { recursive: true });
      writeFileSync(join(runtime, 'scripts', 'open-artifacts.mjs'), '');
      writeFileSync(join(runtime, 'package.json'), JSON.stringify({ name: '@openartifactsai/cli', version: '1.2.3' }));
      assert.deepEqual(hostRuntime([join(dir, 'missing'), runtime]), { dir: runtime, version: '1.2.3' });
      // Inside this repository the built runtime is a candidate (after an installed package, when there is one).
      assert.equal(runtimeFolders().at(-1), join(repo, 'skills', 'open-artifacts'));
      delete process.env.OPEN_ARTIFACTS_DAEMON_BIN;
      assert.throws(() => hostRuntime([]), /install @openartifactsai\/cli .*build it/);
      process.env.OPEN_ARTIFACTS_DAEMON_BIN = '/somewhere/open-artifacts.mjs';
      assert.equal(hostRuntime([]), undefined, 'a named daemon needs no runtime');
    } finally {
      if (saved === undefined) delete process.env.OPEN_ARTIFACTS_DAEMON_BIN;
      else process.env.OPEN_ARTIFACTS_DAEMON_BIN = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('remembers places in a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-places-'));
    try {
      const file = join(dir, 'places.json');
      new PlaceMemory(file).set('open-artifacts://artifact/a1', '#slide-3');
      assert.equal(new PlaceMemory(file).get('open-artifacts://artifact/a1'), '#slide-3');
      assert.equal(new PlaceMemory().get('open-artifacts://artifact/a1'), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A stand-in for an OpenAI-compatible `/chat/completions`: streams `words` as server-sent events, or answers `status`;
 * `hold` keeps the stream open after the first word (until the client goes away). Keeps every request body.
 */
async function startFakeOpenAi({ words = ['Hel', 'lo'], status = 200, hold = false } = {}) {
  const bodies = [];
  const closed = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      bodies.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      if (status !== 200) return void res.writeHead(status).end('{}');
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.on('close', () => closed.push(req.url));
      const send = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
      for (const [i, word] of words.entries()) {
        send({ model: 'fake-1', choices: [{ delta: { content: word }, finish_reason: null }] });
        if (hold && i === 0) return;
      }
      send({ model: 'fake-1', choices: [{ delta: {}, finish_reason: 'stop' }] });
      send({ model: 'fake-1', choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, bodies, closed, close: () => new Promise((done) => (server.closeAllConnections(), server.close(done))) };
}

describe('mcp.mjs: an MCP server of the app lent to pages', () => {
  const opened = [];
  after(async () => {
    for (const item of opened.reverse()) await item.close();
  });

  it('declares caps.mcp only when the environment asks, and answers list, write and tool errors', async () => {
    assert.equal(lentServersFromEnv({}), undefined);
    const daemon = await startFakeDaemon();
    opened.push(daemon);
    const oa = await createHarness({ harness: 'example-node', home: daemon.home, autoStart: false, mcp: lentServersFromEnv({ HARNESS_NODE_MCP: '1' }) });
    opened.push(oa);
    assert.equal(daemon.hellos.at(-1).caps.mcp, true);
    const listed = await daemon.request('mcp.listTools', {});
    assert.deepEqual(listed.servers[0].tools.map((t) => t.name), ['list_notes', 'add_note', 'broken']);
    const added = await daemon.mcpCall({ server: 'notes', tool: 'add_note', arguments: { text: 'hi' } }).result;
    assert.deepEqual(added.structuredContent, { added: 'hi', count: 1 });
    const listedNotes = await daemon.mcpCall({ server: 'notes', tool: 'list_notes' }).result;
    assert.equal(listedNotes.structuredContent.notes[0].text, 'hi');
    assert.equal((await daemon.mcpCall({ server: 'notes', tool: 'broken' }).result).isError, true);
    await assert.rejects(daemon.mcpCall({ server: 'other', tool: 'x' }).result, (error) => error.code === 'server_unavailable');
    assert.equal(typeof notesServer().callTool, 'function');
  });
});

describe('sample.mjs: rounds answered by an OpenAI-compatible endpoint', () => {
  const opened = [];
  after(async () => {
    for (const item of opened.reverse()) await item.close();
  });
  const connect = async (sample) => {
    const daemon = await startFakeDaemon();
    opened.push(daemon);
    const oa = await createHarness({ harness: 'example-node', home: daemon.home, autoStart: false, sample });
    opened.push(oa);
    return daemon;
  };
  const until = async (check, ms = 3000) => {
    for (const end = Date.now() + ms; !check(); ) {
      if (Date.now() > end) throw new Error('timed out waiting');
      await new Promise((done) => setTimeout(done, 10));
    }
  };

  it('declares nothing without an endpoint in the environment', async () => {
    assert.equal(modelFromEnv({}), undefined);
    assert.equal(modelFromEnv({ HARNESS_NODE_MODEL_URL: 'http://x/v1' }), undefined);
    const daemon = await connect(modelFromEnv({}));
    assert.equal(daemon.hellos.at(-1).caps.sample, undefined);
  });

  it('streams a round from the endpoint and answers it', async () => {
    const model = await startFakeOpenAi();
    opened.push(model);
    const daemon = await connect(modelFromEnv({ HARNESS_NODE_MODEL_URL: `${model.url}/`, HARNESS_NODE_MODEL: 'fake-1', HARNESS_NODE_MODEL_KEY: 'k-test' }));
    assert.deepEqual(daemon.hellos.at(-1).caps.sample, { tiers: ['default'], stream: true });
    const round = daemon.sample({ system: 'Be brief.', turns: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Yes?' }, { role: 'user', content: 'Greet me' }], maxOutputTokens: 50 });
    assert.deepEqual(await round.result, { text: 'Hello', stop: 'end', model: 'fake-1', usage: { input: 7, output: 2 } });
    assert.deepEqual(round.deltas, ['Hel', 'lo']);
    const sent = model.bodies[0];
    assert.equal(sent.url, '/v1/chat/completions');
    assert.equal(sent.auth, 'Bearer k-test');
    assert.equal(sent.body.model, 'fake-1');
    assert.equal(sent.body.max_tokens, 50);
    assert.equal(sent.body.stream, true);
    assert.deepEqual(sent.body.messages, [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Yes?' },
      { role: 'user', content: 'Greet me' },
    ]);
  });

  it('says rate_limited for HTTP 429', async () => {
    const model = await startFakeOpenAi({ status: 429 });
    opened.push(model);
    const daemon = await connect(modelFromEnv({ HARNESS_NODE_MODEL_URL: model.url, HARNESS_NODE_MODEL: 'fake-1' }));
    await assert.rejects(daemon.sample().result, (error) => error.code === 'rate_limited');
    assert.equal(model.bodies[0].auth, undefined, 'no key, no Authorization header');
  });

  it('stops the request when the round is cancelled', async () => {
    const model = await startFakeOpenAi({ hold: true });
    opened.push(model);
    const daemon = await connect(modelFromEnv({ HARNESS_NODE_MODEL_URL: model.url, HARNESS_NODE_MODEL: 'fake-1' }));
    const round = daemon.sample();
    await until(() => round.deltas.length === 1);
    round.cancel();
    await until(() => model.closed.length === 1);
    await new Promise((done) => setTimeout(done, 30));
    assert.equal(round.answers, 0);
  });
});

/** Install close tracking at spawn time, before the child can exit or close its pipes. */
function ownProcess(child) {
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.on('error', () => undefined); // A failed spawn also emits close.
  return { child, closed };
}

/** Wait for the owned process AND its stdio, with a bounded wait. */
async function waitOwnedClose(owned, ms) {
  let timer;
  try {
    return await Promise.race([
      owned.closed.then(() => true),
      new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopOwned(owned, graceMs = 5000) {
  if (!owned) return;
  const { child } = owned;
  const alive = () => child.pid && child.exitCode === null && child.signalCode === null;
  if (alive()) child.kill('SIGTERM');
  if (await waitOwnedClose(owned, graceMs)) return;
  // Do not signal an exited child (its PID could have been reused), or any child discovered through a state file.
  if (alive()) child.kill('SIGKILL');
  assert.ok(await waitOwnedClose(owned, 5000), 'the owned child or its pipes did not close; keep its temporary files');
}

describe('owned test processes', () => {
  it('waits for a child to close before cleaning the fixture', async () => {
    const owned = ownProcess(spawn(process.execPath, ['-e', "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100)); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] }));
    const { child } = owned;
    let startupTimer;
    try {
      await Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => assert.fail('child exited before ready')),
        new Promise((_, reject) => { startupTimer = setTimeout(() => reject(new Error('child did not become ready')), 5000); }),
      ]);
      await stopOwned(owned);
      assert.ok(child.exitCode !== null || child.signalCode !== null, 'the owned process exited');
      if (process.platform !== 'win32') assert.equal(child.exitCode, 0, 'allowed graceful shutdown to finish');
      assert.equal(await waitOwnedClose(owned, 0), true, 'also awaited closed stdio');
      await stopOwned(owned);
    } finally {
      clearTimeout(startupTimer);
      await stopOwned(owned);
    }
  });
});

describe('main.mjs against a real daemon', () => {
  let dir;
  let env;
  let child;
  let ownedHost;
  const ownedDaemons = [];
  const lines = [];

  /** Bundles the daemon from source (Node's type stripping cannot run it as `.ts`) and sets up a home with one type. */
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oa-harness-node-'));
    const bin = join(dir, 'open-artifacts.mjs');
    buildSync({
      entryPoints: [join(repo, 'packages/daemon/src/bin/open-artifacts.ts')],
      outfile: bin,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      charset: 'utf8',
      legalComments: 'none',
      logLevel: 'silent',
      banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
    });
    const type = join(dir, 'types', 'note');
    mkdirSync(type, { recursive: true });
    writeFileSync(join(type, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    writeFileSync(join(type, 'index.html'), '<!doctype html><title>note</title><iframe src="note.html"></iframe>\n');
    mkdirSync(join(dir, 'builtin'));
    mkdirSync(join(dir, 'work'));
    env = {
      ...process.env,
      OPEN_ARTIFACTS_HOME: join(dir, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: join(dir, 'types'),
      OPEN_ARTIFACTS_BUILTIN_TYPES: join(dir, 'builtin'),
      OPEN_ARTIFACTS_DAEMON_BIN: bin,
      OPEN_ARTIFACTS_PORT: '0',
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      OPEN_ARTIFACTS_WAKE_MERGE_MS: '20',
    };
    // Still exercise the kit's default auto-start from an empty home, but own the real daemon's process handle.
    assert.equal(await readDaemon(env.OPEN_ARTIFACTS_HOME), null);
    let daemonOutput = '';
    const starter = await createHarness({
      harness: 'example-node-startup-test',
      home: env.OPEN_ARTIFACTS_HOME,
      daemon: {
        bin, env, timeoutMs: 30_000,
        spawn(start) {
          const owned = ownProcess(spawn(process.execPath, [start.bin, ...start.args], { env: start.env, stdio: ['ignore', 'ignore', 'pipe'] }));
          ownedDaemons.push(owned);
          owned.child.stderr.on('data', (chunk) => { daemonOutput = (daemonOutput + chunk).slice(-8192); });
          return owned.child;
        },
      },
    });
    try {
      assert.ok(starter.connected, `the auto-started daemon did not connect: ${daemonOutput}`);
      assert.equal(ownedDaemons.length, 1, 'auto-start asked for one real daemon');
      assert.equal((await readDaemon(env.OPEN_ARTIFACTS_HOME))?.pid, ownedDaemons[0].child.pid);
    } finally {
      starter.close();
    }
  });

  after(async () => {
    try {
      await stopOwned(ownedHost);
    } finally {
      const stopped = await Promise.allSettled(ownedDaemons.map((owned) => stopOwned(owned)));
      for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    }
    if (!dir) return;
    // If an unexpected replacement appeared, do not signal it or delete its files.
    const stateFile = join(dir, 'home', 'daemon.json');
    if (existsSync(stateFile)) {
      const { pid } = JSON.parse(readFileSync(stateFile, 'utf8'));
      assert.ok(ownedDaemons.some((owned) => owned.child.pid === pid), 'unexpected daemon: keep the temporary home');
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  /** Resolves with the first stdout line that starts with `word`. */
  function lineOf(word, ms = 30_000) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no "${word}" line in ${ms} ms; got:\n${lines.join('\n')}`)), ms);
      const check = () => {
        const line = lines.find((l) => l.startsWith(`${word} `));
        if (line) {
          clearTimeout(timer);
          clearInterval(poll);
          done(line);
        }
      };
      const poll = setInterval(check, 20);
      check();
    });
  }

  it('makes an artifact, then gets the owner\'s request as a turn', { timeout: 90_000 }, async () => {
    ownedHost = ownProcess(spawn(process.execPath, [join(here, 'main.mjs'), '--workspace', join(dir, 'work'), '--type', 'note', '--once'], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
    child = ownedHost.child;
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-8192)));
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const parts = buffer.split('\n');
      buffer = parts.pop();
      lines.push(...parts);
    });
    const exited = new Promise((done) => child.on('exit', (code) => done(code)));

    const ready = await Promise.race([lineOf('ready'), exited.then((code) => Promise.reject(new Error(`main.mjs exited ${code}\n${lines.join('\n')}\n${stderr}`)))]);
    const url = ready.slice('ready '.length);
    assert.match(url, /^open-artifacts:\/\/artifact\//);
    assert.match(await lineOf('connected'), /^connected yes/);
    assert.match(await lineOf('tools'), /Artifact/);
    assert.match(await lineOf('skill'), /^skill daemon .*commands=.*note/);
    assert.match(await lineOf('published'), new RegExp(`^published ${url} root=`));
    assert.match(await lineOf('opened'), /^opened by-address http/);
    assert.ok(readFileSync(join(dir, 'work', '.example-skills', 'open-artifacts', 'SKILL.md'), 'utf8').length > 100);

    // The page's "Ask": the daemon wakes the artifact's owner session, live through main.mjs's connection.
    const state = await readDaemon(env.OPEN_ARTIFACTS_HOME);
    assert.ok(state, 'daemon.json');
    assert.equal(state.pid, ownedDaemons[0].child.pid, 'the fixture uses the auto-started owned daemon');
    const answer = await api(state, 'artifacts.ask', { id: url.split('/').pop(), text: 'Make the title bigger' });
    assert.equal(answer.via, 'live', JSON.stringify(answer));
    assert.match(await lineOf('wake'), /^wake turn request from owner on "Hello from the example"/);
    assert.equal(await exited, 0);
  });
});
