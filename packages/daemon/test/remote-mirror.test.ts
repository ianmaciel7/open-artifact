/**
 * Local-first with a (fake) cloud site: the offline copy of a site (`sharing.sites.<name>.mirror`) brings what was made
 * on the site to this computer and keeps it in sync both ways; deletes reach the other side's trash, and a put-back
 * comes home; a spent daily quota (D1's free tier) pauses writes until it resets while reads and pulls go on, and
 * nothing made here is lost; a delete made while the site is away survives a restart of the daemon.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { type DaemonState } from '@openartifactsai/protocol';
import { archiveEntries, writeZip } from '../../type-server/src/archive.ts';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import type { RemoteStatus } from '../src/link.ts';
import { FakeHost } from './fake-host.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

/** The command line, against this test's daemon. */
function cli(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, OPEN_ARTIFACTS_BROWSER: 'none' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout, stderr });
    });
  });
}

process.env.OPEN_ARTIFACTS_LINK_RETRY_MS = '40';
process.env.OPEN_ARTIFACTS_LINK_RESCAN_MS = '300';

let daemon: Daemon;
let state: DaemonState;
let host: FakeHost;
let typeServer: Server;
const shellDir = tempDir('open-artifacts-shell-');
const homeDir = tempDir('open-artifacts-no-home-');

/** The `card` URL type's server: it zips the artifact's folder (what a publish sends). */
function fakeTypeServer(): Promise<number> {
  typeServer = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/card/__open-artifacts/archive') {
        const record = daemon.store.get(url.searchParams.get('id') ?? '');
        if (!record) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'not_found', message: 'no artifact' }));
        }
        const chunks: Buffer[] = [];
        await writeZip(await archiveEntries(record.root), async (chunk) => void chunks.push(chunk));
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        return res.end(Buffer.concat(chunks));
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 'not_found', message: 'no such route' }));
    })();
  });
  return new Promise((done) => typeServer.listen(0, '127.0.0.1', () => done((typeServer.address() as { port: number }).port)));
}

before(async () => {
  host = await new FakeHost().start();
  const port = await fakeTypeServer();
  const dir = join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'card');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ name: 'card', description: 'The card test type.', entry: { url: `http://127.0.0.1:${port}/card/{id}`, actions: true } }));
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  host.close();
  typeServer.close();
});

const status = async (): Promise<RemoteStatus | undefined> => (await api<{ remotes: RemoteStatus[] }>(state, 'remotes')).remotes.find((r) => r.name === 'dev');
const waitFor = <T>(check: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> => until(check, ms);
const text = (id: string, path: string): string | null => {
  const record = daemon.store.get(id);
  try {
    return record ? readFileSync(join(record.root, path), 'utf8') : null;
  } catch {
    return null;
  }
};
const write = (id: string, path: string, content: string): void => writeFileSync(join(daemon.store.require(id).root, path), content);

test('signing in, then keeping an offline copy of the site', async () => {
  await api(state, 'remotes.add', { name: 'dev', host: host.url });
  host.lastDevice()!.state = 'approved';
  const done = await api<{ status: string }>(state, 'remotes.add.wait', { name: 'dev', ms: 5000 });
  assert.equal(done.status, 'done');
  await waitFor(() => host.streamCount === 1);
  const set = await api<{ code?: string }>(state, 'sites.settings', { site: 'dev', mirror: true });
  assert.equal(set.code, undefined, JSON.stringify(set));
  assert.equal((await status())?.mirror?.copies, 0);
});

test('an artifact made on the site (a hosted agent) comes to this computer, linked, once', async () => {
  host.make('art_mirror00000001', 'card', 'Made on the web', { 'index.html': '<h1>from the web</h1>' });
  // No event named it: Sync now finds it in the site's list.
  const synced = await api<{ synced: string[]; artifacts: number }>(state, 'remotes.sync', { name: 'dev' });
  assert.deepEqual(synced.synced, ['dev']);
  const record = daemon.store.get('art_mirror00000001');
  assert.ok(record, 'copied under its id on the site');
  assert.equal(record.remote?.name, 'dev');
  assert.equal(record.title, 'Made on the web');
  assert.equal(text(record.id, 'index.html'), '<h1>from the web</h1>');
  // More passes copy nothing again.
  await api(state, 'remotes.sync', {});
  await api(state, 'remotes.sync', {});
  assert.equal(host.exports.filter((id) => id === record.id).length, 1, 'exported once');
  assert.equal(daemon.store.list().filter((r) => r.id === record.id).length, 1);
  assert.equal((await status())?.mirror?.copies, 1);
  // Local-first: the copy opens here while the site answers, with no sign-in to the site (an app window may have none).
  const page = await fetch(new URL(`/a/${record.id}`, state.url), { redirect: 'manual' });
  assert.equal(page.status, 200, 'the working copy, not a redirect to the site');
  await page.body?.cancel();
});

test('one made on the site while this computer listens comes by its event, without Sync now', async () => {
  host.make('art_mirror00000002', 'card', 'Second', { 'index.html': '<p>two</p>' });
  host.emit({ type: 'files', artifact: 'art_mirror00000002', author: 'agent:hosted', paths: ['index.html'] });
  await waitFor(() => daemon.store.get('art_mirror00000002')?.remote?.name === 'dev');
  assert.equal(text('art_mirror00000002', 'index.html'), '<p>two</p>');
});

test('edits both ways, and while the site is away the edit made here waits and then goes up', async () => {
  const id = 'art_mirror00000001';
  host.edit(id, 'index.html', '<h1>edited on the web</h1>');
  await waitFor(() => text(id, 'index.html') === '<h1>edited on the web</h1>');
  host.setOffline(true);
  write(id, 'notes.md', 'written offline');
  await waitFor(async () => (await status())?.artifacts.find((a) => a.id === id)?.pending.includes('notes.md'));
  assert.equal((await status())?.reachable, false);
  host.setOffline(false);
  await waitFor(() => host.text(id, 'notes.md') === 'written offline');
});

test('a spent daily quota pauses writes until it resets: reads and pulls go on, nothing is lost, no hammering', async () => {
  const id = 'art_mirror00000001';
  host.quotaUntil = Date.now() + 1500;
  host.quotaRefusals = 0;
  write(id, 'quota.md', 'made while the quota was spent');
  await waitFor(async () => (await status())?.writesPausedUntil);
  const paused = await status();
  assert.match(paused?.note ?? '', /daily free quota/);
  assert.equal(paused?.artifacts.find((a) => a.id === id)?.code, 'quota');
  // A change made on the site still comes down while writes wait.
  host.edit(id, 'index.html', '<h1>edited during the quota</h1>');
  await waitFor(() => text(id, 'index.html') === '<h1>edited during the quota</h1>');
  // Once the quota resets, the waiting write goes up by itself.
  await waitFor(() => host.text(id, 'quota.md') === 'made while the quota was spent', 10_000);
  assert.ok(host.quotaRefusals <= 2, `the paused client sent ${host.quotaRefusals} writes into the spent quota`);
  await waitFor(async () => !(await status())?.writesPausedUntil);
});

test('both sides edit the same file while apart: the site keeps the path, this computer\'s edit is kept aside, never lost', async () => {
  const id = 'art_mirror00000001';
  host.setOffline(true);
  write(id, 'index.html', '<h1>edited here, offline</h1>');
  host.edit(id, 'index.html', '<h1>edited there meanwhile</h1>');
  host.setOffline(false);
  await waitFor(() => text(id, 'index.html') === '<h1>edited there meanwhile</h1>');
  assert.equal(text(id, '_agent/conflicts/index.html'), '<h1>edited here, offline</h1>');
  const row = (await status())?.artifacts.find((a) => a.id === id);
  assert.deepEqual(row?.conflicts, ['index.html']);
  const dev = (await api<{ sites: Array<{ id: string; sync?: { conflicts: number } }> }>(state, 'sites')).sites.find((s) => s.id === 'dev');
  assert.equal(dev?.sync?.conflicts, 1);
});

test('a delete on the site goes to the trash here (folder kept), and a put-back there comes back here', async () => {
  const id = 'art_mirror00000002';
  const root = daemon.store.require(id).root;
  host.remove(id);
  await waitFor(() => !daemon.store.get(id) && daemon.store.trashed(id));
  assert.ok(existsSync(join(root, 'index.html')), 'the folder stays');
  host.restore(id);
  await waitFor(() => daemon.store.get(id)?.remote?.name === 'dev');
  assert.equal(daemon.store.require(id).root, root, 'put back in its own folder, not copied again');
  assert.equal(host.exports.filter((e) => e === id).length, 1);
});

test('a delete on the site keeps a copy here that has edits not sent yet: it becomes local only', async () => {
  const id = 'art_mirror00000002';
  host.quotaUntil = Date.now() + 60_000; // writes wait: the edit below cannot go up
  write(id, 'unsent.md', 'not on the site yet');
  await waitFor(async () => (await status())?.artifacts.find((a) => a.id === id)?.pending.includes('unsent.md'));
  host.remove(id);
  await waitFor(() => daemon.store.get(id) && !daemon.store.get(id)?.remote);
  assert.equal(text(id, 'unsent.md'), 'not on the site yet');
  host.quotaUntil = 0;
});

test('a delete here goes to the site trash, even when made while the site is away and the daemon restarts', async () => {
  const id = 'art_mirror00000001';
  host.setOffline(true);
  const deleted = await api<{ deleted?: string; code?: string }>(state, 'artifacts.delete', { id });
  assert.equal(deleted.deleted, id);
  assert.ok(daemon.store.trashed(id)?.remote?.deleted, 'the delete waits, written down');
  // The daemon restarts before the site is back.
  daemon.close();
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir });
  state = (await readDaemon())!;
  host.setOffline(false);
  await waitFor(() => !host.artifacts.has(id) && host.trash.has(id), 10_000);
  await waitFor(() => !daemon.store.trashed(id)?.remote);
  // And it is not copied back.
  await api(state, 'remotes.sync', {});
  assert.equal(daemon.store.get(id), null);
});

test('a removal event replayed for an artifact still on the site trashes nothing here', async () => {
  const id = 'art_mirror00000004';
  host.make(id, 'card', 'Still there', { 'index.html': '<p>4</p>' });
  await api(state, 'remotes.sync', { name: 'dev' });
  assert.equal(daemon.store.get(id)?.remote?.name, 'dev');
  host.emit({ type: 'artifact', artifact: id, removed: true });
  await api(state, 'remotes.sync', { name: 'dev' });
  await new Promise((done) => setTimeout(done, 400));
  assert.equal(daemon.store.get(id)?.remote?.name, 'dev', 'kept and linked');
  assert.equal(host.trash.has(id), false);
});

test('most of the site gone at once (a wrong list, another account) moves nothing to the trash here', async () => {
  const ids = Array.from({ length: 6 }, (_, i) => `art_mirror0000001${i}`);
  for (const id of ids) host.make(id, 'card', `Bulk ${id}`, { 'index.html': `<p>${id}</p>` });
  await api(state, 'remotes.sync', { name: 'dev' });
  for (const id of ids) assert.equal(daemon.store.get(id)?.remote?.name, 'dev');
  for (const id of ids) host.remove(id, false);
  await api(state, 'remotes.sync', { name: 'dev' });
  await new Promise((done) => setTimeout(done, 400));
  for (const id of ids) assert.ok(daemon.store.get(id), `${id} stays here`);
  for (const id of ids) host.restore(id);
  await api(state, 'remotes.sync', { name: 'dev' });
});

test('a spent quota that also refuses token rotation and acknowledgements: writes wait, no hammering, then go up', async () => {
  const id = 'art_mirror00000004';
  host.quotaToken = true;
  host.quotaAck = true;
  host.quotaRefusals = 0;
  host.quotaUntil = Date.now() + 1500;
  host.expireAccessTokens();
  write(id, 'token.md', 'made while tokens could not rotate');
  await waitFor(async () => (await status())?.writesPausedUntil);
  host.emit({ type: 'files', artifact: id, author: 'user:u_kim', paths: ['index.html'] });
  await waitFor(() => host.text(id, 'token.md') === 'made while tokens could not rotate', 10_000);
  assert.ok(host.quotaRefusals <= 4, `the paused client sent ${host.quotaRefusals} requests into the spent quota`);
  host.quotaToken = false;
  host.quotaAck = false;
  assert.equal(daemon.store.get(id)?.remote?.name, 'dev');
});

test('the sync line of Settings > Sharing, the command line, and turning the copy off copies nothing new', async () => {
  const before = await status();
  assert.ok(before?.mirror?.lastAt, 'a pass finished');
  assert.equal(before?.mirror?.deletes, 0);
  // The site's line in Settings > Sharing.
  const sites = await api<{ sites: Array<{ id: string; mirror?: boolean; sync?: { remote: string; pending: number; conflicts: number; lastSyncAt: string | null; mirror?: { copies: number } } }> }>(state, 'sites');
  const dev = sites.sites.find((s) => s.id === 'dev');
  assert.equal(dev?.mirror, true);
  assert.equal(dev?.sync?.remote, 'dev');
  assert.equal(dev?.sync?.pending, 0);
  assert.ok(dev?.sync?.mirror, 'the offline copy is on the line');
  // The command line: Sync now, the site's line, and the switch (the person's).
  let run = await cli(['remote', 'sync', 'dev']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /^Synced \d+ artifacts? with dev\./);
  run = await cli(['site', 'show', 'dev']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /An offline copy of your artifacts there is kept here/);
  run = await cli(['site', 'list']);
  assert.match(run.stdout, /^dev\t.*offline copy/m);
  run = await cli(['site', 'dev', '--mirror', 'off']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /No offline copy of dev is kept any more/);
  assert.equal((await status())?.mirror, undefined);
  host.make('art_mirror00000003', 'card', 'Not copied', { 'index.html': '<p>3</p>' });
  await api(state, 'remotes.sync', {});
  assert.equal(daemon.store.get('art_mirror00000003'), null);
});
