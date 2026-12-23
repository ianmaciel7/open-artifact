// The Shell's Ask pane on an artifact whose owner session runs on hooks alone (no adapter): a real daemon
// (`open-artifacts daemon run`, from source, a temporary OPEN_ARTIFACTS_HOME on a free port) with the built Page type,
// in the Shell, in Chrome. The session's hooks run through the command line (`open-artifacts hook`), as its app runs
// them.
//
// 2026-12-07: a message sent from the Ask pane showed twice, and the agent's reply under each, also after a reload.
// The daemon says where a request stands (`request/state`, with what was sent) as soon as it waits; the send's answer
// comes after the wake merge window, and the pane added the message again then.
//
//  (a) Sent: the pane shows the message once, once the send has answered.
//  (b) The turn takes it (`UserPromptSubmit`) and ends (`Stop`, with the agent's last message): the pane shows the reply
//      once, under the one message.
//  (c) After a reload, still one message and one reply.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HARNESS = 'claude-code';
const SESSION = 'ask-reply-1';
const WORDS = 'Rename the brand to Open Artifacts';
const REPLY = 'Renamed the brand to **Open Artifacts** in the title and the footer.';

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  // A Page has no server, so nothing of it is built: its folder is enough.
  if (!fs.existsSync(path.join(typePath('page'), 'artifact-type.json'))) return `page is not in ${typePath('page')}`;
  return fs.existsSync(path.join(repoRoot, 'dist/daemon/shell/index.html')) ? false : 'the Shell is not built (npm run build)';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const PANE = `document.querySelector('aside[aria-label^="Chat with "]')`;
const ASK_BUTTON = `[...document.querySelectorAll('header button')].find(b => b.textContent.trim() === 'Chat')`;

/** What the Ask pane shows: the messages sent (their words) and the agent's replies, in order, and its status line. */
const pane = page =>
  page.evaluate(`(() => {
    const aside = ${PANE};
    if (!aside) return null;
    const items = [...aside.querySelectorAll('ol > li')];
    return {
      sent: items.filter(li => li.dataset.testid !== 'ask-reply').map(li => li.innerText),
      replies: items.filter(li => li.dataset.testid === 'ask-reply').map(li => li.innerText),
      status: aside.querySelector('[role="status"]')?.innerText ?? '',
    };
  })()`);

/**
 * Clicks `element` (an expression in the Shell's page) with the real mouse, once it holds still: the Ask pane opening
 * moves what is beside the artifact's frame, and a press where it was a moment ago lands in the frame.
 */
async function click(page, element, what) {
  const centre = () => page.evaluate(`(() => { const b = (${element})?.getBoundingClientRect(); return b?.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; })()`);
  let at = null;
  assert.ok(
    await until(async () => {
      const first = await centre();
      await sleep(200);
      at = await centre();
      return first && at && first.x === at.x && first.y === at.y;
    }, 15000),
    `nothing to click, or it never held still: ${what}`,
  );
  await page.click(at.x, at.y);
}

/** Opens the Ask pane when it is not open. */
async function openPane(page) {
  if (await page.evaluate(`Boolean(${PANE})`)) return;
  await click(page, ASK_BUTTON, 'the Ask button');
  assert.ok(
    await until(() => page.evaluate(`Boolean(${PANE}?.querySelector('form textarea'))`), 15000),
    `the Ask pane did not open: ${await page.evaluate(`JSON.stringify({ asides: [...document.querySelectorAll('aside')].map(a => a.getAttribute('aria-label')), buttons: [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean) })`)}`,
  );
}

describe("the Shell's Ask pane with a session that runs on hooks", { skip: skip() }, () => {
  const ctx = {};

  /** Runs `open-artifacts hook <event>` as the session's app does, with `input` on stdin; its output, parsed. */
  const hook = (event, input) => {
    const run = spawnSync(process.execPath, [CLI, 'hook', event, '--harness', HARNESS], { env: ctx.env, cwd: ctx.workspace, input: JSON.stringify({ session_id: SESSION, cwd: ctx.workspace, hook_event_name: event, ...input }), encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, `hook ${event}: ${run.stderr}`);
    return run.stdout.trim() ? JSON.parse(run.stdout) : null;
  };

  /** An Artifact tool call as the session (`tools.call`, as the command line makes it). */
  const call = async args => {
    const daemon = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    const res = await fetch(`${daemon.url}/api/open-artifacts.tools.call`, {
      method: 'POST',
      headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Artifact', arguments: args, caller: { harness: HARNESS, session: SESSION, workspace: ctx.workspace } }),
    });
    const result = await res.json();
    assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
    return result;
  };

  before(async () => {
    const root = tmpDir('shell-ask-reply');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('page'), path.join(builtin, 'page'), { recursive: true });
    ctx.env = {
      ...process.env,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN', 'OPEN_ARTIFACTS_WAKE_MERGE_MS']) delete ctx.env[name];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.browser = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    if (ctx.daemon?.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp();
  });

  it('(a) shows a sent message once, (b) the reply once under it, (c) and the same after a reload', { timeout: 120000 }, async () => {
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Brand page', open: 'never' });
    const page = await ctx.browser.load(made.view_url, { ready: `Boolean(${ASK_BUTTON})` });
    try {
      await openPane(page);
      const field = `${PANE}.querySelector('form textarea')`;
      await click(page, field, 'the Ask field');
      assert.ok(await until(() => page.evaluate(`document.activeElement === ${field}`), 5000), `the Ask field has no focus: ${await page.evaluate('document.activeElement?.outerHTML.slice(0, 200)')}`);
      await page.cdp('Input.insertText', { text: WORDS });
      assert.ok(await until(() => page.evaluate(`${field}.value === ${JSON.stringify(WORDS)}`), 5000), `the Ask field holds ${JSON.stringify(await page.evaluate(`${field}.value`))}`);
      await page.press('Enter');

      // (a) The send answers after the wake merge window; the daemon said the request waits before that.
      assert.ok(await until(async () => {
        const now = await pane(page);
        return now && now.status && now.status !== 'Sending…';
      }, 15000), `the send did not answer: ${JSON.stringify(await pane(page))}`);
      await sleep(500);
      let now = await pane(page);
      assert.equal(now.sent.filter(text => text.includes(WORDS)).length, 1, `the message shows ${now.sent.length} times: ${JSON.stringify(now.sent)}`);

      // (b) The session's next turn takes it, and its Stop hook hands the agent's last message over.
      const taken = hook('UserPromptSubmit', { prompt: 'go on' });
      assert.ok(JSON.stringify(taken).includes(WORDS), `UserPromptSubmit did not hand over the request: ${JSON.stringify(taken)}`);
      hook('Stop', { stop_hook_active: false, last_assistant_message: REPLY });
      assert.ok(await until(async () => ((await pane(page))?.replies.length ?? 0) > 0, 15000), `no reply shows: ${JSON.stringify(await pane(page))}`);
      await sleep(500);
      now = await pane(page);
      assert.equal(now.sent.length, 1, `the message shows ${now.sent.length} times: ${JSON.stringify(now.sent)}`);
      assert.equal(now.replies.length, 1, `the reply shows ${now.replies.length} times`);
      assert.ok(now.replies[0].includes('Renamed the brand to Open Artifacts'), `the reply reads ${JSON.stringify(now.replies[0])}`);
      assert.ok(now.sent[0].includes('handled'), `the message says ${JSON.stringify(now.sent[0])}`);

      // (c) A reload reads the tab's kept messages and the daemon's requests again.
      await page.evaluate('setTimeout(() => location.reload(), 0)');
      await sleep(1000);
      assert.ok(await until(() => page.evaluate(`Boolean(${ASK_BUTTON})`).catch(() => false), 30000), 'the Shell did not load again');
      await openPane(page);
      assert.ok(await until(async () => ((await pane(page))?.replies.length ?? 0) > 0, 15000), `no reply after the reload: ${JSON.stringify(await pane(page))}`);
      now = await pane(page);
      assert.equal(now.sent.length, 1, `after the reload the message shows ${now.sent.length} times`);
      assert.equal(now.replies.length, 1, `after the reload the reply shows ${now.replies.length} times`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
