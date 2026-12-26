/**
 * An artifact's tasks: the store (frame/tasks.ts) on its own, and `GET`/`POST /api/frame/tasks` through the frame core.
 *
 * - A number is given once. Every change leaves one entry with what was before and after, written with it; a change that
 *   changes nothing writes nothing. A file that cannot be read is refused and stays as it is.
 * - Who acted is the server's word: a change without it is refused, a name the caller gives itself is kept apart, and
 *   nobody sends an actor or a history through the routes.
 * - Who may comment reads the tasks, who edits the artifact changes them, and nobody else learns anything; an open view
 *   hears only that they changed. Where a site holds the artifact, its copy on this computer is only read.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { TASKS_FILE, isTasksPath, serverWrittenPath, type Task, type TaskActor } from '@openartifactsai/protocol';
import { mountFrameCore, replyBytes, type FrameCore } from '../src/frame/core.ts';
import type { FrameEnv, FrameReply, FrameViewer } from '../src/frame/env.ts';
import { PLAIN_GUARD } from '../src/frame/files.ts';
import { TASK_COMMENTS_MAX, TASK_TEXT_MAX, TASK_TITLE_MAX, TaskStore, runTaskAction } from '../src/frame/tasks.ts';
import type { FrameEvent } from '../src/frame/wire.ts';

const roots: string[] = [];
const folder = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'oa-tasks-'));
  roots.push(root);
  return root;
};
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const agent: TaskActor = { kind: 'agent', id: 'ses_1', name: 'Agent', via: 'site', user: 'Ada' };
const owner: TaskActor = { kind: 'owner', id: 'u_1', name: 'Ada', via: 'site' };
const code = (wanted: string) => (error: unknown) => (error as { code?: string }).code === wanted;

describe('the tasks of an artifact', () => {
  it('go from open to done and back, each step one entry with what was before and after', () => {
    const store = new TaskStore(folder());
    assert.equal(store.create({ title: '  Trocar\n as cores ', text: 'As duas do topo', by: agent, declared: 'Bot' }).task.id, 'T-1');
    assert.equal(store.comment('t-1', { text: 'Comecei', by: agent }).task.state, 'fazendo');
    assert.equal(store.finish('T-1', { text: 'Pronto', by: agent }).task.state, 'feita');
    const { task } = store.reopen('T-1', { by: owner });
    assert.equal(task.title, 'Trocar as cores');
    assert.deepEqual(task.history.map((e) => [e.type, e.who.kind, e.text, e.before, e.after]), [
      ['created', 'agent', 'As duas do topo', null, { title: 'Trocar as cores', state: 'aberta' }],
      ['comment', 'agent', 'Comecei', null, null],
      ['state', 'agent', undefined, { state: 'aberta' }, { state: 'fazendo' }],
      ['state', 'agent', 'Pronto', { state: 'fazendo' }, { state: 'feita' }],
      ['state', 'owner', undefined, { state: 'feita' }, { state: 'aberta' }],
    ]);
    // What it says of itself is a label; the id the server knows it by is kept, not shown.
    assert.deepEqual(task.created_by, { kind: 'agent', name: 'Agent', via: 'site', user: 'Ada', declared: 'Bot' });
    assert.doesNotMatch(JSON.stringify(task), /ses_1|u_1/);
    assert.match(readFileSync(store.file, 'utf8'), /ses_1/);
  });

  it('a person’s comment does not say that the work began', () => {
    const store = new TaskStore(folder());
    store.create({ title: 'A', by: owner });
    assert.equal(store.comment('T-1', { text: 'Vale para o celular também', by: owner }).task.state, 'aberta');
  });

  it('what is so already writes nothing; said with a text, the text is a comment', () => {
    const store = new TaskStore(folder());
    store.create({ title: 'A', by: agent });
    store.finish('T-1', { by: agent });
    const was = readFileSync(store.file, 'utf8');
    assert.equal(store.finish('T-1', { by: agent }).changed, false);
    assert.equal(readFileSync(store.file, 'utf8'), was);
    const { task, changed } = store.finish('T-1', { text: 'Conferi de novo', by: agent });
    assert.deepEqual([changed, task.state, task.history.at(-1)!.type], [true, 'feita', 'comment']);
  });

  it('lists what is not done, newest first, and the done ones after when asked', () => {
    const store = new TaskStore(folder());
    for (const title of ['A', 'B', 'C']) store.create({ title, by: agent });
    store.finish('T-2', { by: agent });
    assert.deepEqual(store.list().tasks.map((t) => t.id), ['T-3', 'T-1']);
    assert.deepEqual(store.list({ all: true }).tasks.map((t) => t.id), ['T-3', 'T-1', 'T-2']);
    assert.deepEqual(store.list().counts, { aberta: 2, fazendo: 0, feita: 1 });
  });

  it('two stores of the same folder never give a number twice', () => {
    const root = folder();
    const stores = [new TaskStore(root), new TaskStore(root)];
    const ids = Array.from({ length: 20 }, (_, i) => stores[i % 2]!.create({ title: `N ${i}`, by: agent }).task.id);
    assert.equal(new Set(ids).size, 20);
  });

  it('a file that cannot be read is refused, and never written over', () => {
    for (const text of ['{"version": 1, "tasks": [', '{"version": 2, "tasks": []}', '{"version": 1, "tasks": [{"id": "T-1"}]}', '']) {
      const store = new TaskStore(folder());
      writeFileSync(store.file, text);
      assert.throws(() => store.list(), code('unavailable'), text);
      assert.throws(() => store.create({ title: 'A', by: agent }), code('unavailable'), text);
      assert.equal(readFileSync(store.file, 'utf8'), text);
    }
  });

  it('refuses a change without who made it, and one that is not whole', () => {
    const store = new TaskStore(folder());
    for (const by of [undefined, null, 'owner', { kind: 'owner' }, { kind: 'admin', id: 'x', name: 'x', via: 'site' }]) {
      assert.throws(() => store.create({ title: 'A', by: by as unknown as TaskActor }), code('invalid_argument'), JSON.stringify(by));
    }
    assert.equal(existsSync(store.file), false, 'nothing was written');
    for (const title of ['', '  ', undefined, 5, 'x'.repeat(TASK_TITLE_MAX + 1)]) assert.throws(() => store.create({ title, by: agent }), code('invalid_argument'));
    store.create({ title: 'A', by: agent });
    for (const text of ['', ' ', undefined, 'x'.repeat(TASK_TEXT_MAX + 1)]) assert.throws(() => store.comment('T-1', { text, by: agent }), code('invalid_argument'));
    for (const id of ['T-2', 'T-0', '1', '', null, '../T-1']) assert.throws(() => store.finish(id, { by: agent }), code('not_found'), String(id));
  });

  it('a task holds a fair number of comments, and still finishes', () => {
    const store = new TaskStore(folder());
    store.create({ title: 'A', by: owner });
    const doc = JSON.parse(readFileSync(store.file, 'utf8')) as { tasks: { history: unknown[] }[] };
    const entry = { at: '2026-01-01T00:00:00.000Z', by: owner, type: 'comment', text: 'x', before: null, after: null };
    doc.tasks[0]!.history.push(...Array.from({ length: TASK_COMMENTS_MAX }, () => entry));
    writeFileSync(store.file, JSON.stringify(doc));
    assert.throws(() => store.comment('T-1', { text: 'more', by: agent }), code('too_large'));
    assert.equal(store.finish('T-1', { by: agent }).task.state, 'feita');
  });

  it('refuses to create an ID beyond nine digits without altering the file, while keeping T-999999999 readable', () => {
    const store = new TaskStore(folder());
    writeFileSync(store.file, JSON.stringify({ version: 1, next: 999_999_999, tasks: [] }, null, 2) + '\n');
    const created = store.create({ title: 'Last valid id', by: agent });
    assert.equal(created.task.id, 'T-999999999');
    assert.equal(store.get('T-999999999').title, 'Last valid id');
    assert.equal(store.list().tasks[0]?.id, 'T-999999999');
    const before = readFileSync(store.file, 'utf8');
    assert.throws(
      () => store.create({ title: 'Overflow id', by: agent }),
      (error: unknown) => (error as { code?: string; status?: number }).code === 'too_large' && (error as { status?: number }).status === 409,
    );
    assert.equal(readFileSync(store.file, 'utf8'), before);
    assert.equal(store.get('T-999999999').history.length, 1);

    // Sparse imported/repaired counter already past 9 digits also fails closed without touching bytes.
    const sparse = new TaskStore(folder());
    const rawSparse = `${JSON.stringify({ version: 1, next: 1_000_000_000, tasks: [] }, null, 2)}\n`;
    writeFileSync(sparse.file, rawSparse);
    assert.throws(
      () => sparse.create({ title: 'Too big', by: agent }),
      (error: unknown) => (error as { code?: string; status?: number }).code === 'too_large' && (error as { status?: number }).status === 409,
    );
    assert.equal(readFileSync(sparse.file, 'utf8'), rawSparse);
    assert.deepEqual(sparse.list().tasks, []);
  });

  it('no action changes or removes what is recorded', () => {
    const store = new TaskStore(folder());
    store.create({ title: 'A', by: agent });
    for (const name of ['delete', 'edit', 'update', 'history', '']) assert.equal(runTaskAction(store, `open-artifacts.tasks.${name}`, { task: 'T-1', by: agent }), null);
    assert.equal(runTaskAction(store, 'open-artifacts.comments.read', {}), null);
    // What else comes with a change is not read.
    const out = runTaskAction(store, 'open-artifacts.tasks.comment', { task: 'T-1', text: 'Oi', by: agent, history: [], state: 'feita', at: '1999' }) as { task: Task };
    assert.deepEqual([out.task.state, out.task.history.length], ['fazendo', 3]);
  });

  it('the file is the server’s to write, under any name a disk takes for it', () => {
    for (const path of [TASKS_FILE, '_TASKS.JSON', '_tasks.json.', '_tasks.json.lock', '._tasks.json.tmp', '_tasks~1.jso', '_tasks.json/x', '_tasks.json::$DATA']) {
      assert.equal(isTasksPath(path), true, path);
      assert.equal(serverWrittenPath(path), true, path);
    }
    for (const path of ['tasks.json', 'db/_tasks.json', '_tasks.jsonl', '_tasks', 'my_tasks.json']) assert.equal(isTasksPath(path), false, path);
  });
});

// ---- the routes ----

const SHELL = 'https://inner.tasks.example.test';
const PAGE = 'https://page.tasks.example.test';
const person = (id: string, level: FrameViewer['level'], more: Partial<FrameViewer> = {}): FrameViewer => ({ id, name: `Name ${id}`, email: null, avatarUrl: null, color: '#000', level, guest: false, canComment: true, ...more });
const VIEWERS: Record<string, FrameViewer> = {
  owner: person('u_owner', 'owner'),
  editor: person('u_editor', 'admin'),
  local: person('local', 'owner'),
  commenter: person('u_commenter', 'view'),
  interact: person('u_interact', 'interact'),
  viewer: person('u_viewer', 'view', { canComment: false }),
  token: person('u_owner', 'owner', { readOnly: true }),
  snapshot: person('u_owner', 'owner', { snapshot: true }),
};

function mount(daemon: Record<string, unknown> = {}): { core: FrameCore; root: string } {
  const root = folder();
  writeFileSync(join(root, '.artifact.json'), JSON.stringify({ type: 'page', id: 'art_tasks00001', capabilities: {} }));
  const env = {
    id: 'art_tasks00001',
    title: 'Tasks',
    log: () => {},
    origins: { shell: SHELL, shellOrigins: [SHELL], content: PAGE, connectSrc: [], frameSrc: PAGE },
    viewer: (req: { headers: Record<string, unknown> }) => VIEWERS[String(req.headers['x-viewer'])]!,
    reader: () => null,
    pageOrigin: () => PAGE,
    people: () => [],
    withholdIdentity: true,
    admit: () => true,
    type: { label: 'tasks', fingerprint: () => 'fp', declaration: () => ({ key: 'tasks', capabilities: {}, monitoring: {} }), manifest: () => ({}), indexHtml: () => '<!doctype html>', file: () => null },
    client: { file: () => null },
    watch: null,
    restricted: true,
    contentSecurityPolicy: null,
    page: true,
    guard: PLAIN_GUARD,
    debug: () => false,
    daemon: { available: true, touch: async () => {}, presence: async () => null, ...daemon },
    agentHook: {},
  } as unknown as FrameEnv;
  return { core: mountFrameCore(root, env), root };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function ask(core: FrameCore, who: string, query = '', body?: unknown, origin = SHELL): Promise<{ status: number; body: any }> {
  const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? {}));
  const reply = (await core.request({ method: body === undefined ? 'GET' : 'POST', url: `/api/frame/tasks${query}`, headers: { origin, 'x-viewer': who, 'content-type': 'application/json' }, body: async () => bytes })) as FrameReply;
  const text = Buffer.from(replyBytes(reply.body) ?? new Uint8Array(0)).toString('utf8');
  try {
    return { status: reply.status, body: JSON.parse(text) };
  } catch {
    return { status: reply.status, body: text };
  }
}

describe('the tasks over the frame’s routes', () => {
  it('who edits changes them, who comments reads them, and nobody else learns anything', async () => {
    const { core } = mount();
    const made = await ask(core, 'owner', '', { op: 'create', title: 'A cor do topo' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.deepEqual(made.body.task.created_by, { kind: 'owner', name: 'Name u_owner', via: 'site' });
    assert.equal((await ask(core, 'editor', '', { op: 'comment', task: 'T-1', text: 'Vi' })).body.task.history.at(-1).who.kind, 'viewer');
    for (const who of ['owner', 'editor', 'commenter', 'interact']) {
      const list = await ask(core, who);
      assert.deepEqual([list.status, list.body.tasks.length, list.body.can_write], [200, 1, who === 'owner' || who === 'editor'], who);
      assert.equal((await ask(core, who, '?task=T-1')).body.task.history.length, 2, who);
    }
    for (const who of ['commenter', 'interact', 'viewer', 'token', 'snapshot']) assert.equal((await ask(core, who, '', { op: 'finish', task: 'T-1' })).status, 403, who);
    for (const who of ['viewer', 'token', 'snapshot']) {
      const list = await ask(core, who);
      assert.equal(list.status, 403, who);
      assert.doesNotMatch(JSON.stringify(list.body), /topo|T-1/, who);
    }
    assert.equal((await ask(core, 'owner', '', { op: 'finish', task: 'T-1' }, PAGE)).status, 403, 'not from the page');
    assert.equal((await ask(core, 'owner', '?task=T-1')).body.task.state, 'aberta', 'no refusal changed it');
  });

  it('nobody says who acts, when, or what is in the history', async () => {
    const { core, root } = mount();
    for (const extra of [{ by: agent }, { declared: 'Bot' }, { history: [] }, { state: 'feita' }, { at: '1999' }]) {
      assert.equal((await ask(core, 'owner', '', { op: 'create', title: 'A', ...extra })).status, 400, JSON.stringify(extra));
    }
    for (const body of [{ op: 'delete', task: 'T-1' }, { op: 'list' }, {}, 'not json', []]) assert.equal((await ask(core, 'owner', '', body)).status, 400, JSON.stringify(body));
    assert.equal(existsSync(join(root, TASKS_FILE)), false);
  });

  it('an open view hears that they changed, and nothing of what they say', async () => {
    const { core } = mount();
    const heard: Record<string, FrameEvent[]> = { commenter: [], viewer: [] };
    for (const who of ['commenter', 'viewer']) {
      core.connect({ method: 'GET', url: '/api/frame/events', headers: { origin: SHELL, 'x-viewer': who }, body: async () => new Uint8Array(0) }, `client_${who}_0001`, { send: (event) => void heard[who]!.push(event), end: () => {} });
    }
    await ask(core, 'owner', '', { op: 'create', title: 'Segredo' });
    assert.deepEqual(heard.commenter!.filter((e) => e.t === 'tasks'), [{ t: 'tasks' }]);
    assert.deepEqual(heard.viewer!.filter((e) => e.t === 'tasks'), []);
    assert.doesNotMatch(JSON.stringify(heard), /Segredo/);
  });

  it('on this computer, what a site holds is only read', async () => {
    const { core, root } = mount({ artifact: async () => ({ published: true }) });
    new TaskStore(root).create({ title: 'Do site', by: owner });
    const list = await ask(core, 'local');
    assert.deepEqual([list.status, list.body.can_write, list.body.tasks.length], [200, false, 1]);
    assert.equal((await ask(core, 'local', '', { op: 'finish', task: 'T-1' })).status, 409);
    const here = mount({ artifact: async () => ({}) });
    assert.equal((await ask(here.core, 'local', '', { op: 'create', title: 'Daqui' })).body.task.created_by.via, 'computer');
  });
});
