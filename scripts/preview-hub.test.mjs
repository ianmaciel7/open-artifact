import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import { checks, createHub, createHubServer, describe, distrust, listen, parseArgs, steps, summary } from './preview-hub.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const pull = (number, more = {}) => ({
  number,
  title: `Change ${number}`,
  body: '## What changes\n\nThe button is blue.\n\n## How to see it\n\n1. Open **Sheets**.',
  author: { login: 'owner', is_bot: false },
  headRefOid: A,
  headRefName: 'b',
  isCrossRepository: false,
  isDraft: false,
  url: `https://github.com/o/r/pull/${number}`,
  state: 'OPEN',
  statusCheckRollup: [],
  files: [{ path: 'packages/ui/src/a.ts' }],
  ...more,
});

/** A preview process that does what the test says; it ends when asked to, unless `deaf`. */
class FakePreview extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  connected = true;
  asked = 0;
  constructor(change, deaf) {
    super();
    this.change = change;
    this.deaf = deaf;
  }
  say(state, more = {}) {
    this.emit('message', { type: 'state', state, ...more });
  }
  send(message) {
    assert.deepEqual(message, { type: 'stop' });
    this.asked++;
    if (!this.deaf) setImmediate(() => this.end(0));
  }
  end(code, signal = null) {
    this.connected = false;
    this.emit('exit', code, signal);
    this.emit('close', code, signal);
  }
}

function world({ pulls = [pull(1), pull(2)], permissions = { owner: 'admin' }, deaf = false } = {}) {
  const launched = [];
  const asked = [];
  const source = {
    list: async () => pulls,
    view: async (number) => pulls.find((pr) => pr.number === number),
    permission: async (author) => {
      asked.push(author.login);
      return permissions[author.login] ?? null;
    },
  };
  const launch = (change) => {
    const preview = new FakePreview(change, deaf);
    launched.push(preview);
    return preview;
  };
  return { hub: createHub({ source, launch }), launch, launched, asked, pulls, source };
}

const refused = (code) => (error) => error.code === code;

test('summary is the first text of "What changes", without markdown', () => {
  assert.equal(summary('Closes #1.\n\n## What changes\n<!-- hint -->\n- **Head**: the [title](https://x) and `close`.\n\nMore'), 'Head: the title and close.');
  assert.equal(summary('Closes #1. Part of #2.\n\nDraft. First slice: tasks.'), 'Draft. First slice: tasks.');
  assert.equal(summary('Refs #3\n\n## What\n\nOpens the branch.'), 'Opens the branch.');
  assert.equal(summary('## O que muda\n\n![a](b.png)\n\n| a | b |\n| - | - |\n\nO botão.'), 'O botão.');
  assert.equal(summary('Before: red.\n\nAfter: blue.'), 'After: blue.');
  assert.equal(summary('Before: red.'), 'Before: red.');
  assert.equal(summary('The Chat has a new shape. This is the first step: v1.2 only.'), 'The Chat has a new shape.');
  assert.equal(summary(null), '');
  assert.equal(summary('x'.repeat(500)).length, 180);
  assert.equal(summary('a\u001b[31mb\u202ec'), 'a[31mbc');
});

test('steps leaves out what the click has done', () => {
  assert.equal(steps('## How to see it\n\n**Como ver**\n\n1. Run `node scripts/preview-pr.mjs 377`.\n2. Open **Sheets**.\n3. Run `node scripts/preview-pr.mjs 9` again and look.'), '2. Open Sheets.\n3. Run node scripts/preview-pr.mjs 9 again and look.');
  assert.equal(steps(null), '');
});

test('checks counts only the last run of each check', () => {
  const run = (name, conclusion, startedAt, status = 'COMPLETED') => ({ name, workflowName: name, status, conclusion, startedAt });
  assert.deepEqual(checks([]), { state: 'none', failed: [] });
  assert.deepEqual(checks([run('Linked', 'CANCELLED', '2026-01-01T00:00:00Z'), run('Linked', 'SUCCESS', '2026-01-01T00:00:08Z')]), { state: 'passed', failed: [] });
  assert.deepEqual(checks([run('Check', 'SUCCESS', '1'), run('Slow', '', '1', 'IN_PROGRESS')]), { state: 'pending', failed: [] });
  assert.deepEqual(checks([run('Check', 'FAILURE', '1'), run('Slow', '', '1', 'QUEUED')]), { state: 'failed', failed: ['Check'] });
  assert.deepEqual(checks([{ context: 'deploy', state: 'ERROR' }]), { state: 'failed', failed: ['deploy'] });
  assert.equal(checks([{ context: 'deploy', state: 'PENDING' }]).state, 'pending');
});

test('only a branch of this repository whose author can write is trusted', () => {
  assert.equal(distrust(pull(1), 'admin'), null);
  assert.equal(distrust(pull(1), 'write'), null);
  for (const permission of ['read', 'none', null, undefined, '']) assert.equal(distrust(pull(1), permission), 'author');
  assert.equal(distrust(pull(1, { isCrossRepository: true }), 'admin'), 'fork');
  assert.equal(distrust(pull(1, { isCrossRepository: undefined }), 'admin'), 'fork');
});

test('describe says when what changed is only on the hosted site', () => {
  const files = (...paths) => describe(pull(1, { files: paths.map((path) => ({ path })) }), 'admin').hosted;
  assert.equal(files('packages/ui/src/a.ts'), null);
  assert.equal(files('packages/host/src/a.ts', 'packages/host/test/a.test.ts', 'docs/a.md'), 'all');
  assert.equal(files('packages/host/src/a.ts', 'packages/ui/src/a.ts'), 'some');
  assert.equal(describe(pull(1, { url: 'javascript:alert(1)' }), 'admin').url, '');
  assert.equal(describe(pull(1), 'admin').how, '1. Open Sheets.');
});

test('refresh lists the changes, asks once for each author, and keeps the list when GitHub fails', async () => {
  const w = world({ pulls: [pull(1), pull(2), pull(3, { author: { login: 'guest' } }), pull(4, { isCrossRepository: true })] });
  await Promise.all([w.hub.refresh(), w.hub.refresh()]);
  const state = w.hub.state();
  assert.deepEqual(state.changes.map((change) => [change.number, change.summary, change.distrust]), [
    [1, 'The button is blue.', null],
    [2, 'The button is blue.', null],
    [3, 'The button is blue.', 'author'],
    [4, 'The button is blue.', 'fork'],
  ]);
  assert.deepEqual(w.asked, ['owner', 'guest']);
  w.source.list = async () => {
    throw Object.assign(new Error('no'), { code: 'gh-login', detail: 'run gh auth login' });
  };
  await w.hub.refresh();
  assert.deepEqual(w.hub.state().listError, { code: 'gh-login', detail: 'run gh auth login' });
  assert.equal(w.hub.state().changes.length, 4);
});

test('a start goes through each state to a preview that can be opened, then stopped', async () => {
  const w = world();
  await w.hub.start({ number: 1, commit: A });
  assert.deepEqual(w.launched[0].change, { number: 1, commit: A, fork: false });
  assert.equal(w.hub.state().current.commit, A);
  assert.equal(w.hub.state().current.state, 'preparing');
  for (const state of ['installing', 'building', 'starting']) {
    w.launched[0].say(state);
    assert.equal(w.hub.state().current.state, state);
  }
  w.launched[0].say('ready', { url: 'https://example.com/' });
  assert.equal(w.hub.state().current.state, 'starting', 'an address that is not this computer is not offered');
  w.launched[0].say('ready', { url: 'http://127.0.0.1:4800/' });
  assert.equal(w.hub.state().current.url, 'http://127.0.0.1:4800/');
  await w.hub.stop();
  assert.equal(w.launched[0].asked, 1);
  assert.equal(w.hub.state().current, null);
});

test('one at a time: nothing starts while another is built, and an open one closes first', async () => {
  const w = world();
  const two = await Promise.allSettled([w.hub.start({ number: 1, commit: A }), w.hub.start({ number: 2, commit: A })]);
  assert.deepEqual(two.map((one) => one.reason?.code), [undefined, 'busy']);
  w.launched[0].say('building');
  await assert.rejects(w.hub.start({ number: 2, commit: A }), refused('busy'));
  assert.equal(w.launched.length, 1);
  w.launched[0].say('ready', { url: 'http://127.0.0.1:4800/' });
  await w.hub.start({ number: 2, commit: A });
  assert.equal(w.launched[0].connected, false);
  assert.equal(w.hub.state().current.number, 2);
});

test('a refused start leaves the open preview alone', async () => {
  const w = world({ pulls: [pull(1), pull(2, { isCrossRepository: true })] });
  await w.hub.start({ number: 1, commit: A });
  w.launched[0].say('ready', { url: 'http://127.0.0.1:4800/' });
  await assert.rejects(w.hub.start({ number: 2, commit: A }), refused('confirm'));
  assert.equal(w.launched[0].asked, 0);
  assert.equal(w.hub.state().current.state, 'ready');
});

test('a failed build says why, with the end of what it printed, and another can start', async () => {
  const w = world();
  await w.hub.start({ number: 1, commit: A });
  w.launched[0].say('building');
  w.launched[0].stdout.write(`${'line\n'.repeat(200)}\u001b[31merror TS1\u001b[0m\n`);
  w.launched[0].say('failed', { reason: 'npm run build failed (exit 2).' });
  await new Promise((done) => setImmediate(done));
  w.launched[0].end(1);
  const { current } = w.hub.state();
  assert.equal(current.state, 'failed');
  assert.deepEqual(current.failure, { during: 'building', reason: 'npm run build failed (exit 2).' });
  assert.match(current.log, /line\nerror TS1$/);
  assert.ok(current.log.split('\n').length <= 60);
  await w.hub.start({ number: 1, commit: A });
  assert.equal(w.hub.state().current.state, 'preparing');
});

test('a preview that ends by itself, or cannot start, is a failure', async () => {
  const w = world();
  await w.hub.start({ number: 1, commit: A });
  w.launched[0].say('ready', { url: 'http://127.0.0.1:4800/' });
  w.launched[0].end(3);
  assert.deepEqual(w.hub.state().current.failure, { during: 'ready', reason: 'ended with code 3' });
  assert.equal(w.hub.state().current.url, null);
  await w.hub.start({ number: 2, commit: A });
  w.launched[1].emit('error', new Error('spawn failed'));
  assert.equal(w.hub.state().current.failure.reason, 'spawn failed');
});

test('a preview that does not close when asked is ended, but not at once while git may be at work', async () => {
  const w = world({ deaf: true });
  let killed = 0;
  const kill = (child) => {
    killed++;
    child.end(null, 'SIGKILL');
  };
  const hub = createHub({ source: w.source, launch: w.launch, kill, patience: 20, gitPatience: 60000 });
  await hub.start({ number: 1, commit: A });
  const stopped = hub.stop();
  void hub.stop(); // a second click does not shorten the wait
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(killed, 0);
  assert.equal(hub.state().current.state, 'stopping');
  w.launched[0].end(130);
  await stopped;
  await hub.start({ number: 1, commit: A });
  w.launched[1].say('building');
  await hub.stop();
  assert.equal(killed, 1);
  assert.equal(hub.state().current, null);
});

test('code from outside runs only with a yes for the commit that was shown', async () => {
  const w = world({ pulls: [pull(1, { isCrossRepository: true }), pull(2, { author: { login: 'guest' } })] });
  await assert.rejects(w.hub.start({ number: 1, commit: A }), refused('confirm'));
  await assert.rejects(w.hub.start({ number: 2, commit: A, confirmed: 'yes' }), refused('confirm'));
  await assert.rejects(w.hub.start({ number: 1, commit: B, confirmed: true }), refused('moved'));
  assert.equal(w.launched.length, 0);
  await w.hub.start({ number: 1, commit: A, confirmed: true });
  assert.deepEqual(w.launched[0].change, { number: 1, commit: A, fork: true });
});

test('what GitHub says at the click decides, not the list: a moved, distrusted or closed one does not run', async () => {
  const w = world();
  await w.hub.refresh();
  w.pulls[0] = pull(1, { headRefOid: B });
  await assert.rejects(w.hub.start({ number: 1, commit: A }), refused('moved'));
  assert.equal(w.hub.state().changes[0].commit, B, 'the list shows the new commit');
  w.pulls[0] = pull(1, { author: { login: 'guest' } });
  await assert.rejects(w.hub.start({ number: 1, commit: A }), refused('confirm'));
  w.pulls[0] = pull(1, { state: 'MERGED' });
  await assert.rejects(w.hub.start({ number: 1, commit: A }), refused('not-open'));
  assert.equal(w.launched.length, 0);
});

test('close stops the preview and refuses another', async () => {
  const w = world();
  await w.hub.start({ number: 1, commit: A });
  await w.hub.close();
  assert.equal(w.launched[0].asked, 1);
  await assert.rejects(w.hub.start({ number: 1, commit: A }), refused('closed'));
});

test('the page answers its own origin only, and commands need its token', async () => {
  const w = world({ pulls: [pull(1)] });
  const server = createHubServer(w.hub, { token: 'secret', page: '<script nonce="{{nonce}}">"{{token}}"</script>' });
  const { port } = await listen(server, 4900, 50);
  const ask = (method, path, headers = {}, body = '') =>
    new Promise((done, failed) => {
      const sent = request({ host: '127.0.0.1', port, method, path, headers }, async (response) => {
        let text = '';
        for await (const chunk of response) text += chunk;
        done({ status: response.statusCode, headers: response.headers, text });
      });
      sent.once('error', failed);
      sent.end(body);
    });
  const origin = `http://127.0.0.1:${port}`;
  const start = JSON.stringify({ number: 1, commit: A });
  try {
    const page = await ask('GET', '/');
    assert.match(page.text, /"secret"/);
    assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(page.headers['access-control-allow-origin'], undefined);
    assert.equal((await ask('GET', '/', { host: 'evil.example' })).status, 403);
    assert.equal((await ask('GET', '/api/state')).status, 403);
    assert.equal((await ask('POST', '/api/start', { origin }, start)).status, 403);
    assert.equal((await ask('POST', '/api/start', { origin, 'x-hub-token': 'secreT' }, start)).status, 403);
    assert.equal((await ask('POST', '/api/start', { 'x-hub-token': 'secret' }, start)).status, 403);
    assert.equal((await ask('POST', '/api/start', { origin: 'http://127.0.0.1:4800', 'x-hub-token': 'secret' }, start)).status, 403);
    assert.equal(w.launched.length, 0);
    const own = { origin, 'x-hub-token': 'secret' };
    for (const body of ['', '{', '{"number":"1; x","commit":"a"}', JSON.stringify({ number: 1, commit: '--allow-fork' })]) assert.equal((await ask('POST', '/api/start', own, body)).status, 400);
    const moved = await ask('POST', '/api/start', own, JSON.stringify({ number: 1, commit: B }));
    assert.deepEqual([moved.status, JSON.parse(moved.text).code], [409, 'moved']);
    assert.equal((await ask('POST', '/api/start', own, start)).status, 200);
    assert.equal(w.launched.length, 1);
    assert.equal(JSON.parse((await ask('GET', '/api/state', { 'x-hub-token': 'secret' })).text).current.number, 1);
    assert.equal(JSON.parse((await ask('POST', '/api/stop', own)).text).current, null);
    // A second run finds this one instead of making another.
    const second = createHubServer(w.hub, { token: 'x', page: '' });
    assert.deepEqual(await listen(second, port, 1), { port, already: true });
  } finally {
    server.close();
  }
});

/** Minimal DOM + VM harness that runs the inline script from `preview-hub.html` without a browser. */
function loadHubPage(getState) {
  const html = readFileSync(new URL('./preview-hub.html', import.meta.url), 'utf8');
  const script = /<script nonce="\{\{nonce\}\}">([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script, 'inline script found in preview-hub.html');
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = [];
      this.attributes = new Map();
      this.className = '';
      this.textContent = '';
      this.id = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.tabIndex = -1;
      this.title = '';
      this.href = '';
      this.onclick = null;
      this.modalOpen = false;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    focus() {}
    showModal() {
      this.modalOpen = true;
    }
    close() {
      this.modalOpen = false;
    }
  }
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) {
      const node = new FakeElement('div');
      node.id = id;
      elements.set(id, node);
    }
    return elements.get(id);
  };
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method ?? 'GET', url, body });
    return { ok: true, json: async () => getState() };
  };
  const context = vm.createContext({
    document: { activeElement: null, hidden: false, getElementById: get, createElement: (tag) => new FakeElement(tag), querySelectorAll: () => [] },
    fetch,
    setTimeout: () => 0,
    Date,
    Map,
    JSON,
  });
  vm.runInContext(script, context);
  const all = (node) => [node, ...(node?.children ?? []).flatMap((child) => (typeof child === 'object' && child ? all(child) : []))];
  const findById = (root, id) => all(root).find((node) => node.id === id);
  const setState = (next) => vm.runInContext(`state = ${JSON.stringify(next)}; render();`, context);
  const flush = () => new Promise((done) => setImmediate(done));
  return { get, all, findById, calls, setState, flush };
}

test('page shows running commit SHA, flags moved heads, enables reopening, and preserves distrust confirmation', async () => {
  const shortA = A.slice(0, 10);
  const shortB = B.slice(0, 10);
  const w = world({ pulls: [pull(1), pull(2, { isCrossRepository: true })] });
  await w.hub.refresh();
  await w.hub.start({ number: 1, commit: A });
  w.launched[0].say('ready', { url: 'http://127.0.0.1:4800/' });

  const page = loadHubPage(() => w.hub.state());
  await page.flush();
  assert.equal(w.hub.state().current.commit, A);

  // Same head A: shows running SHA, no moved warning, card button disabled as Aberta.
  page.setState(w.hub.state());
  assert.ok(page.all(page.get('current')).some((node) => node.className === 'muted small' && node.textContent === `Versão ${shortA}`));
  assert.equal(page.all(page.get('current')).some((node) => node.className === 'warn small'), false);
  const sameBtn = page.findById(page.get('list'), 'open-1');
  assert.equal(sameBtn.textContent, 'Aberta');
  assert.equal(sameBtn.disabled, true);

  // PR 1 moves A -> B while preview A is still running.
  w.pulls[0] = pull(1, { headRefOid: B });
  await w.hub.refresh();
  page.setState(w.hub.state());
  assert.ok(page.all(page.get('current')).some((node) => node.className === 'muted small' && node.textContent === `Versão ${shortA}`));
  assert.ok(page.all(page.get('current')).some((node) => node.className === 'warn small' && node.textContent.includes(shortB)));
  const outdatedLine = page.all(page.get('list')).find((node) => node.className === 'warn small' && node.textContent.includes(shortA) && node.textContent.includes(shortB));
  assert.ok(outdatedLine, 'card warns with both short SHAs');
  const openNew = page.findById(page.get('list'), 'open-1');
  assert.equal(openNew.textContent, 'Abrir nova versão');
  assert.equal(openNew.disabled, false);

  page.calls.length = 0;
  openNew.onclick();
  await page.flush();
  assert.deepEqual(page.calls.map((call) => [call.method, call.url, call.body]), [['POST', '/api/start', { number: 1, commit: B, confirmed: false }]]);

  // While a preview is building at A and head moved to B, button stays disabled until ready/failed.
  const buildingState = w.hub.state();
  buildingState.current.state = 'building';
  page.setState(buildingState);
  assert.equal(page.findById(page.get('list'), 'open-1').textContent, 'Abrir nova versão');
  assert.equal(page.findById(page.get('list'), 'open-1').disabled, true);

  // Missing current.commit never fabricates a version line or outdated warning.
  const withoutCommit = w.hub.state();
  delete withoutCommit.current.commit;
  page.setState(withoutCommit);
  assert.equal(page.all(page.get('current')).some((node) => node.textContent?.startsWith('Versão ')), false);
  assert.equal(page.all(page.get('current')).some((node) => node.className === 'warn small'), false);
  assert.equal(page.findById(page.get('list'), 'open-1').textContent, 'Abrir prévia');

  // Failed preview still shows failed commit SHA and moved warning, while card offers Abrir prévia.
  const failedState = w.hub.state();
  failedState.current.state = 'failed';
  failedState.current.url = null;
  failedState.current.failure = { during: 'building', reason: 'exit 2' };
  failedState.current.log = '';
  page.setState(failedState);
  assert.ok(page.all(page.get('current')).some((node) => node.className === 'muted small' && node.textContent === `Versão ${shortA}`));
  assert.ok(page.all(page.get('current')).some((node) => node.className === 'warn small' && node.textContent.includes(shortB)));
  assert.equal(page.findById(page.get('list'), 'open-1').textContent, 'Abrir prévia');
  assert.equal(page.findById(page.get('list'), 'open-1').disabled, false);

  // Distrusted fork PR moves A -> B: clicking Abrir nova versão opens confirmation first.
  await w.hub.start({ number: 2, commit: A, confirmed: true });
  w.launched[1].say('ready', { url: 'http://127.0.0.1:4801/' });
  w.pulls[1] = pull(2, { isCrossRepository: true, headRefOid: B });
  await w.hub.refresh();
  page.setState(w.hub.state());
  page.calls.length = 0;
  const openForkNew = page.findById(page.get('list'), 'open-2');
  assert.equal(openForkNew.textContent, 'Abrir nova versão');
  assert.equal(openForkNew.disabled, false);
  openForkNew.onclick();
  await page.flush();
  assert.equal(page.calls.length, 0, 'does not start before explicit confirmation');
  assert.equal(page.get('confirm').modalOpen, true);
  assert.match(page.get('confirm-commit').textContent, new RegExp(shortB));
  page.get('confirm-yes').onclick();
  await page.flush();
  assert.equal(page.get('confirm').modalOpen, false);
  assert.deepEqual(page.calls.map((call) => [call.method, call.url, call.body]), [['POST', '/api/start', { number: 2, commit: B, confirmed: true }]]);
});

test('parseArgs', () => {
  assert.deepEqual(parseArgs([]), { open: true, port: null });
  assert.deepEqual(parseArgs(['--no-open', '--port', '4785']), { open: false, port: 4785 });
  assert.throws(() => parseArgs(['--port', 'x']), /--port/);
  assert.throws(() => parseArgs(['377']), /Unknown argument/);
});
