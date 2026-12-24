// End-to-end test of an artifact's tasks, in Chrome: a real daemon (in this process, from source, in a temporary home),
// an agent that opens a task and comments on it with ArtifactComments, and the owner who follows it in the Dev panel's
// Andamento tab and writes there too. What the agent does shows without a reload and leaves what the owner is typing,
// and the focus, where they were. The whole of it works from the keyboard, and every control has a name. The page's
// frame is opened at its own address, so only Chrome is needed and nothing built.
//
// OA_E2E_SHOTS=<folder> saves what the tab shows at each step (dev-tasks-*.png).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { browserOff, removeTmp, tmpDir } from './lib/target.mjs';

const T = { timeout: 60000 };
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
const shots = screenshots();

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe("an artifact's tasks in the Dev panel", { skip }, () => {
  const ctx = {};
  const run = expression => ctx.page.evaluate(expression);
  const until = async expression => assert.ok(await ctx.page.waitFor(`window === top && (${expression})`, 10000), `not so: ${expression}\n${await run("document.getElementById('devBody')?.innerText")}`);
  const press = async selector => {
    const at = await run(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await ctx.page.click(at.x, at.y);
  };
  const said = () => run("document.querySelector('.dev-tasks .dev-said').textContent");
  const focused = () => run("document.activeElement.dataset.key ?? document.activeElement.id");
  const agent = async args => {
    const out = await ctx.daemon.tools.call('ArtifactComments', { url: ctx.url, ...args }, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };

  before(async () => {
    const tmp = tmpDir('dev-tasks');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, { OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'), OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers') });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-dev-tasks', workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Tarefas', capabilities: { db: true, dev: true }, open: 'never' }, ctx.caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    ctx.url = made.url;
    await ctx.daemon.tools.call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': '<!doctype html><title>Tarefas</title><h1>Painel</h1>' } }, ctx.caller);
    await agent({ action: 'task_create', title: 'Trocar <b>as cores</b> do gráfico', text: 'As do topo.', as: 'Ajudante' });
    ctx.browser = await launch({ width: 1280, height: 720 });
    const address = (await ctx.daemon.openPage(ctx.daemon.store.require(made.url))).page;
    ctx.page = await ctx.browser.load(address, { ready: "!!document.getElementById('devOpen')", ignore: [/favicon\.ico/, /comments\.(js|css)/] });
    await ctx.page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  }, { timeout: 120000 });

  after(async () => {
    try {
      await ctx.browser?.close();
    } finally {
      await ctx.daemon?.close();
      removeTmp();
    }
  });

  it('the Andamento tab lists them, and one opens to what was done, by whom, and what it said of itself', T, async () => {
    await press('#devOpen');
    await until("!document.getElementById('devPanel').hidden");
    await press('#devTab-andamento');
    await until("document.querySelectorAll('.dev-task').length === 1");
    assert.equal(await run("document.querySelector('.dev-tasks h3').textContent"), 'Tarefas (1)');
    assert.equal(await run("document.querySelector('.dev-task .dev-fold').textContent"), 'T-1 Trocar <b>as cores</b> do gráfico', 'text, never markup');
    assert.equal(await run("document.querySelector('.dev-task-state').textContent"), 'Aberta');
    await press('.dev-task .dev-fold');
    await until("document.querySelectorAll('.dev-task-event').length === 1");
    const entry = await run("document.querySelector('.dev-task-event').textContent");
    assert.match(entry, /abriu a tarefa/);
    assert.match(entry, /neste computador/);
    assert.match(entry, /diz ser “Ajudante”/);
    await shots(ctx.page, 'dev-tasks-1-open.png');
  });

  it('what the agent does meanwhile shows by itself, and leaves the words being typed and the focus alone', T, async () => {
    await press('.dev-task textarea');
    await ctx.page.type('Prefiro o azul');
    await agent({ action: 'task_comment', task: 'T-1', text: 'Comecei pelas duas primeiras.' });
    await until("document.querySelectorAll('.dev-task-event').length === 3");
    assert.equal(await run("document.querySelector('.dev-task-state').textContent"), 'Fazendo');
    assert.equal(await run("document.querySelector('.dev-task textarea').value"), 'Prefiro o azul');
    assert.equal(await focused(), 'text:T-1');
    await ctx.page.type(' escuro');
    assert.equal(await run("document.querySelector('.dev-task textarea').value"), 'Prefiro o azul escuro');
    // An agent's card drawn in the same tab does not take them either.
    await ctx.daemon.tools.call('ArtifactData', { action: 'set', url: ctx.url, path: 'andamento/a1', data: { order: 1, status: 'fazendo', title: 'Um cartão' } }, ctx.caller);
    await until("document.querySelectorAll('#devBody > div .dev-card').length === 1");
    assert.equal(await run("document.querySelector('.dev-task textarea').value"), 'Prefiro o azul escuro');
    assert.equal(await focused(), 'text:T-1');
  });

  it('the owner comments, finishes and reopens from the keyboard; the server says who', T, async () => {
    await run("document.querySelector('[data-key=\"say:T-1\"]').focus()");
    await ctx.page.press('Enter');
    await until("document.querySelectorAll('.dev-task-event').length === 4");
    assert.equal(await said(), 'T-1 comentada.');
    assert.equal(await run("document.querySelector('.dev-task textarea').value"), '');
    await run("document.querySelector('[data-key=\"turn:T-1\"]').focus()");
    await ctx.page.press('Enter');
    await until("!!document.querySelector('[data-key=\"done\"]') && document.querySelector('.dev-tasks h3').textContent === 'Tarefas (0)'");
    assert.equal(await run("document.querySelectorAll('.dev-task').length"), 0, 'what is done is folded');
    assert.ok(await run("document.querySelector('.dev-tasks').contains(document.activeElement)"), 'the focus stays in the part');
    await run("document.querySelector('[data-key=\"done\"]').focus()");
    await ctx.page.press('Enter');
    await until("document.querySelectorAll('.dev-task').length === 1");
    assert.equal(await focused(), 'done');
    const { task } = await agent({ action: 'task_list', task: 'T-1' });
    assert.deepEqual(task.history.slice(-2).map(e => [e.type, e.who.kind, e.who.via, e.text]), [['comment', 'owner', 'computer', 'Prefiro o azul escuro'], ['state', 'owner', 'computer', undefined]]);
    await run("document.querySelector('[data-key=\"turn:T-1\"]').focus()");
    await ctx.page.press('Enter');
    await until("document.querySelector('.dev-tasks h3').textContent === 'Tarefas (1)'");
  });

  it('a new task from the panel, where an empty title is not sent', T, async () => {
    await press('[data-key="new"]');
    assert.equal(await focused(), 'new-title');
    await ctx.page.press('Enter');
    assert.equal(await said(), 'Escreva o título da tarefa.');
    await ctx.page.type('Conferir no celular');
    await ctx.page.press('Enter');
    await until("document.querySelectorAll('.dev-tasks .dev-task').length === 2");
    assert.equal(await said(), 'T-2 criada.');
    assert.equal(await focused(), 'open:T-2');
    assert.equal(await run("document.querySelector('.dev-tasks-new').getClientRects().length"), 0, 'its form is put away');
  });

  it('every control has a name, and nothing leaves the panel at its least width', T, async () => {
    assert.deepEqual(await run("[...document.querySelectorAll('.dev-tasks :is(button, input, textarea)')].filter(el => !(el.getAttribute('aria-label') || (el.tagName === 'BUTTON' && el.textContent.trim()))).map(el => el.outerHTML)"), []);
    await run("document.getElementById('devEdge').focus()");
    await ctx.page.press('Home');
    await until("document.getElementById('devPanel').getBoundingClientRect().width === 320");
    assert.deepEqual(await run("(() => { const p = document.getElementById('devPanel').getBoundingClientRect(); return [...document.querySelectorAll('.dev-tasks *')].filter(el => { const r = el.getBoundingClientRect(); return r.width && (r.left < p.left - 0.5 || r.right > p.right + 0.5); }).map(el => el.className); })()"), []);
    await shots(ctx.page, 'dev-tasks-2-narrow.png');
  });
});
