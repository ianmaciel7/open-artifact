// End-to-end test of a remote agent's look at a `page` artifact (issue #130), on the Node site and on the product Worker
// under `wrangler dev`, in Chrome. No daemon: the agent makes the page over the site's MCP (OAuth, approved by the owner
// in Chrome), as an agent with no folder does.
//
// - `Artifact call snapshot` answers a read-only address. A browser that is signed in nowhere opens it at 1366×800 and
//   390×800: the page draws with its database and the file beside it, as an anonymous viewer.
// - It writes nothing, though the page's own rules let every level write votes/: the calls the page makes, and the write
//   and event routes asked with the token itself, are refused; the owner's open page does not change.
// - Another artifact is not read by it; each address has a page host of its own; both end at the address's expiry
//   (OA_TEST_SNAPSHOT_TTL_SECONDS shortens that for this run).
//
// Skipped (with the reason) with E2E_BROWSER=0, without Chrome, before `npm run build`; the Worker's also when
// deploy/cloudflare has no node_modules.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { buildWorkers, freePort, startWrangler, wranglerMissing } from './lib/cloudflare.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'page-site');
const REDIRECT = 'http://127.0.0.1:9/callback';
/** Long enough for one look on a busy machine; the last step waits it out. */
const TTL = 60;
/** In the page's own frame (a page host: `<idlabel>--<24 base32>`). */
const IN_PAGE = "/^art-[0-9a-z]+--[a-z2-7]{24}\\.content\\.localhost$/.test(location.hostname)";
const IGNORE = [/favicon\.ico/, /not_granted|forbidden|snapshot of the page/i, /HTTP 40[134]/, /Failed to load resource/, /Content Security Policy|Refused to connect/];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/daemon/frame-host/client/runtime.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

/** `expression` in the page's own frame (undefined while there is none). */
const inPage = (page, expression) => page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).then(values => values.find(v => v !== undefined && v !== null), () => undefined);
const ready = page => until(async () => (await inPage(page, "document.getElementById('status')?.textContent")) === 'ready', 60000);

/** A plain request to the site with a Host header of our choosing (a content host, a page host). */
function asHost(port, host, pathname) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, headers: { host } }, res => {
      let body = '';
      res.on('data', c => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Connects an MCP client over OAuth, the signed-in person approving it in `browser`; returns a tool caller. */
async function connectMcp({ browser, app, clientId, redirect, ignore }) {
  const server = await (await fetch(`${app}/.well-known/oauth-authorization-server`)).json();
  const verifier = randomBytes(32).toString('base64url');
  const resource = (await (await fetch(`${app}/.well-known/oauth-protected-resource/mcp`)).json()).resource;
  const params = { response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 's1', resource };
  const consent = await browser.load(`${server.authorization_endpoint}?${new URLSearchParams(params)}`, { ready: "document.querySelector('button[name=decision][value=approve]')", ignore: [...ignore, /127\.0\.0\.1:9|ERR_CONNECTION_REFUSED|ERR_UNSAFE_PORT|net::ERR/] });
  await clickOn(consent, "document.querySelector('button[name=decision][value=approve]')", 'Approve');
  let redirected = null;
  assert.ok(
    await until(async () => {
      const { targetInfos } = await consent.cdp('Target.getTargets').catch(() => ({ targetInfos: [] }));
      const target = targetInfos.map(t => t.url).find(u => u.startsWith(redirect)) ?? (await consent.evaluate('location.href').catch(() => ''));
      redirected = target.startsWith(redirect) ? new URL(target) : null;
      return redirected;
    }, 15000),
    'the consent did not redirect to the client',
  );
  await consent.close().catch(() => undefined);
  const tokenRes = await fetch(server.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: redirected.searchParams.get('code'), client_id: clientId, redirect_uri: redirect, code_verifier: verifier }) });
  assert.equal(tokenRes.status, 200);
  const access = (await tokenRes.json()).access_token;
  const mcp = async (method, params = {}) => {
    const res = await fetch(`${app}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e9), method, params }) });
    const text = await res.text();
    const body = (res.headers.get('content-type') ?? '').includes('event-stream') ? JSON.parse(/^data: (.*)$/m.exec(text)[1]) : JSON.parse(text);
    if (body.error) throw new Error(`${method}: ${JSON.stringify(body.error)}`);
    return body.result;
  };
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
  return async (name, args) => JSON.parse((await mcp('tools/call', { name, arguments: args })).content[0].text);
}

/**
 * Mints an address of page `id` and looks at it at 1366×800 and 390×800 in a browser of its own (`launch`): the page
 * draws with its data and file, every write is refused, `ownerPage` (the owner's open view) hears of nothing. With
 * `OA_E2E_SHOTS` set to a folder, the pictures are kept there.
 */
async function lookAtSnapshot({ call, id, otherId, ownerPage, ownerHost, port, name }) {
  const url = `open-artifacts://artifact/${id}`;
  const shots = screenshots();
  const votes = page => inPage(page, "document.getElementById('votes').innerHTML");
  const before = await votes(ownerPage);
  assert.match(before, /data-vote/, 'the page has votes to show');
  const seen = [];
  for (const [width, height] of [[1366, 800], [390, 800]]) {
    const snap = await call('Artifact', { action: 'call', url, name: 'snapshot', args: { width, height, scheme: 'light' } });
    assert.ok(snap.page_url, JSON.stringify(snap));
    assert.equal(snap.expires_in, TTL);
    assert.doesNotMatch(snap.next, /"check"/, 'a page has no check to run');
    // The agent's browser: no cookie of the site, no key.
    const agent = await launch({ width, height });
    try {
      const page = await agent.load(snap.page_url, { ready: 'true', ignore: IGNORE });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      assert.ok(await ready(page), `the snapshot did not draw at ${width}: ${JSON.stringify(await page.evaluateAll('location.href + " " + (document.body?.innerText ?? "").slice(0, 300)'))}\n${page.problems.slice(-10).join('\n')}`);
      assert.ok(await until(async () => (await votes(page)) === before, 20000), `the same votes as the owner sees: ${await votes(page)}`);
      assert.equal(await page.evaluate('document.documentElement.dataset.openArtifactsShell'), 'revealed');
      assert.ok((await inPage(page, 'pageTest.logo()')) > 0, 'the file beside index.html loaded');
      assert.equal(await inPage(page, 'innerWidth'), width);
      assert.deepEqual(JSON.parse(await inPage(page, "document.getElementById('me').textContent")), { owner: false, canEdit: false });
      await shots(page, `page-snapshot-${name}-${width}x${height}.png`);
      const host = await inPage(page, 'location.host');
      assert.notEqual(host, ownerHost, "not the owner's page host");
      // votes/ is open to every level by the page's own rules; a snapshot is refused by the closed list.
      assert.equal(await inPage(page, "pageTest.vote('snapshot', 'pizza')"), 'invalid_argument');
      assert.equal(await inPage(page, "pageTest.ask('Hacked?')"), 'invalid_argument');
      assert.notEqual(await inPage(page, "pageTest.note('from a snapshot')"), 'ok');
      assert.equal(await inPage(page, 'pageTest.comments()'), false);
      // The token itself, outside the page: the write routes and the event stream.
      const direct = (path, body) => page.evaluate(`fetch(${JSON.stringify(`${snap.page_url}api/frame/${path}`)}, ${body === undefined ? '{}' : `{ method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }`}).then(r => r.status)`);
      for (const path of ['upload?type=image/png', 'agent', 'activity', 'sample']) assert.equal(await direct(path, {}), 403, path);
      assert.equal(await direct('events?c=snapshot-e2e'), 403, 'no event stream');
      const pathname = await inPage(page, 'location.pathname');
      const own = await asHost(port, host, `${pathname}logo.svg`);
      assert.equal(own.status, 200);
      const forged = host.replace(id.replace('_', '-'), otherId.replace('_', '-'));
      assert.equal((await asHost(port, forged, '/_f/x/secret.txt')).status, 403, 'another artifact');
      seen.push({ host, pathname, url: new URL(snap.page_url), expiresAt: Date.parse(snap.expires_at) });
      await page.close();
    } finally {
      await agent.close();
    }
  }
  assert.notEqual(seen[0].host, seen[1].host, 'each address has a page host of its own');
  assert.equal(await votes(ownerPage), before, "the owner's open page did not change");
  return seen;
}

/** The whole flow on a running site; `signIn` is its owner's sign-in address. */
async function run({ app, port, signIn, name }) {
  const owner = await launch();
  try {
    const home = await owner.load(signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${app}/`)}`, 30000), `not signed in: ${await home.evaluate('location.href')}`);
    const call = await connectMcp({ browser: owner, app, clientId: 'e2e', redirect: REDIRECT, ignore: IGNORE });
    const make = async (title, files, capabilities) => {
      const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, ...(capabilities ? { capabilities } : {}) });
      const id = /art_[0-9a-z]+/.exec(made.url)?.[0];
      assert.ok(id, JSON.stringify(made));
      const written = await call('Artifact', { action: 'publish', url: made.url, files });
      assert.ok(!written.error, JSON.stringify(written));
      return id;
    };
    const read = file => fs.readFileSync(path.join(FIXTURE, file), 'utf8');
    const id = await make('Team poll', { 'index.html': read('index.html'), 'logo.svg': read('logo.svg') }, { db: { rules: [{ path: 'votes', write: 'view' }] }, comments: true, user: true, artifact: true });
    const otherId = await make('Other page', { 'index.html': '<!doctype html><title>Other page</title><p>other</p>', 'secret.txt': 'other artifact' });

    const page = await owner.load(`${app}/a/${id}`, { ready: 'true', ignore: IGNORE });
    assert.ok(await ready(page), `the owner's page did not start: ${page.problems.slice(-10).join('\n')}`);
    assert.equal(await inPage(page, "pageTest.vote('owner', 'noodles')"), 'ok');
    assert.equal(await inPage(page, "pageTest.ask('Lunch?')"), 'ok');
    assert.ok(await until(async () => /noodles/.test((await inPage(page, "document.getElementById('votes').innerHTML")) ?? ''), 20000));
    const looks = await lookAtSnapshot({ call, id, otherId, ownerPage: page, ownerHost: await inPage(page, 'location.host'), port, name });

    const url = `open-artifacts://artifact/${id}`;
    const votes = await call('ArtifactData', { action: 'list', url, collection: 'votes' });
    assert.ok(JSON.stringify(votes).includes('noodles') && !JSON.stringify(votes).includes('pizza'), JSON.stringify(votes));
    const config = await call('ArtifactData', { action: 'get', url, collection: 'config', doc_id: 'main' });
    assert.match(JSON.stringify(config), /Lunch\?/);

    await sleep(Math.max(0, looks.at(-1).expiresAt - Date.now()) + 1000);
    for (const look of looks) {
      assert.equal((await asHost(port, look.url.host, look.url.pathname)).status, 403, 'the address ended');
      assert.equal((await asHost(port, look.host, `${look.pathname}logo.svg`)).status, 403, 'and so did the page host it loaded');
    }
    assert.equal(await inPage(page, "document.getElementById('question').textContent"), 'Lunch?', "the owner's page goes on");
  } finally {
    await owner.close();
  }
}

const vars = (app, port) => ({
  OA_APP_ORIGIN: app,
  OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
  OA_TEST_SNAPSHOT_TTL_SECONDS: String(TTL),
  OA_OAUTH_CLIENTS: JSON.stringify([{ client_id: 'e2e', client_name: 'E2E client', redirect_uris: [REDIRECT] }]),
});

describe('a remote agent looks at a page by a snapshot address: the Node site, in Chrome', { skip: skip() }, () => {
  const ctx = { log: '' };

  before(async () => {
    ctx.port = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;
    const env = { ...process.env, ...vars(ctx.app, ctx.port), OA_DATA_DIR: path.join(tmpDir('page-snapshot'), 'data'), OA_PORT: String(ctx.port), OA_BIND: '127.0.0.1' };
    for (const key of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_PAGE_NETWORK']) delete env[key];
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.kill = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.kill);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    assert.ok(await until(signIn, 60000), `the host printed no sign-in address:\n${ctx.log}`);
    ctx.signIn = signIn();
  });

  after(async () => {
    if (ctx.host && ctx.host.exitCode === null) {
      const exited = new Promise(resolve => ctx.host.once('exit', resolve));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.kill();
    }
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp();
  });

  it('draws at two sizes, writes nothing, ends at its expiry', T, () => run({ ...ctx, name: 'node' }));
});

describe('a remote agent looks at a page by a snapshot address: the product Worker, in Chrome', { skip: skip() || wranglerMissing() }, () => {
  const ctx = {};
  const key = `owner-${randomBytes(12).toString('hex')}`;

  before(async () => {
    buildWorkers();
    ctx.port = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;
    ctx.signIn = `${ctx.app}/auth/sign-in#key=${key}`;
    ctx.server = await startWrangler({
      port: ctx.port,
      state: tmpDir('cloudflare-page-snapshot'),
      vars: { ...vars(ctx.app, ctx.port), OA_SIGNING_KEYS: randomBytes(32).toString('hex'), OA_OWNER_KEY: key },
      ready: async origin => (await fetch(`${origin}/__open-artifacts/health`)).status === 200,
    });
  });

  after(async () => {
    await ctx.server?.stop();
    removeTmp();
  });

  it('draws at two sizes, writes nothing, ends at its expiry', T, () => run({ ...ctx, name: 'worker' }));
});
