/**
 * Sharing to the web (`web-share.ts`) against a fake share service (`e2e/lib/fake-share-server.mjs`): device sign-in
 * (approved, waiting, refused, run out), a first share and updates (only what the service lacks is uploaded), retries
 * after a checksum mismatch or a dropped connection, a first share that fails being deleted, stop, refresh, automatic
 * updates (one per quiet spell, armed again at a start), `share.enabled: false`, the service's refusals coming through
 * with their code and fields, and the token never in a log line, an event or an answer.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_SETTINGS, type LibraryEvent, type OpenArtifactsSettings, type ShareSettings } from '@openartifactsai/protocol';
import { files, writeJson } from '../src/paths.ts';
import { ArtifactStore } from '../src/store.ts';
import { WebShareHub, type WebShareHubOptions } from '../src/web-share.ts';
import { startFakeShareServer, type FakeShareOptions, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const VERSION = '0.30.0';
const store = new ArtifactStore();
const servers: FakeShareServer[] = [];
const hubs: WebShareHub[] = [];

after(async () => {
  for (const hub of hubs) hub.close();
  for (const server of servers) await server.close();
});

interface Rig {
  fake: FakeShareServer;
  hub: WebShareHub;
  share: ShareSettings;
  logs: string[];
  events: LibraryEvent[];
  /** Everything the hub said or answered, to look for the token in. */
  said: () => string;
}

async function rig(fakeOptions: FakeShareOptions = {}, hubOptions: Partial<WebShareHubOptions> = {}): Promise<Rig> {
  const fake = await startFakeShareServer(fakeOptions);
  servers.push(fake);
  const share: ShareSettings = { endpoint: fake.origin };
  const logs: string[] = [];
  const events: LibraryEvent[] = [];
  const settings = (): OpenArtifactsSettings => ({ ...DEFAULT_SETTINGS, share });
  const hub = new WebShareHub({ store, settings, version: VERSION, browse: null, log: (line) => logs.push(line), emit: (e) => events.push(e), watch: false, retryMs: 5, autoDelayMs: 60, autoMinIntervalMs: 0, ...hubOptions });
  hubs.push(hub);
  return { fake, hub, share, logs, events, said: () => JSON.stringify({ logs, events }) };
}

async function signIn(r: Rig): Promise<void> {
  const started = await r.hub.signIn({ browse: false });
  assert.equal(started.opened, false);
  assert.ok(r.fake.approve());
  const done = await r.hub.signInResult(undefined, 5000);
  assert.equal(done.status, 'done');
}

function artifact(filesIn: Record<string, string>, type = 'slides'): string {
  const root = tempDir('open-artifacts-shared-');
  for (const [path, text] of Object.entries(filesIn)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return store.create({ root, type, title: 'Quarterly plan', typeRelease: '1.2.0' }).id;
}

const token = (r: Rig): string => [...r.fake.tokens.keys()][0] ?? 'no-token';

/** A JSON file the hub keeps beside the settings, `{}` while there is none. */
const readJsonFile = (path: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

test('device sign-in: waiting, approved; the token is kept in a file of its own and nowhere else', async () => {
  const r = await rig();
  const started = await r.hub.signIn({ browse: false, app: 'desktop' });
  assert.equal(started.endpoint, r.fake.origin);
  assert.match(started.user_code, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(r.fake.devices()[0]?.state, 'pending');
  assert.deepEqual((r.fake.devices()[0]?.client as { app?: string }).app, 'desktop');
  assert.deepEqual(await r.hub.signInResult(undefined, 120), { status: 'pending' });
  const waiting = await r.hub.account();
  assert.equal(waiting.signedIn, false);
  assert.equal(waiting.signIn?.user_code, started.user_code);
  r.fake.approve();
  const done = await r.hub.signInResult(undefined, 5000);
  assert.deepEqual(done, { status: 'done', user: { id: 'usr_1', name: 'Pat' } });
  const view = await r.hub.account(undefined, true);
  assert.equal(view.signedIn, true);
  assert.equal(view.user?.name, 'Pat');
  assert.equal(view.usage?.shares, 0);
  assert.equal(view.signIn, undefined);
  const stored = JSON.parse(readFileSync(files.shareAccounts(), 'utf8')) as { accounts: Record<string, { token: string }> };
  assert.equal(stored.accounts[r.fake.origin]?.token, token(r));
  if (process.platform !== 'win32') assert.equal(statSync(files.shareAccounts()).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(view).includes(token(r)), 'not in the account view');
  assert.ok(!r.said().includes(token(r)), 'not in a log line or an event');
  assert.ok(r.logs.some((l) => l === `share: signed in to ${r.fake.origin} as Pat`));
  // Every request with a token went to the endpoint itself (the fake records them all).
  assert.ok(r.fake.requests.filter((q) => q.auth).every((q) => q.path.startsWith('/api/v1/')));
});

test('device sign-in refused in the browser, or run out: thrown as denied and expired', async () => {
  const r = await rig();
  await r.hub.signIn({ browse: false });
  r.fake.deny();
  await assert.rejects(r.hub.signInResult(undefined, 5000), { code: 'denied' });
  await r.hub.signIn({ browse: false });
  r.fake.expire();
  await assert.rejects(r.hub.signInResult(undefined, 5000), { code: 'expired' });
  assert.equal((await r.hub.account()).signedIn, false);
  // A cancelled one stops polling and keeps nothing.
  await r.hub.signIn({ browse: false });
  assert.deepEqual(r.hub.cancelSignIn(), { endpoint: r.fake.origin, cancelled: true });
  r.fake.approve();
  await new Promise((done) => setTimeout(done, 150));
  assert.equal((await r.hub.account()).signedIn, false);
});

test('a first share uploads every file, sends the preview, commits and keeps the share on the record', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const r = await rig({}, { preview: () => png });
  await signIn(r);
  const id = artifact({ 'project/deck.json': '{"slides":[1]}', 'assets/a.svg': '<svg/>', 'comments.json': '[]', 'history/1.json': '{}' });
  const before = store.require(id).updatedAt;
  const facts = await r.hub.facts(id);
  assert.equal(facts.can_share, true);
  assert.equal(facts.files, 2);
  assert.equal(facts.left_out.comments, true);
  assert.equal(facts.left_out.history, 1);
  assert.equal(facts.signedIn, true);
  const view = await r.hub.share(id, { allow_copy: false });
  assert.ok(view.share);
  assert.equal(view.share.endpoint, r.fake.origin);
  assert.equal(view.share.allow_copy, false);
  assert.equal(view.share.auto, false);
  assert.equal(view.share.url, `${r.fake.origin}/a/${view.share.id}`);
  assert.match(view.share.id, /^[0-9a-f]{20}$/);
  assert.match(view.share.digest ?? '', /^[0-9a-f]{64}$/, 'the live revision is kept by its digest');
  assert.equal(r.hub.status(id).behind, false);
  assert.equal(view.progress?.phase, 'done');
  assert.equal(view.progress?.files_total, 2);
  assert.equal(view.progress?.files_done, 2);
  const record = store.require(id);
  assert.deepEqual(record.share, view.share);
  assert.equal(record.updatedAt, before, 'sharing is not an edit of the artifact');
  const live = r.fake.shares.get(view.share.id)!;
  assert.equal(live.status, 'live');
  assert.deepEqual(live.live!.files.map((f) => f.path).sort(), ['assets/a.svg', 'project/deck.json']);
  assert.deepEqual([...live.live!.preview!], [...png]);
  assert.equal(live.live!.previewType, 'image/png');
  assert.deepEqual(r.fake.uploads.map((u) => u.path).sort(), ['assets/a.svg', 'project/deck.json']);
  // Progress went out as events, ending with done.
  const progress = r.events.filter((e) => e.type === 'webshare/progress');
  assert.deepEqual([...new Set(progress.map((e) => (e as { progress: { phase: string } }).progress.phase))], ['listing', 'uploading', 'committing', 'done']);
  // Shared already: starting again is refused with how to update.
  await assert.rejects(r.hub.share(id), { code: 'conflict' });
  assert.ok(!r.said().includes(token(r)));
});

test('an update sends only what the service does not have; a quiet folder sends nothing', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2', 'c.json': '3' });
  await r.hub.share(id);
  const root = store.require(id).root;
  writeFileSync(join(root, 'b.json'), '22');
  writeFileSync(join(root, 'd.json'), '4');
  const first = r.fake.uploads.length;
  const view = await r.hub.update(id);
  assert.deepEqual(r.fake.uploads.slice(first).map((u) => u.path).sort(), ['b.json', 'd.json']);
  assert.equal(view.progress?.files_kept, 2);
  assert.equal(view.progress?.files_total, 2);
  const share = r.fake.shares.get(view.share!.id)!;
  assert.equal(view.share!.content_id, share.live!.id);
  // Nothing changed: an update has nothing to send (the service keeps every file).
  const second = r.fake.uploads.length;
  await r.hub.update(id);
  assert.equal(r.fake.uploads.length, second);
  // A file the service has under another name is not sent again either.
  writeFileSync(join(root, 'e.json'), '1');
  await r.hub.update(id);
  assert.equal(r.fake.uploads.length, second);
});

test('a checksum mismatch or a dropped connection is tried again; a failure that stays deletes the unfinished first share', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2' });
  r.fake.failNext('PUT', /\/files\/a\.json$/, { status: 422, code: 'checksum_mismatch' });
  r.fake.failNext('PUT', /\/files\/b\.json$/, { destroy: true });
  const view = await r.hub.share(id);
  assert.equal(view.share?.endpoint, r.fake.origin);
  assert.ok(r.logs.some((l) => /a\.json of .*: checksum_mismatch, trying again/.test(l)));
  assert.ok(r.logs.some((l) => /b\.json of .*: connect_failed, trying again/.test(l)));

  const other = artifact({ 'x.json': 'x' });
  r.fake.failNext('PUT', /\/files\/x\.json$/, { status: 503, code: 'server_failed', times: 10 });
  await assert.rejects(r.hub.share(other), { code: 'server_failed' });
  assert.equal(store.require(other).share ?? null, null);
  assert.equal(r.hub.status(other).progress?.phase, 'failed');
  assert.equal(r.hub.status(other).progress?.code, 'server_failed');
  // The share created for it was deleted at the service: nothing is left half made.
  const made = [...r.fake.shares.values()].filter((s) => s.title === 'Quarterly plan' && s.status !== 'live');
  assert.ok(made.length >= 1);
  assert.ok(made.every((s) => s.status === 'revoked'));
  assert.deepEqual(JSON.parse(readFileSync(files.sharePending(), 'utf8')), {});
});

test('a file that changes while it goes up starts the revision again', async () => {
  let root = '';
  const lines: string[] = [];
  const r = await rig({}, {
    log: (line) => {
      lines.push(line);
      // The first upload failed; before it is tried again, the person saves the file.
      if (/a\.json of .*trying again/.test(line)) writeFileSync(join(root, 'a.json'), '1-changed');
    },
  });
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  root = store.require(id).root;
  r.fake.failNext('PUT', /\/files\/a\.json$/, { status: 503, code: 'server_failed' });
  const view = await r.hub.share(id);
  const live = r.fake.shares.get(view.share!.id)!.live!;
  assert.equal(live.files[0]!.size, '1-changed'.length);
  // The first try's share was deleted, and a second one made.
  assert.equal(r.fake.requests.filter((q) => q.method === 'POST' && q.path === '/api/v1/shares').length, 2);
  assert.equal([...r.fake.shares.values()].filter((s) => s.status === 'revoked').length, 1);
});

test('stop: the share is deleted at the service and forgotten here; stopping again says it is not shared', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const { share } = await r.hub.share(id);
  const view = await r.hub.stop(id);
  assert.equal(view.share, null);
  assert.equal(r.fake.shares.get(share!.id)?.status, 'revoked');
  assert.equal(store.require(id).share, null);
  await assert.rejects(r.hub.stop(id), { code: 'not_found' });
  // Stopped elsewhere: refresh forgets it too.
  const again = await r.hub.share(id);
  r.fake.shares.get(again.share!.id)!.status = 'revoked';
  const refreshed = await r.hub.refresh(id);
  assert.equal(refreshed.share, null);
  assert.equal(refreshed.remote?.status, 'revoked');
});

test('settings: the copy button goes to the service; auto is kept on the record', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const { share } = await r.hub.share(id);
  let view = await r.hub.settings(id, { allow_copy: false });
  assert.equal(view.share?.allow_copy, false);
  assert.equal(r.fake.shares.get(share!.id)?.allow_copy, false);
  view = await r.hub.settings(id, { auto: true });
  assert.equal(view.share?.auto, true);
  assert.equal(view.auto.on, true);
  assert.ok(view.auto.next_at, 'turning it on schedules a check');
  view = await r.hub.settings(id, { auto: false });
  assert.equal(view.auto.on, false);
  assert.equal(view.auto.next_at, null);
});

test('automatic updates: one update after the folder goes quiet, nothing when nothing changed, armed again at a start', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  await r.hub.settings(id, { auto: true });
  const contents = (): number => r.fake.requests.filter((q) => q.method === 'POST' && /\/contents$/.test(q.path)).length;
  // Turned on with nothing changed: the check finds nothing to send.
  await until(() => r.hub.status(id).auto.next_at === null && !r.hub.busy(), 3000);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(contents(), 0);
  // Three changes in a row: one update, once quiet.
  const root = store.require(id).root;
  for (const text of ['2', '3', '4']) {
    writeFileSync(join(root, 'a.json'), text);
    r.hub.touched(id);
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.equal(contents(), 0, 'not while it keeps changing');
  await until(() => contents() === 1, 3000);
  await until(() => !r.hub.busy(), 3000);
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(contents(), 1);
  const share = store.require(id).share!;
  assert.equal(r.fake.shares.get(share.id)!.live!.files[0]!.size, 1);

  // A daemon that starts again arms it, and sends a change made while it was not running.
  r.hub.close();
  // Same size, and the time put back: only the bytes say it changed (the record keeps the live revision's digest).
  const before = statSync(join(root, 'a.json'));
  writeFileSync(join(root, 'a.json'), '5');
  utimesSync(join(root, 'a.json'), before.atime, before.mtime);
  const hub = new WebShareHub({ store, settings: () => ({ ...DEFAULT_SETTINGS, share: { endpoint: r.fake.origin } }), version: VERSION, browse: null, log: () => undefined, watch: false, retryMs: 5, autoDelayMs: 60 });
  hubs.push(hub);
  hub.start();
  assert.ok(hub.status(id).auto.next_at);
  await until(() => contents() === 2, 3000);
  await until(() => !hub.busy() && store.require(id).share!.content_id !== share.content_id, 3000);
  assert.equal(r.fake.shares.get(share.id)!.live!.files[0]!.sha256, createHash('sha256').update('5').digest('hex'));
  assert.equal(hub.status(id).behind, false);
  // Started again with nothing changed: nothing is sent.
  hub.close();
  const third = new WebShareHub({ store, settings: () => ({ ...DEFAULT_SETTINGS, share: { endpoint: r.fake.origin } }), version: VERSION, browse: null, log: () => undefined, watch: false, retryMs: 5, autoDelayMs: 60 });
  hubs.push(third);
  third.start();
  await new Promise((done) => setTimeout(done, 250));
  assert.equal(contents(), 2, 'an unchanged folder is not sent again after a restart');
  third.close();
});

test('a share kept without a digest (an older record) counts as changed once', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  const { digest: _digest, ...older } = store.require(id).share!;
  store.update(id, { share: older });
  assert.equal(r.hub.status(id).behind, true);
  const contents = () => r.fake.requests.filter((q) => q.method === 'POST' && /\/contents$/.test(q.path)).length;
  await r.hub.update(id);
  assert.equal(contents(), 1);
  assert.equal(r.fake.uploads.length, 1, 'the service had the file: nothing is uploaded again');
  assert.match(store.require(id).share!.digest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(r.hub.status(id).behind, false);
});

test('a new title is a change: Update now sends it; automatic updates send it alone, without a new revision', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const { share } = await r.hub.share(id);
  assert.equal(share!.title, 'Quarterly plan', 'the title sent is kept with the share');
  const contents = (): number => r.fake.requests.filter((q) => q.method === 'POST' && /\/contents$/.test(q.path)).length;
  const patches = (): number => r.fake.requests.filter((q) => q.method === 'PATCH' && q.path === `/api/v1/shares/${share!.id}`).length;
  // Renamed (Edit details), automatic updates off: the web copy is behind, and Update now sends the title.
  store.update(id, { title: 'Quarterly plan, v2' });
  r.hub.recordChanged(store.require(id));
  assert.equal(r.hub.status(id).behind, true);
  await r.hub.update(id);
  assert.equal(r.fake.shares.get(share!.id)!.title, 'Quarterly plan, v2');
  assert.equal(r.hub.status(id).behind, false);

  // Automatic updates on: a rename alone goes up by itself once it stops changing, as a PATCH, not a revision.
  await r.hub.settings(id, { auto: true });
  await until(() => r.hub.status(id).auto.next_at === null && !r.hub.busy(), 3000);
  const revisions = contents();
  for (const title of ['Quarterly plan, v3', 'Quarterly plan, v4']) {
    store.update(id, { title });
    // Deliver both edits before yielding. A real-time sleep can outlast the debounce
    // under load, which makes the pending-state assertion race a valid automatic update.
    r.hub.recordChanged(store.require(id));
  }
  assert.equal(r.hub.status(id).behind, true);
  assert.ok(r.hub.status(id).auto.next_at);
  await until(() => r.fake.shares.get(share!.id)!.title === 'Quarterly plan, v4', 3000);
  await until(() => !r.hub.busy() && r.hub.status(id).behind === false, 3000);
  assert.equal(patches(), 1, 'one title, once quiet');
  assert.equal(contents(), revisions, 'no new revision for a title');
  assert.equal(store.require(id).share!.title, 'Quarterly plan, v4');
  // Nothing more to send: the record changing again for another reason sends nothing.
  store.update(id, { pinnedAt: new Date().toISOString() });
  r.hub.recordChanged(store.require(id));
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(patches(), 1);

  // A rename and a file change together: one revision, which carries the title.
  store.update(id, { title: 'Quarterly plan, final' });
  writeFileSync(join(store.require(id).root, 'a.json'), '2');
  r.hub.recordChanged(store.require(id));
  r.hub.touched(id);
  await until(() => contents() === revisions + 1 && !r.hub.busy(), 3000);
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(r.fake.shares.get(share!.id)!.title, 'Quarterly plan, final');
  assert.equal(patches(), 1);
  assert.equal(r.hub.status(id).behind, false);
});

test('a share kept without its title (an older record): refresh learns it; with automatic updates on, a new title is sent at start', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const { share } = await r.hub.share(id);
  const forget = (): void => {
    const { title: _title, ...older } = store.require(id).share!;
    store.update(id, { share: older });
  };
  forget();
  assert.equal(r.hub.status(id).behind, true, 'not known: counts as changed');
  await r.hub.refresh(id);
  assert.equal(store.require(id).share!.title, 'Quarterly plan', "the service's title");
  assert.equal(r.hub.status(id).behind, false);

  // Renamed before this daemon kept titles, with automatic updates on: the next start sends it.
  forget();
  store.update(id, { title: 'Architecture', share: { ...store.require(id).share!, auto: true } });
  const hub = new WebShareHub({ store, settings: () => ({ ...DEFAULT_SETTINGS, share: { endpoint: r.fake.origin } }), version: VERSION, browse: null, log: () => undefined, watch: false, retryMs: 5, autoDelayMs: 60 });
  hubs.push(hub);
  hub.start();
  await until(() => r.fake.shares.get(share!.id)!.title === 'Architecture', 3000);
  await until(() => !hub.busy() && store.require(id).share!.title === 'Architecture', 3000);
  assert.equal(r.fake.requests.filter((q) => q.method === 'POST' && /\/contents$/.test(q.path)).length, 0, 'no new revision');
  assert.equal(hub.status(id).behind, false);
  hub.close();
});

test('the preview is the thumbnail as its bytes are (JPEG or PNG); one too large or of another kind is not sent', async () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  let picture: Uint8Array | null = jpeg;
  const r = await rig({}, { preview: () => picture });
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const view = await r.hub.share(id);
  const live = () => r.fake.shares.get(view.share!.id)!.live!;
  assert.deepEqual([...live().preview!], [...jpeg]);
  assert.equal(live().previewType, 'image/jpeg');
  const previews = () => r.fake.requests.filter((q) => q.method === 'PUT' && q.path.endsWith('/preview')).length;
  assert.equal(previews(), 1);
  for (const [i, other] of [new Uint8Array(1024 * 1024 + 1).fill(0xff), Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])].entries()) {
    if (i === 0) other.set([0xff, 0xd8, 0xff]);
    picture = other;
    writeFileSync(join(store.require(id).root, 'a.json'), String(10 + i));
    await r.hub.update(id);
    assert.equal(previews(), 1, 'not sent');
    assert.equal(live().preview, null);
  }
});

test('an automatic update that fails backs off and tries again; one the person must act on stops', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  await r.hub.settings(id, { auto: true });
  await until(() => !r.hub.busy() && r.hub.status(id).auto.next_at === null, 3000);
  r.fake.failNext('POST', /\/contents$/, { status: 503, code: 'server_failed' });
  writeFileSync(join(store.require(id).root, 'a.json'), '2');
  r.hub.touched(id);
  await until(() => r.hub.status(id).auto.code === 'server_failed', 3000);
  assert.ok(r.hub.status(id).auto.next_at, 'it tries again');
  await until(() => r.hub.status(id).auto.code === null && r.hub.status(id).auto.last_error === null, 3000);
  // The token was revoked at the service: no more tries, and the token is forgotten.
  r.fake.revokeAll();
  writeFileSync(join(store.require(id).root, 'a.json'), '3');
  r.hub.touched(id);
  await until(() => r.hub.status(id).auto.code === 'unauthorized', 3000);
  assert.equal(r.hub.status(id).auto.next_at, null);
  assert.equal((await r.hub.account()).signedIn, false);
});

test('automatic updates start at most once per interval per artifact, however often the files change', async () => {
  const r = await rig({}, { autoDelayMs: 20, autoMinIntervalMs: 600 });
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  await r.hub.settings(id, { auto: true });
  await until(() => !r.hub.busy() && r.hub.status(id).auto.next_at === null, 3000);
  const content = (): string => store.require(id).share!.content_id;
  const root = store.require(id).root;
  const first = content();
  const t0 = Date.now();
  writeFileSync(join(root, 'a.json'), '2');
  r.hub.touched(id);
  await until(() => content() !== first, 3000);
  const startedBy = Date.now();
  const second = content();
  // Edits all the while: none starts an update before the interval is up.
  for (let i = 3; i < 10; i++) {
    writeFileSync(join(root, 'a.json'), String(i));
    r.hub.touched(id);
    const next = Date.parse(r.hub.status(id).auto.next_at!);
    assert.ok(next >= t0 + 600, `next try ${next - t0} ms after the first change, not before the interval`);
    await new Promise((done) => setTimeout(done, 30));
  }
  if (Date.now() - t0 < 550) assert.equal(content(), second, 'not yet');
  await until(() => content() !== second, 3000);
  assert.ok(Date.now() - t0 >= 600, 'the second automatic update came after the interval');
  assert.ok(startedBy - t0 < 600);
  await until(() => !r.hub.busy(), 3000);
  assert.equal(r.fake.shares.get(store.require(id).share!.id)!.live!.files[0]!.sha256, createHash('sha256').update('9').digest('hex'));
});

test('rate_limited: an automatic update waits for retry-after, quietly, and says so only when it keeps happening', async () => {
  const r = await rig({}, { autoDelayMs: 20, autoMinIntervalMs: 0 });
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  await r.hub.settings(id, { auto: true });
  await until(() => !r.hub.busy() && r.hub.status(id).auto.next_at === null, 3000);
  const content = (): string => store.require(id).share!.content_id;
  const root = store.require(id).root;
  const posts = (): number => r.fake.requests.filter((q) => q.method === 'POST' && /\/contents$/.test(q.path)).length;

  // Once, with retry-after 1: no error shown, and nothing tried again for a second, edits or not.
  const first = content();
  r.fake.failNext('POST', /\/contents$/, { status: 429, code: 'rate_limited', headers: { 'retry-after': '1' } });
  const before = posts();
  writeFileSync(join(root, 'a.json'), '2');
  r.hub.touched(id);
  await until(() => posts() === before + 1 && !r.hub.busy(), 3000);
  const limitedAt = Date.now();
  let auto = r.hub.status(id).auto;
  assert.equal(auto.last_error, null, 'a single rate limit is not shown');
  assert.equal(auto.code, null);
  assert.ok(Date.parse(auto.next_at!) >= limitedAt + 900, 'the next try waits for retry-after');
  for (const text of ['3', '4']) {
    writeFileSync(join(root, 'a.json'), text);
    r.hub.touched(id);
    assert.ok(Date.parse(r.hub.status(id).auto.next_at!) >= limitedAt + 900, 'an edit does not bring it sooner');
    await new Promise((done) => setTimeout(done, 50));
  }
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(posts(), before + 1, 'nothing tried before retry-after');
  await until(() => content() !== first, 4000);
  assert.ok(Date.now() - limitedAt >= 900);
  assert.equal(r.hub.status(id).auto.last_error, null);

  // It keeps happening: then the status says so, with when the next try is.
  r.fake.failNext('POST', /\/contents$/, { status: 429, code: 'rate_limited', headers: { 'retry-after': '0' }, times: 3 });
  writeFileSync(join(root, 'a.json'), '5');
  r.hub.touched(id);
  await until(() => r.hub.status(id).auto.code === 'rate_limited', 5000);
  auto = r.hub.status(id).auto;
  assert.ok(auto.last_error);
  assert.ok(auto.next_at, 'it says when it tries again');
  // The next try goes through, and the note goes.
  await until(() => r.hub.status(id).auto.code === null && !r.hub.busy() && !r.hub.status(id).behind, 8000);
  assert.equal(r.hub.status(id).auto.last_error, null);
});

test('rate_limited on Update now: the person sees it, with retry-after', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  writeFileSync(join(store.require(id).root, 'a.json'), '2');
  r.fake.failNext('POST', /\/contents$/, { status: 429, code: 'rate_limited', headers: { 'retry-after': '120' } });
  await assert.rejects(r.hub.update(id), (error: unknown) => {
    const e = error as { code: string; current?: { retry_after?: number } };
    return e.code === 'rate_limited' && e.current?.retry_after === 120;
  });
  assert.equal(r.hub.status(id).behind, true);
});

test('share.enabled false: starting, updating, the facts, the settings and signing in are refused; stopping still works', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const shared = artifact({ 'b.json': '2' });
  const view = await r.hub.share(shared);
  const before = r.fake.requests.length;
  r.share.enabled = false;
  for (const run of [() => r.hub.share(id), () => r.hub.update(shared), () => r.hub.facts(id), () => r.hub.signIn({ browse: false }), () => r.hub.settings(shared, { allow_copy: false })]) {
    await assert.rejects(run(), { code: 'share_disabled', status: 403 });
  }
  assert.equal(r.fake.requests.length, before, 'nothing refused reached the service');
  const account = await r.hub.account();
  assert.equal(account.enabled, false);
  assert.equal(account.signedIn, true);
  assert.equal(r.hub.status(id).enabled, false);
  // A link shared before can be listed, checked and stopped.
  assert.equal((await r.hub.list()).shares.length, 1);
  assert.equal((await r.hub.refresh(shared)).share?.id, view.share!.id);
  await r.hub.stop(shared);
  assert.equal(store.require(shared).share ?? null, null);
  assert.equal(r.fake.shares.get(view.share!.id)!.status, 'revoked');
  assert.equal((await fetch(view.share!.url)).status, 404);
});

test('a share taken down at the service: the status says so, with the reason, until it is shared again', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const view = await r.hub.share(id);
  assert.equal((await fetch(view.share!.url)).status, 200);
  assert.ok(r.fake.takeDown(view.share!.id, 'Reported.'));
  assert.equal((await fetch(view.share!.url)).status, 410);
  // An update finds out, and the record lets the share go.
  writeFileSync(join(store.require(id).root, 'a.json'), '2');
  await assert.rejects(r.hub.update(id), { code: 'conflict' });
  await until(() => !store.require(id).share, 3000);
  const status = r.hub.status(id);
  assert.equal(status.share, null);
  assert.equal(status.ended?.status, 'removed');
  assert.equal(status.ended?.reason, 'Reported.');
  assert.equal(status.ended?.url, view.share!.url);
  // Kept across a restart of the daemon, and the service's view of it can be asked again.
  const again = new WebShareHub({ store, settings: () => ({ ...DEFAULT_SETTINGS, share: r.share }), version: VERSION, browse: null, log: () => undefined, watch: false, retryMs: 5 });
  hubs.push(again);
  assert.equal(again.status(id).ended?.reason, 'Reported.');
  assert.equal((await again.refresh(id)).remote?.status, 'removed');
});

test('a share taken down and then restored by the service goes live again at its own link when shared again', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2' });
  const view = await r.hub.share(id, { allow_copy: true });
  const first = view.share!;
  assert.ok(r.fake.takeDown(first.id, 'Reported.'));
  assert.equal((await r.hub.refresh(id)).ended?.status, 'removed');
  assert.ok(r.fake.restore(first.id));
  // Restored: pending at the service, and the status says so.
  const checked = await r.hub.refresh(id);
  assert.equal(checked.share, null);
  assert.equal(checked.remote?.status, 'pending');
  assert.equal(checked.remote?.id, first.id);
  const uploads = r.fake.uploads.length;
  const shared = await r.hub.share(id, { allow_copy: false });
  assert.equal(shared.share?.id, first.id, 'the same share');
  assert.equal(shared.share?.url, first.url, 'the same link');
  assert.equal(shared.share?.allow_copy, false);
  assert.equal(shared.ended, null);
  assert.equal(r.fake.shares.size, 1, 'no second share');
  assert.equal(r.fake.shares.get(first.id)?.status, 'live');
  assert.equal(r.fake.uploads.length, uploads + 2, 'its files went up again (the service deleted them)');
  assert.equal((await fetch(first.url)).status, 200);
  assert.ok(r.logs.some((l) => l.includes(`shared again (restored) ${id}`)));
  // Taken down again and not restored: a new share is a new link.
  assert.ok(r.fake.takeDown(first.id, 'Reported again.'));
  await r.hub.refresh(id);
  const fresh = await r.hub.share(id);
  assert.notEqual(fresh.share?.id, first.id);
  assert.equal(r.fake.shares.get(first.id)?.status, 'removed');
});

test('a share taken down and restored live by the service (its files kept) is taken back at its link when read again, its automatic updates armed again', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2' });
  await r.hub.share(id, { allow_copy: true });
  await r.hub.settings(id, { auto: true });
  const first = store.require(id).share!;
  assert.ok(first.digest);
  assert.ok(r.fake.takeDown(first.id, 'Reported.'));
  const down = await r.hub.refresh(id);
  assert.equal(down.share, null);
  assert.equal(down.ended?.status, 'removed');
  assert.equal(down.auto.on, false);
  assert.equal(Object.hasOwn(down.ended!, 'was'), false, 'the kept share stays out of the status');
  assert.ok(r.fake.restore(first.id, { kept: true }));
  assert.equal((await fetch(first.url)).status, 200, 'live again at its link');
  // Read again: live at the service, on the revision sent from here, so taken back as it was.
  const back = await r.hub.refresh(id);
  assert.equal(back.remote?.status, 'live');
  assert.equal(back.ended, null);
  assert.equal(back.share?.id, first.id);
  assert.equal(back.share?.url, first.url);
  assert.equal(back.share?.content_id, first.content_id, 'the same revision');
  assert.equal(back.share?.digest, first.digest, 'its files are known: not behind');
  assert.equal(back.share?.allow_copy, true);
  assert.equal(back.behind, false);
  assert.equal(back.auto.on, true);
  assert.equal(readJsonFile(files.shareEnded())[id], undefined, 'the ending is forgotten');
  assert.ok(r.logs.some((l) => l.includes(`${id} is shared again at ${first.url}: the share service restored it`)));
  // Its automatic updates are armed again: a change goes up as a new revision of the same share.
  writeFileSync(join(store.require(id).root, 'a.json'), '3');
  r.hub.touched(id);
  // The remote revision is visible before the daemon finishes persisting its local record.
  await until(() => {
    const remote = r.fake.shares.get(first.id)?.live?.id;
    return remote !== undefined && remote !== first.content_id && !r.hub.busy()
      && store.require(id).share?.content_id === remote;
  }, 5000);
  assert.equal(r.fake.shares.size, 1, 'no second share');
  assert.equal(store.require(id).share?.id, first.id);
  assert.equal(store.require(id).share?.content_id, r.fake.shares.get(first.id)?.live?.id);
  // Updating it by hand works on the same link too.
  writeFileSync(join(store.require(id).root, 'b.json'), '4');
  const updated = await r.hub.update(id);
  assert.equal(updated.share?.url, first.url);
  assert.equal(r.fake.shares.size, 1);
});

test('a share restored live by the service: sharing it again (not read since) takes it back and sends a new revision of it, at its link', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2' });
  await r.hub.share(id, { allow_copy: true });
  const first = store.require(id).share!;
  assert.ok(r.fake.takeDown(first.id, 'Reported.'));
  assert.equal((await r.hub.refresh(id)).ended?.status, 'removed');
  assert.ok(r.fake.restore(first.id, { kept: true }));
  const uploads = r.fake.uploads.length;
  const shared = await r.hub.share(id, { allow_copy: false });
  assert.equal(shared.share?.id, first.id, 'the same share');
  assert.equal(shared.share?.url, first.url, 'the same link');
  assert.equal(shared.share?.allow_copy, false);
  assert.equal(shared.ended, null);
  assert.equal(shared.behind, false);
  assert.equal(r.fake.shares.size, 1, 'no second share');
  const live = r.fake.shares.get(first.id)!;
  assert.equal(live.status, 'live');
  assert.equal(live.allow_copy, false);
  assert.notEqual(live.live?.id, first.content_id, 'a new revision');
  assert.equal(shared.share?.content_id, live.live?.id);
  assert.equal(r.fake.uploads.length, uploads, 'nothing went up again: the service kept its files');
  assert.ok(r.logs.some((l) => l.includes(`updated ${id} at ${first.url}`)));
  // The pending case is unchanged: taken down again, restored without its files, shared again at its link.
  assert.ok(r.fake.takeDown(first.id, 'Reported again.'));
  await r.hub.refresh(id);
  assert.ok(r.fake.restore(first.id));
  const again = await r.hub.share(id);
  assert.equal(again.share?.id, first.id);
  assert.ok(r.logs.some((l) => l.includes(`shared again (restored) ${id}`)));
});

test('a share taken down and restored without its files before anything here asked: read again it is taken down and restored, and shared again it goes live at its link', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1', 'b.json': '2' });
  await r.hub.share(id, { allow_copy: true });
  await r.hub.settings(id, { auto: true });
  const first = store.require(id).share!;
  // Taken down and restored `pending` at the service, this computer told of neither: it still keeps the share.
  assert.ok(r.fake.takeDown(first.id, 'Reported.'));
  assert.ok(r.fake.restore(first.id));
  assert.equal(r.hub.status(id).share?.id, first.id);
  assert.equal((await fetch(first.url)).status, 404, 'not live: its files are gone');
  // Read again: not shared any more, taken down, and restored by the service.
  const checked = await r.hub.refresh(id);
  assert.equal(checked.share, null);
  assert.equal(checked.ended?.status, 'removed');
  assert.equal(checked.ended?.url, first.url);
  assert.equal(checked.remote?.status, 'pending');
  assert.equal(checked.remote?.id, first.id);
  assert.equal(checked.auto.on, false, 'nothing to update until it is shared again');
  assert.equal(Object.hasOwn(checked.ended!, 'was'), false, 'the kept share stays out of the status');
  assert.ok((readJsonFile(files.shareEnded()) as Record<string, Record<string, unknown>>)[id]?.was, 'kept, to take it back');
  assert.ok(r.logs.some((l) => l.includes(`${id} is no longer shared at ${r.fake.origin} (removed, and restored without its files`)));
  // Read again later: the same.
  const later = await r.hub.refresh(id);
  assert.equal(later.ended?.status, 'removed');
  assert.equal(later.remote?.status, 'pending');
  // Shared again: its files go to that share, and the same link is live again.
  const uploads = r.fake.uploads.length;
  const shared = await r.hub.share(id);
  assert.equal(shared.share?.id, first.id, 'the same share');
  assert.equal(shared.share?.url, first.url, 'the same link');
  assert.equal(shared.ended, null);
  assert.equal(r.fake.shares.size, 1, 'no second share');
  assert.equal(r.fake.shares.get(first.id)?.status, 'live');
  assert.equal(r.fake.uploads.length, uploads + 2, 'its files went up again (the service deleted them)');
  assert.equal((await fetch(first.url)).status, 200);
  assert.ok(r.logs.some((l) => l.includes(`shared again (restored) ${id}`)));

  // Taken back after a restore with its files, then taken down and restored without them, unasked again: the same.
  assert.ok(r.fake.takeDown(first.id, 'Reported again.'));
  await r.hub.refresh(id);
  assert.ok(r.fake.restore(first.id, { kept: true }));
  assert.equal((await r.hub.refresh(id)).share?.id, first.id, 'taken back');
  assert.ok(r.fake.takeDown(first.id, 'Reported a third time.'));
  assert.ok(r.fake.restore(first.id));
  const bare = await r.hub.refresh(id);
  assert.equal(bare.share, null);
  assert.equal(bare.ended?.status, 'removed');
  assert.equal(bare.remote?.status, 'pending');
  const again = await r.hub.share(id);
  assert.equal(again.share?.id, first.id);
  assert.equal(r.fake.shares.size, 1, 'no second share');
  assert.equal(r.fake.shares.get(first.id)?.status, 'live');
});

test('a share restored live on another revision than the one made here (or from an ending kept before the share was) is taken back as behind', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  await r.hub.share(id);
  const first = store.require(id).share!;
  // This computer last knew another revision (another computer sent the live one), under another title.
  store.update(id, { share: { ...first, content_id: 'older0000000000000000', title: 'An older title' }, updatedAt: store.require(id).updatedAt });
  assert.ok(r.fake.takeDown(first.id, 'Reported.'));
  await r.hub.refresh(id);
  assert.ok(r.fake.restore(first.id, { kept: true }));
  const back = await r.hub.refresh(id);
  assert.equal(back.share?.id, first.id);
  assert.equal(back.share?.content_id, first.content_id, "the service's revision");
  assert.equal(back.share?.digest, undefined, 'what it holds is not known here');
  assert.equal(back.share?.title, r.fake.shares.get(first.id)?.title, "the service's title");
  assert.equal(back.behind, true);

  // An ending kept by an earlier version has no share kept with it: taken back all the same, from the service's answer.
  assert.ok(r.fake.takeDown(first.id, 'Reported again.'));
  await r.hub.refresh(id);
  const endings = readJsonFile(files.shareEnded()) as Record<string, Record<string, unknown>>;
  assert.ok(endings[id]?.was);
  delete endings[id]!.was;
  writeJson(files.shareEnded(), endings);
  assert.ok(r.fake.restore(first.id, { kept: true }));
  const old = await r.hub.refresh(id);
  assert.equal(old.share?.id, first.id);
  assert.equal(old.share?.url, first.url);
  assert.equal(old.share?.endpoint, r.fake.origin);
  assert.equal(old.share?.content_id, first.content_id);
  assert.equal(old.share?.auto, false);
  assert.equal(old.behind, true);
  assert.equal(old.ended, null);
});

test('a release newer than every viewer of the service still shares, shown with the newest viewer', async () => {
  const old = await rig({ viewers: ['0.2.0', '0.1.0'] });
  await signIn(old);
  const id = artifact({ 'a.json': '1' });
  const facts = await old.hub.facts(id);
  assert.equal(facts.can_share, true, JSON.stringify(facts.refusal));
  assert.equal(facts.refusal, undefined);
  assert.equal(facts.viewer, '0.2.0');
  const view = await old.hub.share(id);
  assert.equal(old.fake.shares.get(view.share!.id)?.live?.viewer, '0.2.0');
});

test("the service's refusals come through with their code and fields: viewer_too_new, unsupported_type, quota_exceeded, too_large", async () => {
  const none = await rig({ viewers: [] });
  await signIn(none);
  const id = artifact({ 'a.json': '1' });
  const facts = await none.hub.facts(id);
  assert.equal(facts.can_share, false);
  assert.equal(facts.refusal?.code, 'viewer_too_new');
  assert.deepEqual(facts.refusal?.viewers, []);
  assert.equal(facts.viewer, null);
  await assert.rejects(none.hub.share(id), (error: { code?: string; current?: { viewers?: string[] } }) => error.code === 'viewer_too_new' && error.current?.viewers?.length === 0);

  const typed = await rig({ types: ['docs'] });
  await signIn(typed);
  await assert.rejects(typed.hub.share(id), (error: { code?: string; current?: { types?: string[] } }) => error.code === 'unsupported_type' && error.current?.types?.[0] === 'docs');

  const full = await rig({ accountLimits: { shares: 0 } });
  await signIn(full);
  await assert.rejects(full.hub.share(id), (error: { code?: string; status?: number; current?: { limit?: string; value?: number } }) => {
    return error.code === 'quota_exceeded' && error.status === 403 && error.current?.limit === 'shares' && error.current?.value === 1;
  });
  assert.equal(full.hub.status(id).progress?.code, 'quota_exceeded');

  const small = await rig({ limits: { file_bytes: 3 } });
  await signIn(small);
  const big = artifact({ 'big.json': '12345' });
  const bigFacts = await small.hub.facts(big);
  assert.equal(bigFacts.refusal?.code, 'too_large');
  assert.equal(bigFacts.refusal?.limit, 'file_bytes');
  assert.equal(bigFacts.refusal?.message, 'The file big.json is 5 bytes; a shared file is at most 3 bytes.', 'units on both numbers');
  await assert.rejects(small.hub.share(big), { code: 'too_large' });
});

test('not signed in: sharing says to sign in; signing out revokes the token there and forgets it here', async () => {
  const r = await rig();
  const id = artifact({ 'a.json': '1' });
  await assert.rejects(r.hub.share(id), { code: 'unauthorized' });
  await signIn(r);
  const t = token(r);
  const out = await r.hub.signOut();
  assert.deepEqual(out, { endpoint: r.fake.origin, signedOut: true, revoked: true });
  assert.equal(r.fake.tokens.has(t), false);
  assert.equal((await r.hub.account()).signedIn, false);
  assert.deepEqual(await r.hub.signOut(), { endpoint: r.fake.origin, signedOut: false, revoked: false });
});

test('list: the person’s shares, each with the artifact here', async () => {
  const r = await rig();
  await signIn(r);
  const id = artifact({ 'a.json': '1' });
  const { share } = await r.hub.share(id);
  const { shares } = await r.hub.list();
  assert.equal(shares.length, 1);
  assert.equal(shares[0]!.id, share!.id);
  assert.equal(shares[0]!.artifact, id);
});

test('a first share left uncommitted by a daemon that stopped is deleted at the next start', async () => {
  const r = await rig();
  await signIn(r);
  // Made at the service, never committed: as if the daemon stopped between create and commit.
  const response = await fetch(`${r.fake.origin}/api/v1/shares`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token(r)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Cut short', manifest: { type: 'slides', runtime: VERSION, files: [{ path: 'a.json', size: 1, sha256: 'a'.repeat(64) }] } }),
  });
  const { share } = (await response.json()) as { share: { id: string } };
  const id = artifact({ 'a.json': '1' });
  writeJson(files.sharePending(), { [id]: { endpoint: r.fake.origin, share: share.id, startedAt: new Date().toISOString() } }, 0o600);
  r.hub.start();
  await until(() => r.fake.shares.get(share.id)?.status === 'revoked', 3000);
  await until(() => JSON.stringify(JSON.parse(readFileSync(files.sharePending(), 'utf8'))) === '{}', 3000);
});

test('device sign-in opens by itself only a page of the share endpoint itself', async () => {
  const opened: string[] = [];
  const r = await rig({}, { browse: (url) => (opened.push(url), true) });
  // Legitimate approval page on the endpoint's own origin opens automatically.
  const same = await r.hub.signIn();
  assert.equal(same.opened, true);
  assert.deepEqual(opened, [same.verification_uri_complete]);
  r.hub.cancelSignIn();

  // An approval page on another origin is never opened automatically, and its URL is still returned.
  opened.length = 0;
  const offSite = [
    'https://elsewhere.example/device?user_code=AB-12',
    `${r.fake.origin}.evil.example/device?user_code=AB-12`,
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
  ];
  for (const elsewhere of offSite) {
    let intercepted = false;
    const hub = new WebShareHub({
      store,
      settings: () => ({ ...DEFAULT_SETTINGS, share: r.share }),
      version: VERSION,
      browse: (url) => (opened.push(url), true),
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (!String(input instanceof Request ? input.url : input).endsWith('/api/v1/device/start')) return response;
        intercepted = true;
        const body = (await response.json()) as Record<string, unknown>;
        return Response.json({ ...body, verification_uri_complete: elsewhere }, { status: response.status });
      },
      log: () => undefined,
      watch: false,
    });
    hubs.push(hub);
    const shown = await hub.signIn();
    assert.equal(intercepted, true, 'expected mock fetch to intercept /api/v1/device/start');
    assert.equal(shown.opened, false, `${elsewhere} must not open automatically`);
    assert.deepEqual(opened, [], `${elsewhere} must not reach browse`);
    assert.equal(shown.verification_uri_complete, elsewhere, 'the person still gets the address to open themselves');
    hub.cancelSignIn();
  }
});

