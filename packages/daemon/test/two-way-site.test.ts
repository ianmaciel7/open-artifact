/**
 * A site that offers both ways of sharing, its live artifacts on another origin (as the official site): a fake share
 * service whose discovery document names a fake Link host's origin for `live.api`.
 *
 * - one site, signed in for each way at its own origin (`SiteView.accounts`, `liveUrl`);
 * - the account's capabilities: `upgrade_required` with the upgrade address when the plan has no live artifacts, the
 *   host's `hello` winning over the service's `me`, and "anyone signed in with the link" (`guests: false`);
 * - turning a snapshot into a live artifact and back (`shares.start` with the other `sync`): the snapshot's link
 *   redirects (`live_url`), one card, an older service's refusal as a warning, each failure point of the way back,
 *   stopping a turned share, and a plan that changed (`locked`);
 * - a library folder shared to the live site (`link.folders`): its artifacts published first, the tree, its sharing
 *   from here, a connection without the `share` scope, stopping, and every folder write behind the origin check;
 * - the fixups: `share --status --site`, `site --agent-may-publish`,
 *   `site remove` turning automatic publishing off, `share --auto/--copy/--refresh --site`, the plain-http refusal's
 *   `insecureHttp`, and a Link site named by its `hello`.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import {
  LIBRARY_ROUTES,
  SHARES_ROUTES,
  SITES_ROUTES,
  type DaemonState,
  type FolderShareFacts,
  type FolderShareStatus,
  type FolderView,
  type ShareFacts,
  type ShareSiteView,
  type SharesView,
  type SiteSignInResult,
  type SiteSignInStart,
  type SitesView,
} from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { checkHost } from '../src/remote.ts';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';
import { FakeHost } from './fake-host.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

let service: FakeShareServer;
let old: FakeShareServer;
let host: FakeHost;
let named: FakeHost;
let daemon: Daemon;
let state: DaemonState;

type Answer<T> = T & { code?: string; message?: string; fix?: string; current?: unknown };

const call = <T>(name: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string>): Promise<Answer<T>> =>
  api<Answer<T>>(state, name, body, { ...(query ? { query } : {}), ...(headers ? { headers } : {}) });

const AGENT = { 'X-Open-Artifacts-Agent': 'claude-code%20session%20s1' };
const saved = (): Record<string, any> => (existsSync(files.settings()) ? JSON.parse(readFileSync(files.settings(), 'utf8')) : {});

function artifact(title: string): string {
  const root = tempDir('open-artifacts-two-way-');
  writeFileSync(join(root, 'index.json'), JSON.stringify({ title }));
  return daemon.store.create({ root, type: 'slides', title }).id;
}

const card = (view: SharesView, site: string): ShareSiteView => [...view.sites, ...view.lingering].find((c) => c.site.id === site)!;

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

/** Waits for a sign-in started by `sites.signin` or `sites.add`, approving it with `approve`. */
async function finish(site: string, approve: () => boolean | void): Promise<void> {
  await until(() => approve() !== false);
  let result: Answer<SiteSignInResult>;
  do result = await call<SiteSignInResult>(SITES_ROUTES.addWait, { site, ms: 5000 });
  while (result.status === 'pending');
  assert.equal(result.status, 'done', JSON.stringify(result));
}

/** Approves the Link host's waiting device sign-in. */
const approveLink = (at: FakeHost) => (): boolean => {
  const device = at.lastDevice();
  if (!device || device.state !== 'pending') return false;
  device.state = 'approved';
  return true;
};

/** Reads the official site again: its discovery document, `me` and `hello`. */
const fresh = (): Promise<Answer<SitesView>> => call<SitesView>(SITES_ROUTES.list, undefined, { fresh: '1' });

const LIVE_CAPS = { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], people: ['user', 'email'], folders: true };

before(async () => {
  host = await new FakeHost().start();
  host.share = true;
  host.folders = true;
  service = await startFakeShareServer({
    discovery: (origin: string) => ({
      open_artifacts: 1,
      site: { name: 'Official', account_url: `${origin}/account` },
      snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, folders: true },
      // The live artifacts are on another origin: the Link endpoint.
      live: { protocol: 1, api: `${host.url}/api/open-artifacts.link.`, ...LIVE_CAPS },
    }),
  });
  old = await startFakeShareServer({ liveUrl: false });
  named = await new FakeHost().start();
  named.siteName = 'Kim’s Lab';
  process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = service.origin;
  const shellDir = tempDir('open-artifacts-shell-');
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: `${shellDir}/no-home`, browse: () => true });
  state = (await readDaemon())!;
});

after(async () => {
  daemon?.close();
  host?.close();
  named?.close();
  await service?.close();
  await old?.close();
});

test('one site, two origins: signed in for each way where it lives, the Link endpoint from live.api', async () => {
  let started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'official', sync: 'snapshot', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await finish('official', () => service.approve());
  started = await call<SiteSignInStart>(SITES_ROUTES.signIn, { site: 'official', sync: 'live', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  // The second approval is at the live origin.
  assert.equal(started.liveUrl, host.url);
  assert.ok(started.verification_uri.startsWith(host.url), started.verification_uri);
  await finish('official', approveLink(host));
  const view = await fresh();
  const official = view.sites.find((s) => s.id === 'official')!;
  // One site, not a second one for the Link endpoint.
  assert.deepEqual(
    view.sites.map((s) => s.id),
    ['local', 'official'],
  );
  assert.equal(official.url, service.origin);
  assert.equal(official.liveUrl, host.url);
  assert.equal(official.accounts?.snapshot?.name, 'Pat');
  assert.equal(official.accounts?.live?.name, 'Kim');
  assert.ok(official.caps.live && official.caps.snapshot);
  assert.deepEqual(official.signedIn.sort(), ['live', 'snapshot']);
});

test('a plan without live artifacts: upgrade_required with the address, nothing sent; hello wins over me', async () => {
  const id = artifact('Paid feature');
  const upgrade = { url: `${service.origin}/upgrade`, live: true };
  service.setCapabilities({ live: null, upgrade });
  await fresh();
  let answer = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(answer.code, 'upgrade_required', JSON.stringify(answer));
  assert.deepEqual(answer.current, { url: upgrade.url });
  assert.match(answer.fix ?? '', /\/upgrade/);
  assert.equal(host.artifacts.has(id), false);
  // The command line: one sentence, then the address.
  const run = await cli(['share', id, '--site', 'official', '--sync', 'live', '--yes']);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /Live artifacts on official need another plan/);
  assert.ok(run.stderr.includes(upgrade.url), run.stderr);
  // Once the host says the account has live artifacts, its word wins over the service's.
  host.capabilities = { live: LIVE_CAPS };
  await fresh();
  answer = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(answer.code, undefined, JSON.stringify(answer));
  assert.ok(host.artifacts.has(id));
  // And the host saying none wins too.
  host.capabilities = { live: null, upgrade };
  service.setCapabilities(undefined);
  await fresh();
  assert.equal((await call(SHARES_ROUTES.start, { id: artifact('Paid again'), site: 'official', sync: 'live' })).code, 'upgrade_required');
  // Already live there: the site keeps it read-only; nothing changes by itself, and turning it back is offered.
  const view = await call<SharesView>(SHARES_ROUTES.get, undefined, { id });
  const target = card(view, 'official').target!;
  assert.equal(target.sync, 'live');
  assert.equal(target.locked?.code, 'upgrade_required');
  // What the person reads names the site by its name, not its id.
  assert.match(target.locked?.message ?? '', /^Official keeps it read-only/);
  assert.equal(target.locked?.url, upgrade.url);
  assert.equal(target.locked?.snapshot, true);
  assert.match(target.locked?.fix ?? '', new RegExp(`share ${id} --site official --sync snapshot`));
  assert.ok(daemon.store.get(id)!.remote);
  const status = await cli(['share', id, '--status', '--site', 'official']);
  assert.match(status.stdout, /keeps it read-only/);
  assert.match(status.stdout, /--sync snapshot/);
  host.capabilities = null;
  await fresh();
  assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official').target!.locked, undefined);
});

test('anyone signed in with the link: guests false on the target and in the facts', async () => {
  host.guests = false;
  await fresh();
  const id = artifact('Members only');
  const facts = await call<ShareFacts>(SHARES_ROUTES.facts, undefined, { id, site: 'official', sync: 'live' });
  assert.equal(facts.live?.guests, false);
  const view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(card(view, 'official').target!.guests, false);
  host.guests = true;
  await fresh();
  assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official').target!.guests, true);
});

test('a snapshot turned into a live artifact: its link redirects there, one card shows both', async () => {
  const id = artifact('Turned live');
  let view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  const snapshot = daemon.store.get(id)!.share!;
  await call(SHARES_ROUTES.settings, { id, site: 'official', auto: true });
  // The confirmation says what changes.
  const facts = await call<ShareFacts>(SHARES_ROUTES.facts, undefined, { id, site: 'official', sync: 'live' });
  assert.equal(facts.convert?.from, 'snapshot');
  assert.equal(facts.convert?.to, 'live');
  assert.equal(facts.convert?.url, snapshot.url);
  assert.ok(facts.convert!.steps.some((step) => step.includes('redirects')));
  // An agent's session cannot.
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' }, undefined, AGENT)).code, 'not_granted');
  view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.warnings, undefined);
  const record = daemon.store.get(id)!;
  assert.ok(record.remote);
  assert.equal(record.share?.live_url, record.remote!.url);
  // Its automatic updates stop: the live artifact is the original now.
  assert.equal(record.share?.auto, false);
  assert.equal(service.shares.get(snapshot.id)?.live_url, record.remote!.url);
  const target = card(view, 'official').target!;
  assert.equal(target.sync, 'live');
  assert.equal(target.redirectedFrom, snapshot.url);
  // A list shows it once.
  const listed = (await call<{ shares: Array<{ artifact: string | null; target: { site: string; sync: string } }> }>(SHARES_ROUTES.list, undefined, { site: 'official' })).shares.filter((s) => s.artifact === id);
  assert.deepEqual(
    listed.map((s) => s.target.sync),
    ['live'],
  );
  // Read again from the service: still redirecting.
  await call(SHARES_ROUTES.refresh, { id, site: 'official' });
  assert.equal(daemon.store.get(id)!.share?.live_url, record.remote!.url);
});

test('and back into a snapshot: the latest, a new revision, the redirect ends, then the live artifact goes', async () => {
  const id = daemon.store.list().find((r) => r.title === 'Turned live')!.id;
  const snapshot = daemon.store.get(id)!.share!;
  const contentBefore = service.shares.get(snapshot.id)!.live!.id;
  // Someone edits it on the site: that is what the new revision has.
  host.edit(id, 'index.json', JSON.stringify({ title: 'Turned live', edited: 'on the site' }));
  const facts = await call<ShareFacts>(SHARES_ROUTES.facts, undefined, { id, site: 'official', sync: 'snapshot' });
  assert.equal(facts.convert?.from, 'live');
  assert.equal(facts.convert?.to, 'snapshot');
  assert.equal(facts.convert?.url, snapshot.url);
  const view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  const record = daemon.store.get(id)!;
  assert.equal(record.remote, null);
  assert.equal(record.share?.id, snapshot.id);
  assert.equal(record.share?.live_url, undefined);
  assert.equal(service.shares.get(snapshot.id)?.live_url, null);
  assert.notEqual(service.shares.get(snapshot.id)!.live!.id, contentBefore);
  assert.match(readFileSync(join(record.root, 'index.json'), 'utf8'), /on the site/);
  assert.equal(host.artifacts.has(id), false);
  const target = card(view, 'official').target!;
  assert.equal(target.sync, 'snapshot');
  assert.equal(target.url, snapshot.url);
});

test('back into a snapshot, each failure: it stops there, says what was done, and never redirects to nothing', async () => {
  const id = artifact('Failing back');
  await call(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  assert.equal((await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' })).code, undefined);
  const shareId = daemon.store.get(id)!.share!.id;
  const back = (): Promise<Answer<SharesView>> => call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  // 1. The latest cannot be brought from the site.
  host.setOffline(true);
  let answer = await back();
  host.setOffline(false);
  assert.ok(answer.code, JSON.stringify(answer));
  assert.match(answer.message ?? '', /Nothing was changed/);
  assert.deepEqual(answer.current, { step: 'pull', done: [] });
  assert.ok(daemon.store.get(id)!.remote);
  assert.ok(daemon.store.get(id)!.share!.live_url);
  // 2. The new revision fails.
  service.failNext('POST', /\/contents$/, { status: 403, code: 'forbidden', message: 'The service refused.' });
  answer = await back();
  assert.equal(answer.code, 'forbidden', JSON.stringify(answer));
  assert.match(answer.message ?? '', /send a new revision/);
  assert.deepEqual(answer.current, { step: 'send', done: ['pull'] });
  assert.match(answer.message ?? '', /Done: the latest was brought/);
  assert.ok(daemon.store.get(id)!.remote);
  assert.ok(service.shares.get(shareId)!.live_url);
  // 3. The redirect cannot be ended: the live artifact stays, so the link never points at nothing.
  service.failNext('PATCH', new RegExp(`/api/v1/shares/${shareId}$`), { status: 403, code: 'forbidden', message: 'The service refused.' });
  answer = await back();
  assert.equal(answer.code, 'forbidden', JSON.stringify(answer));
  assert.match(answer.message ?? '', /stop the snapshot link redirecting/);
  assert.deepEqual(answer.current, { step: 'unredirect', done: ['pull', 'send'] });
  assert.ok(daemon.store.get(id)!.remote);
  assert.ok(host.artifacts.has(id));
  assert.ok(service.shares.get(shareId)!.live_url);
  // 4. Taking it off the site fails: the link no longer redirects, the live artifact is still there.
  host.failUnpublish = 1;
  answer = await back();
  assert.equal(answer.code, 'server_failed', JSON.stringify(answer));
  assert.match(answer.message ?? '', /take the live artifact off official/);
  assert.deepEqual(answer.current, { step: 'unpublish', done: ['pull', 'send', 'unredirect'] });
  assert.match(answer.message ?? '', /the snapshot link no longer redirects/);
  assert.equal(service.shares.get(shareId)!.live_url, null);
  assert.ok(daemon.store.get(id)!.remote);
  // The same command again finishes it.
  answer = await back();
  assert.equal(answer.code, undefined, JSON.stringify(answer));
  assert.equal(daemon.store.get(id)!.remote, null);
  assert.equal(host.artifacts.has(id), false);
});

test('stopping a turned share: the snapshot link goes first, then the live artifact', async () => {
  const id = artifact('Turned and stopped');
  await call(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  await call(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  const shareId = daemon.store.get(id)!.share!.id;
  const view = await call<SharesView>(SHARES_ROUTES.stop, { id, site: 'official' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(service.shares.get(shareId)!.status, 'revoked');
  assert.equal(host.artifacts.has(id), false);
  const record = daemon.store.get(id)!;
  assert.equal(record.share, null);
  assert.equal(record.remote, null);
});

test('a service from before live_url: the live share stands, said as a warning; the snapshot link stays', async () => {
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: old.origin, name: 'older', browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await finish('older', () => old.approve());
  const id = artifact('Older service');
  assert.equal((await call(SHARES_ROUTES.start, { id, site: 'older', sync: 'snapshot' })).code, undefined);
  const snapshot = daemon.store.get(id)!.share!;
  // Asked to redirect its link, the older service refuses: nothing is kept.
  const hub = (daemon as unknown as { webShare: { setLiveUrl(id: string, url: string | null): Promise<unknown> } }).webShare;
  await assert.rejects(hub.setLiveUrl(id, `${host.url}/a/${id}`), (error: { code?: string; message?: string }) => error.code === 'unsupported' && /older/.test(error.message ?? ''));
  assert.equal(daemon.store.get(id)!.share?.live_url, undefined);
  assert.equal(old.shares.get(snapshot.id)?.live_url, undefined);
  assert.equal((await call(SHARES_ROUTES.stop, { id, site: 'older' })).code, undefined);
});

test('a live site that offers both: an older service turns the snapshot live with a warning', async () => {
  // The official service, made older for one request: a 400 to the redirect.
  const id = artifact('Warned');
  await call(SHARES_ROUTES.start, { id, site: 'official', sync: 'snapshot' });
  const snapshot = daemon.store.get(id)!.share!;
  service.failNext('PATCH', new RegExp(`/api/v1/shares/${snapshot.id}$`), { status: 400, code: 'invalid_request', message: 'Unknown field: live_url.' });
  const view = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.warnings?.length, 1);
  assert.match(view.warnings![0]!, /older than redirecting/);
  // The same, with a code a client can say in its own words.
  assert.deepEqual(view.warningDetails, [{ code: 'redirect_unsupported', message: view.warnings![0]! }]);
  assert.ok(daemon.store.get(id)!.remote);
  assert.equal(daemon.store.get(id)!.share?.live_url, undefined);
  // Both stand, on one site: the card shows the live one, the list both.
  assert.equal(card(view, 'official').target!.sync, 'live');
  assert.equal(card(view, 'official').target!.redirectedFrom, undefined);
  // The same command again tells the service again (it takes it now).
  const again = await call<SharesView>(SHARES_ROUTES.start, { id, site: 'official', sync: 'live' });
  assert.equal(again.warnings, undefined);
  assert.equal(again.warningDetails, undefined);
  assert.equal(card(again, 'official').target!.redirectedFrom, snapshot.url);
});

test('a library folder shared to the live site: its artifacts published first, the tree, its sharing, stopping', async () => {
  const R = LIBRARY_ROUTES;
  const live = artifact('Live member');
  const published = await call<SharesView>(SHARES_ROUTES.start, { id: live, site: 'official', sync: 'live' });
  assert.equal(published.code, undefined, JSON.stringify(published));
  const top = (await call<{ folder: FolderView }>(R.foldersCreate, { name: 'Live set', description: 'On the site' })).folder;
  const sub = (await call<{ folder: FolderView }>(R.foldersCreate, { name: 'Part two', parentId: top.id })).folder;
  await call(R.foldersMove, { kind: 'artifact', id: live, to: top.id });
  const fresh_ = artifact('Not live yet');
  await call(R.foldersMove, { kind: 'artifact', id: fresh_, to: sub.id });
  const facts = await call<FolderShareFacts>(R.foldersShareFacts, undefined, { id: top.id, site: 'official', sync: 'live' });
  assert.equal(facts.sync, 'live');
  assert.equal(facts.can_share, true, JSON.stringify(facts));
  assert.deepEqual(facts.reused, [live]);
  assert.deepEqual(facts.publishes, [fresh_]);
  // Unset: the first the site offers (live).
  assert.equal((await call<FolderShareFacts>(R.foldersShareFacts, undefined, { id: top.id, site: 'official' })).sync, 'live');
  assert.equal((await call(R.foldersShare, { id: top.id, site: 'official' }, undefined, AGENT)).code, 'not_granted');
  let view = await call<FolderShareStatus>(R.foldersShare, { id: top.id, site: 'official', sync: 'live', access: 'link', role: 'viewer' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.ok(host.artifacts.has(fresh_), 'published first');
  const share = view.folder.shares!.official!;
  assert.equal(share.sync, 'live');
  const there = host.siteFolders.get(share.id)!;
  assert.equal(there.key, top.id);
  assert.equal(share.url, `${host.url}/f/${share.id}`);
  assert.equal(there.description, 'On the site');
  assert.deepEqual([...there.folders.keys()], [sub.id]);
  assert.deepEqual(new Set(there.items.map((i) => `${i.artifact}:${i.folder}`)), new Set([`${live}:null`, `${fresh_}:${sub.id}`]));
  assert.equal(host.sharing.get(share.id)?.access, 'link');
  assert.equal(view.live?.official?.manage, 'here');
  // Sent again: the same folder there.
  view = await call<FolderShareStatus>(R.foldersShare, { id: top.id, site: 'official', update: true });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(view.folder.shares!.official!.id, share.id);
  assert.equal([...host.siteFolders.values()].filter((f) => f.key === top.id).length, 1);
  // Moved out by the person (confirmed): the next put names it in `remove`, the site takes it out, and it is no longer a member.
  const out = await call<{ preview?: { digest: string } }>(R.foldersMove, { kind: 'artifact', id: live, to: null });
  assert.equal(out.code, 'move_preview_required', JSON.stringify(out));
  assert.equal((await call(R.foldersMove, { kind: 'artifact', id: live, to: null, confirm: out.preview!.digest })).code, undefined);
  await until(() => host.removedFromFolders.includes(live), 10_000);
  assert.ok(!there.items.some((i) => i.artifact === live));
  await until(async () => (await call<{ folders: FolderView[] }>(R.folders)).folders.find((f) => f.id === top.id)!.shares!.official!.members[live] === undefined, 10_000);
  const lastPut = host.folderPuts.at(-1)!;
  assert.deepEqual(lastPut.remove, [live]);
  // Sent again: nothing more to remove.
  await call(R.foldersShare, { id: top.id, site: 'official', update: true });
  assert.equal(host.folderPuts.at(-1)!.remove, undefined);
  assert.ok(host.artifacts.has(live), 'it stays live on the site');
  await call(R.foldersMove, { kind: 'artifact', id: live, to: top.id, confirm: (await call<{ preview?: { digest: string } }>(R.foldersMove, { kind: 'artifact', id: live, to: top.id })).preview!.digest, publish: true });
  await until(() => there.items.some((i) => i.artifact === live), 10_000);
  // The Share panel of an artifact in it names the folder.
  const panel = await call<SharesView>(SHARES_ROUTES.get, undefined, { id: fresh_ });
  assert.deepEqual(card(panel, 'official').target?.folders, [{ id: top.id, name: 'Live set' }]);
  // Its sharing, changed from here.
  view = await call<FolderShareStatus>(R.foldersShareSettings, { id: top.id, site: 'official', sharing: { access: 'restricted' } });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(host.sharing.get(share.id)?.access, 'restricted');
  // Shared there already as live: snapshots are refused, not mixed.
  assert.equal((await call(R.foldersShare, { id: top.id, site: 'official', sync: 'snapshot' })).code, 'conflict');
  // A connection without the `share` scope: connect again.
  const scopes = new Map(host.scopes);
  for (const key of host.scopes.keys()) host.scopes.set(key, ['link']);
  const refused = await call(R.foldersShareSettings, { id: top.id, site: 'official', sharing: { access: 'link' } });
  assert.equal(refused.code, 'scope_missing', JSON.stringify(refused));
  assert.match(refused.fix ?? '', /open-artifacts site login official/);
  for (const [key, value] of scopes) host.scopes.set(key, value);
  // Stopping: no longer the computer's folder there; its artifacts stay live.
  view = await call<FolderShareStatus>(R.foldersShareStop, { id: top.id, site: 'official' });
  assert.equal(view.code, undefined, JSON.stringify(view));
  assert.equal(there.key, null);
  assert.equal(view.folder.shares?.official, undefined);
  assert.ok(host.artifacts.has(live) && host.artifacts.has(fresh_));
});

test('sharing a folder, and moving into a shared one, come from the command line or the daemon’s own pages', async () => {
  const R = LIBRARY_ROUTES;
  const evil = { Origin: 'http://evil.example' };
  const mine = (await call<{ folder: FolderView }>(R.foldersCreate, { name: 'Mine' })).folder;
  for (const headers of [evil, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await call(R.foldersShare, { id: mine.id, site: 'official' }, undefined, headers)).code, 'not_granted');
    assert.equal((await call(R.foldersShareStop, { id: mine.id, site: 'official' }, undefined, headers)).code, 'not_granted');
  }
  const shared = await call<FolderShareStatus>(R.foldersShare, { id: mine.id, site: 'official', sync: 'live' });
  assert.equal(shared.code, undefined, JSON.stringify(shared));
  const moved = artifact('Moved from a page');
  assert.equal((await call(R.foldersMove, { kind: 'artifact', id: moved, to: mine.id }, undefined, evil)).code, 'not_granted');
  assert.equal((await call(R.foldersMove, { kind: 'artifact', id: moved, to: mine.id })).code, 'move_preview_required');
  // Reads stay open.
  assert.ok(Array.isArray((await call<{ folders: FolderView[] }>(R.folders, undefined, undefined, evil)).folders));
  assert.equal((await call(R.foldersShareStatus, undefined, { id: mine.id }, evil)).code, 'not_granted', 'a sharing read is the person’s pages’ too');
  await call(R.foldersShareStop, { id: mine.id, site: 'official' });
});

test('automatic sharing: the card of the site it goes to says it waits, then that it failed and why; gone once shared', async () => {
  assert.equal((await call(SITES_ROUTES.settings, { autoShare: 'auto' })).code, undefined);
  try {
    const id = artifact('Shared by itself');
    // Not waiting: nothing said.
    assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official').autoShare, undefined);
    host.setOffline(true);
    assert.equal(daemon.link.created(daemon.store.require(id)), true);
    const first = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official');
    assert.equal(first.target, null);
    assert.ok(first.autoShare, JSON.stringify(first));
    await until(async () => card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official').autoShare?.state === 'failed', 10_000);
    const failed = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official').autoShare!;
    assert.ok(failed.message, JSON.stringify(failed));
    assert.ok(failed.code, JSON.stringify(failed));
    // Only on that site's card.
    assert.equal(card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'local').autoShare, undefined);
    host.setOffline(false);
    await until(() => !!daemon.store.get(id)?.remote, 20_000);
    const done = card(await call<SharesView>(SHARES_ROUTES.get, undefined, { id }), 'official');
    assert.equal(done.autoShare, undefined);
    assert.equal(done.target?.sync, 'live');
  } finally {
    host.setOffline(false);
    await call(SITES_ROUTES.settings, { autoShare: 'manual' });
  }
});

test('the command line: --status --site, --agent-may-publish, --auto/--copy/--refresh --site, site remove', async () => {
  const id = artifact('Command line');
  let run = await cli(['share', id, '--site', 'official', '--sync', 'snapshot', '--yes', '--no-copy', '--auto', 'on']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(daemon.store.get(id)!.share?.allow_copy, false);
  assert.equal(daemon.store.get(id)!.share?.auto, true);
  run = await cli(['share', id, '--site', 'official', '--auto', 'off']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Automatic updates off/);
  assert.equal(daemon.store.get(id)!.share?.auto, false);
  run = await cli(['share', id, '--site', 'official', '--copy']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(daemon.store.get(id)!.share?.allow_copy, true);
  run = await cli(['share', id, '--refresh', '--site', 'official']);
  assert.equal(run.code, 0, run.stderr);
  // --status --site: that site only; without it, every site.
  run = await cli(['share', id, '--status', '--site', 'official']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /official\tsnapshot\tshared/);
  assert.doesNotMatch(run.stdout, /^\s+local\t/m);
  run = await cli(['share', id, '--status', '--site', 'local']);
  assert.match(run.stdout, /^\s+local\t/m);
  assert.doesNotMatch(run.stdout, /official/);
  // Turning it into a live artifact asks first, and says what changes.
  run = await cli(['share', id, '--site', 'official', '--sync', 'live']);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /Nothing was changed/);
  assert.match(run.stderr, /redirects to the live artifact/);
  run = await cli(['share', id, '--site', 'official', '--sync', 'live', '--yes']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Turned into a live artifact on official/);
  assert.match(run.stdout, /which redirects here/);
  // --agent-may-publish: the person's, shown in site list and site show.
  run = await cli(['site', 'official', '--agent-may-publish', 'on']);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(saved().sharing.sites.official.agentMayPublish, true);
  run = await cli(['site', 'list']);
  assert.match(run.stdout, /^official\t.*agents may share/m);
  run = await cli(['site', 'show', 'official']);
  assert.match(run.stdout, /An agent's session may share there/);
  run = await cli(['site', 'official', '--agent-may-publish', 'off']);
  assert.equal(saved().sharing.sites.official.agentMayPublish, false);
  assert.equal((await call(SITES_ROUTES.settings, { site: 'official', agentMayPublish: true }, undefined, AGENT)).code, 'not_granted');
  // Removing the default site while it published by itself: said, and automatic publishing is off.
  assert.equal((await call(SITES_ROUTES.setDefault, { site: 'older' })).code, undefined);
  assert.equal((await call(SITES_ROUTES.settings, { autoShare: 'auto' })).code, undefined);
  run = await cli(['site', 'remove', 'older', '--force']);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Automatic publishing is off now/);
  assert.equal(saved().sharing.autoShare, 'manual');
});

test('the plain-http refusal says insecureHttp; a Link site takes the name its hello gives', async () => {
  assert.throws(
    () => checkHost('http://203.0.113.7'),
    (error: { code?: string; current?: unknown }) => error.code === 'invalid_argument' && (error.current as { insecureHttp?: boolean })?.insecureHttp === true,
  );
  const started = await call<SiteSignInStart>(SITES_ROUTES.add, { url: named.url, browse: false });
  assert.equal(started.code, undefined, JSON.stringify(started));
  await finish(started.site, approveLink(named));
  await until(async () => (await fresh()).sites.find((s) => s.id === started.site)?.name === 'Kim’s Lab');
});
