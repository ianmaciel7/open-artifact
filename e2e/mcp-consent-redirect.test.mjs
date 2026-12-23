// End-to-end test of the way back from the MCP consent page (issue #107), in Chrome: a web client whose callback
// redirects to another origin (a sign-in broker, then the app) is reached after Allow and after Deny.
//
// Chrome holds every redirect that follows a form to the `form-action` of the page the form is on, so only a real
// browser shows whether the person arrives. The site here is the MCP handler itself (packages/host/test/mcp-fixture.ts)
// behind https, with the client's callback and the app it goes on to on two more made-up `.example` origins: one server on
// 127.0.0.1 with a throwaway certificate. Nothing leaves this computer, and no real client or account is involved.
//
// Skipped (with the reason) with E2E_BROWSER=0, without Chrome, or without `openssl` to make the certificate.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { APP, CIMD_ID, CIMD_REDIRECT, makeMcpHost, pkce } from '../packages/host/test/mcp-fixture.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
/** Where the client's callback goes on to: the third origin. */
const WEB_APP = 'https://web-app.example';
const ARRIVED = `location.origin === ${JSON.stringify(WEB_APP)} && document.getElementById('arrived')`;
const button = decision => `document.querySelector('button[name=decision][value=${decision}]')`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch {
    return 'no openssl on PATH, to make a throwaway certificate';
  }
  return false;
}

describe('the way back from the MCP consent page, in Chrome', { skip: skip() }, () => {
  let dir, host, cookie, server, browser;
  /** The callback's requests, as the client got them. */
  let callbacks = [];
  /** What a case changes in the consent form's answer or the consent page on its way to Chrome. */
  let change = null;

  before(async () => {
    dir = tmpDir('mcp-consent');
    const [key, cert, config] = ['key.pem', 'cert.pem', 'openssl.cnf'].map(f => path.join(dir, f));
    fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=app.example\n');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', config, '-keyout', key, '-out', cert], { stdio: 'ignore' });
    host = await makeMcpHost();
    ({ cookie } = await host.person('Ada'));
    server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
      answer(req, res).catch(e => {
        res.statusCode = 500;
        res.end(String(e));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await launch({ args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP *.example 127.0.0.1:${server.address().port}`] });
  }, T);

  after(async () => {
    server?.closeAllConnections();
    server?.close();
    await host?.close();
    removeTmp();
    await browser?.close();
  });

  async function answer(req, res) {
    const origin = `https://${req.headers.host}`;
    if (req.url === '/favicon.ico') return void res.writeHead(204).end();
    if (origin === APP) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = Object.fromEntries(['content-type', 'sec-fetch-site', 'accept-language'].filter(h => req.headers[h]).map(h => [h, req.headers[h]]));
      let got = await host.fetch(req.url, { method: req.method, cookie, origin: req.headers.origin ?? null, headers, ...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}) });
      if (change) got = change(req, got);
      res.writeHead(got.status, Object.fromEntries(got.headers));
      return void res.end(Buffer.from(await got.arrayBuffer()));
    }
    const url = new URL(req.url, origin);
    if (`${url.origin}${url.pathname}` === CIMD_REDIRECT) {
      callbacks.push({ params: url.searchParams, referer: req.headers.referer ?? null });
      return void res.writeHead(302, { location: `${WEB_APP}/connected` }).end();
    }
    if (url.origin === WEB_APP) return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Web app</title><h1 id="arrived">Connected</h1>');
    res.writeHead(404).end();
  }

  /** The consent page of a new authorization request, open in Chrome. */
  async function consent({ ignore = [] } = {}) {
    callbacks = [];
    const { verifier, challenge } = pkce();
    const params = { response_type: 'code', client_id: CIMD_ID, redirect_uri: CIMD_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', resource: `${APP}/mcp` };
    const page = await browser.load(`${APP}/oauth/authorize?${new URLSearchParams(params)}`, { ready: button('approve'), ignore });
    return { page, verifier };
  }

  it('Allow arrives at the web app by itself, once, with a code that works', T, async () => {
    const { page, verifier } = await consent();
    await clickOn(page, button('approve'), 'Allow');
    assert.ok(await page.waitFor(ARRIVED, 15000), `still at ${await page.evaluate('location.host')}: ${page.problems.join('; ')}`);
    assert.equal(callbacks.length, 1);
    const [{ params, referer }] = callbacks;
    assert.equal(params.get('state'), 'st-1');
    assert.equal(params.get('iss'), APP);
    assert.equal(referer, null, 'the client is told no address of this site');
    const token = await host.fetch('/oauth/token', { form: { grant_type: 'authorization_code', code: params.get('code'), client_id: CIMD_ID, redirect_uri: CIMD_REDIRECT, code_verifier: verifier } });
    assert.equal(token.status, 200);
    const { access_token } = await token.json();
    const tools = await host.rpc(access_token, 'tools/list', {});
    assert.ok(tools.body.result.tools.some(t => t.name === 'Artifact'));
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  it('Deny arrives too, with access_denied and no code', T, async () => {
    const { page } = await consent();
    await clickOn(page, button('deny'), 'Deny');
    assert.ok(await page.waitFor(ARRIVED, 15000), page.problems.join('; '));
    assert.equal(callbacks.length, 1);
    assert.equal(callbacks[0].params.get('error'), 'access_denied');
    assert.equal(callbacks[0].params.get('code'), null);
    await page.close();
  });

  it('Continue arrives in a browser that does not go on by itself', T, async () => {
    change = (_req, got) => {
      got.headers.delete('refresh');
      return got;
    };
    try {
      const { page } = await consent();
      await clickOn(page, button('approve'), 'Allow');
      await clickOn(page, "document.querySelector('a.button')", 'Continue');
      assert.ok(await page.waitFor(ARRIVED, 15000), page.problems.join('; '));
      assert.equal(callbacks.length, 1);
      assert.deepEqual(page.problems, []);
      await page.close();
    } finally {
      change = null;
    }
  });

  // The reason for the page in between: the answer the site gave before, a redirect with the callback's origin allowed.
  it('a redirect as the answer is stopped at the second origin, with the consent page still showing', T, async () => {
    change = (req, got) => {
      if (req.method === 'POST') return new Response(null, { status: 303, headers: { location: got.headers.get('refresh').slice('0;url='.length) } });
      got.headers.set('content-security-policy', got.headers.get('content-security-policy').replace("form-action 'self'", `form-action 'self' ${new URL(CIMD_REDIRECT).origin}`));
      return got;
    };
    try {
      const { page } = await consent({ ignore: [/form-action/] });
      await clickOn(page, button('approve'), 'Allow');
      assert.equal(await page.waitFor(ARRIVED, 3000), false);
      assert.equal(callbacks.length, 1, 'the callback itself was allowed');
      assert.equal(await page.evaluate(`Boolean(${button('approve')})`), true);
      await page.close();
    } finally {
      change = null;
    }
  });
});
