import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addExamples, childEnv, freePort, howToSee, parseArgs, removeCheckout, report, runningServer } from './preview-pr.mjs';

const PR = { number: 7, title: 'A change', body: '', headRefOid: 'abcdef0123456789', isCrossRepository: false, files: [] };

test('parseArgs takes a number, with or without #, and the flags', () => {
  assert.deepEqual(parseArgs(['#7', '--no-open', '--port', '4900']), { number: 7, open: false, clean: false, allowFork: false, port: 4900 });
  assert.throws(() => parseArgs([]), /Usage/);
  assert.equal(parseArgs(['--clean']).clean, true);
  assert.throws(() => parseArgs(['7', '--port', 'x']), /--port/);
  assert.throws(() => parseArgs(['7; rm']), /Unknown argument/);
});

test('howToSee reads its section only, without the template comments', () => {
  const body = '## What changes\nx\n\n## How to see it\n<!-- hint -->\n1. Open Sheets.\r\n2. Click A1.\n\n## How it was tested\ny';
  assert.equal(howToSee(body), '1. Open Sheets.\n2. Click A1.');
  assert.equal(howToSee('## How to see it\n<!-- hint -->\n'), '');
  assert.equal(howToSee(null), '');
});

test('report refuses a fork, and says when the section is missing or the change is hosted', () => {
  assert.throws(() => report({ ...PR, isCrossRepository: true }), /fork/);
  assert.match(report({ ...PR, isCrossRepository: true }, { allowFork: true }), /Pull request 7/);
  assert.match(report(PR), /no "How to see it" section/);
  assert.doesNotMatch(report(PR), /hosted site/);
  assert.match(report({ ...PR, files: [{ path: 'packages/host/src/a.ts' }] }), /hosted site/);
  assert.doesNotMatch(report({ ...PR, files: [{ path: 'packages/host/test/a.test.ts' }] }), /hosted site/);
});

test('childEnv drops tokens and keeps the rest', () => {
  assert.deepEqual(childEnv({ PATH: 'p', GH_TOKEN: 'x', cloudflare_api_token: 'y' }), { PATH: 'p' });
});

test('addExamples copies the fixtures that exist and leaves an existing example alone', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  try {
    mkdirSync(path.join(root, 'e2e/fixtures/design-system'), { recursive: true });
    writeFileSync(path.join(root, 'e2e/fixtures/design-system/a.txt'), 'a');
    addExamples(root);
    addExamples(root);
    assert.ok(existsSync(path.join(root, 'test-artifacts/design-system/sample/a.txt')));
    assert.ok(!existsSync(path.join(root, 'test-artifacts/page')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runningServer needs a live process and an address that answers', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  const server = createServer((request, response) => response.end());
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    assert.equal(await runningServer(root), null);
    const state = path.join(root, 'test-artifacts/.home/daemon');
    mkdirSync(state, { recursive: true });
    const write = (pid) => writeFileSync(path.join(state, 'daemon.json'), JSON.stringify({ pid, url }));
    write(process.pid);
    assert.equal(await runningServer(root), process.pid);
    write(2 ** 30);
    assert.equal(await runningServer(root), null);
    // The pid now belongs to something else: it is alive, but nothing answers at the address.
    await new Promise((done) => server.close(done));
    write(process.pid);
    assert.equal(await runningServer(root), null);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('removeCheckout deletes only a folder this script made', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'oa-preview-'));
  try {
    assert.equal(removeCheckout(root), false);
    mkdirSync(path.join(root, 'checkout/node_modules'), { recursive: true });
    assert.throws(() => removeCheckout(root), /not made by this script/);
    writeFileSync(path.join(root, 'preview-folder'), '');
    assert.equal(removeCheckout(root), true);
    assert.ok(!existsSync(path.join(root, 'checkout')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('freePort skips a port that is taken', async () => {
  const taken = createServer();
  await new Promise((done) => taken.listen(0, '127.0.0.1', done));
  const { port } = taken.address();
  try {
    assert.notEqual(await freePort(port), port);
  } finally {
    taken.close();
  }
});
