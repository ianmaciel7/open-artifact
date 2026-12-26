/**
 * The site's tasks (#510): who sees them, the states a task goes through, that only its owner allows and closes one,
 * that two takes at once give one winner, and that every change leaves exactly one history entry.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { SITE_TASK_ROUTES, type SiteTask, type SiteTaskList } from '@openartifactsai/protocol';
import { artifactTasks } from '../src/core/mcp/tasks-tool.ts';
import { HostTools } from '../src/core/mcp/tools.ts';
import type { AgentPrincipal, UserRecord } from '../src/core/types.ts';
import { makeApp, type TestApp } from './app-fixture.ts';

describe('the site’s tasks', () => {
  let app: TestApp;
  let ada: { user: UserRecord; cookie: string };
  let bo: { user: UserRecord; cookie: string };
  before(async () => {
    app = await makeApp();
    ada = await app.person('Ada');
    bo = await app.person('Bo');
  });
  after(() => app.close());

  const agentOf = (user: UserRecord, id: string, label: string, scopes = ['artifacts.read', 'artifacts.write']): AgentPrincipal => ({
    kind: 'agent', id, label, scopes, user: { kind: 'user', id: user.id, name: user.name, siteRole: 'member' },
  });
  const call = async (agent: AgentPrincipal, args: Record<string, unknown>) => artifactTasks(app.ctx, agent, args) as Promise<{ task: SiteTask } & Record<string, unknown>>;
  const refused = async (run: () => Promise<unknown>, code: string) => {
    await assert.rejects(run, (error: { code?: string }) => error.code === code);
  };
  const post = async (cookie: string, path: string, body: unknown) => app.fetch(path, { method: 'POST', cookie, body });
  const create = async (title: string, cookie = ada.cookie): Promise<SiteTask> => (await post(cookie, SITE_TASK_ROUTES.create, { title })).json() as Promise<SiteTask>;
  const act = async (id: string, action: string, extra: Record<string, unknown> = {}, cookie = ada.cookie) => post(cookie, SITE_TASK_ROUTES.act, { id, action, ...extra });
  const list = async (cookie = ada.cookie): Promise<SiteTaskList> => (await app.fetch(SITE_TASK_ROUTES.list, { cookie })).json() as Promise<SiteTaskList>;

  it('the owner’s request is queued; an agent takes it, comments, finishes; only the owner’s check closes it', async () => {
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    const dot = agentOf(ada.user, 'agt_dot', 'ChatGPT');
    const made = await create('  Fix the\nbutton  ');
    assert.equal(made.title, 'Fix the button');
    assert.equal(made.status, 'fila');
    assert.deepEqual(made.opened_by, { kind: 'owner', name: 'Ada' });

    const taken = (await call(claude, { action: 'take', task: made.id, as: 'Claude Code' })).task;
    assert.equal(taken.status, 'fazendo');
    assert.deepEqual(taken.holder, { kind: 'agent', name: 'Claude', says: 'Claude Code' });
    assert.equal(taken.held_by_you, true);

    // Another agent of the same person reads it and comments; it cannot take or finish it.
    await refused(() => call(dot, { action: 'take', task: made.id }), 'conflict');
    await refused(() => call(dot, { action: 'finish', task: made.id, result: 'mine' }), 'conflict');
    assert.equal((await call(dot, { action: 'read', task: made.id })).task.held_by_you, false);
    await call(dot, { action: 'comment', task: made.id, text: 'The review screen uses the same button.' });

    await refused(() => call(claude, { action: 'finish', task: made.id }), 'invalid_argument');
    const finished = (await call(claude, { action: 'finish', task: made.id, result: 'Pinned to the foot.', not_checked: 'A real phone.' })).task;
    assert.equal(finished.status, 'voce');
    assert.equal(finished.reason, 'conferir');
    assert.equal(finished.result, 'Pinned to the foot.');

    const listed = await list();
    assert.equal(listed.counts.voce, 1);
    assert.equal(listed.tasks[0]!.id, made.id, 'what waits for the owner comes first');

    const checked = (await (await act(made.id, 'check')).json()) as SiteTask;
    assert.equal(checked.status, 'feito');
    assert.equal(checked.outcome, 'feita');
    assert.deepEqual(checked.history!.map((event) => event.type), ['created', 'taken', 'comment', 'finished', 'checked']);
    assert.deepEqual(checked.history!.map((event) => event.seq), [1, 2, 3, 4, 5]);
    assert.deepEqual(checked.history![2]!.by, { kind: 'agent', name: 'ChatGPT' });
    assert.equal((await list()).counts.feito_today, 1);
    await refused(() => call(claude, { action: 'comment', task: made.id, text: 'late' }), 'conflict');
  });

  it('a task an agent opens waits for the owner; no agent action allows it', async () => {
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    const started = await call(claude, { action: 'start', title: 'Tidy the folder', request_key: 'tidy-folder-1' });
    assert.equal(started.task.status, 'voce');
    assert.equal(started.task.reason, 'aprovar');
    assert.equal(started.changed, true);
    const again = await call(claude, { action: 'start', title: 'Tidy the folder', request_key: 'tidy-folder-1' });
    assert.equal(again.task.id, started.task.id);
    assert.equal(again.changed, false);
    await refused(() => call(claude, { action: 'take', task: started.task.id }), 'conflict');
    await refused(() => call(claude, { action: 'approve', task: started.task.id }), 'invalid_argument');
    assert.equal((await act(started.task.id, 'check')).status, 409, 'not the action of this state');
    const approved = (await (await act(started.task.id, 'approve')).json()) as SiteTask;
    assert.equal(approved.status, 'fila');
    assert.equal((await call(claude, { action: 'take', task: started.task.id })).task.status, 'fazendo');
    const released = (await call(claude, { action: 'release', task: started.task.id, reason: 'Out of time.' })).task;
    assert.equal(released.status, 'fila');
    assert.equal(released.holder, undefined);
  });

  it('of several takes at once exactly one wins, and one entry is written', async () => {
    const made = await create('Race');
    const agents = Array.from({ length: 6 }, (_, i) => agentOf(ada.user, `agt_race_${i}`, `Agent ${i}`));
    const results = await Promise.allSettled(agents.map((agent) => call(agent, { action: 'take', task: made.id })));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    const after = (await call(agents[0]!, { action: 'read', task: made.id })).task;
    assert.deepEqual(after.history!.map((event) => event.type), ['created', 'taken']);
  });

  it('send back, stop, reopen and refuse move the task and free it; a stale etag is refused', async () => {
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    const made = await create('Back and forth');
    await call(claude, { action: 'take', task: made.id });
    const finished = (await call(claude, { action: 'finish', task: made.id, result: 'Done.' })).task;
    assert.equal((await act(made.id, 'send_back', { etag: finished.etag - 1 })).status, 409);
    const back = (await (await act(made.id, 'send_back', { text: 'Not on the phone.', etag: finished.etag })).json()) as SiteTask;
    assert.equal(back.status, 'fila');
    assert.equal(back.holder, undefined);
    assert.equal(back.result, undefined);
    const stopped = (await (await act(made.id, 'stop')).json()) as SiteTask;
    assert.equal(stopped.outcome, 'parada');
    assert.equal((await act(made.id, 'stop')).status, 409);
    assert.equal(((await (await act(made.id, 'reopen')).json()) as SiteTask).status, 'fila');
    const proposed = (await call(claude, { action: 'start', title: 'Proposal' })).task;
    assert.equal(((await (await act(proposed.id, 'refuse')).json()) as SiteTask).outcome, 'recusada');
  });

  it('nobody else learns a task exists: another person, their agent, a visitor, a read-only connection', async () => {
    const made = await create('Private');
    assert.equal((await act(made.id, 'stop', {}, bo.cookie)).status, 404);
    assert.equal((await app.fetch(`${SITE_TASK_ROUTES.read}?id=${made.id}`, { cookie: bo.cookie })).status, 404);
    assert.equal((await list(bo.cookie)).tasks.length, 0);
    await refused(() => call(agentOf(bo.user, 'agt_bo', 'Bo’s agent'), { action: 'read', task: made.id }), 'not_found');
    assert.equal((await app.fetch(SITE_TASK_ROUTES.list)).status, 401);
    assert.equal((await app.fetch(SITE_TASK_ROUTES.create, { method: 'POST', body: { title: 'x' } })).status, 401);
    const reader = agentOf(ada.user, 'agt_reader', 'Reader', ['artifacts.read']);
    assert.equal((await call(reader, { action: 'read', task: made.id })).task.id, made.id);
    await refused(() => call(reader, { action: 'take', task: made.id }), 'not_granted');
  });

  it('a folder files a task only when it is the owner’s own; bad input is refused', async () => {
    const mine = await app.catalog.createFolder({ name: 'Project', createdBy: ada.user.id });
    const theirs = await app.catalog.createFolder({ name: 'Other', createdBy: bo.user.id });
    const filed = (await (await post(ada.cookie, SITE_TASK_ROUTES.create, { title: 'Filed', folder_id: mine.id })).json()) as SiteTask;
    assert.deepEqual(filed.folder, { id: mine.id, name: 'Project' });
    assert.equal((await post(ada.cookie, SITE_TASK_ROUTES.create, { title: 'Filed', folder_id: theirs.id })).status, 404);
    assert.equal((await post(ada.cookie, SITE_TASK_ROUTES.create, { title: '   ' })).status, 400);
    assert.equal((await post(ada.cookie, SITE_TASK_ROUTES.create, { title: 'x'.repeat(201) })).status, 400);
    assert.equal((await act(filed.id, 'explode')).status, 400);
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    await refused(() => call(claude, { action: 'take', task: filed.id, result: 'x' }), 'invalid_argument');
    const inFolder = (await artifactTasks(app.ctx, claude, { action: 'list', folder_id: mine.id })) as unknown as SiteTaskList;
    assert.deepEqual(inFolder.tasks.map((task) => task.id), [filed.id]);
  });

  it('the owner and an agent both rewrite an open task; each mark that changes leaves one entry; a closed task takes none', async () => {
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    const made = (await (await post(ada.cookie, SITE_TASK_ROUTES.create, { title: 'Chart per subject', priority: 'low', due_on: '2026-12-30' })).json()) as SiteTask;
    assert.equal(made.priority, 'low');
    assert.equal(made.due_on, '2026-12-30');

    const set = (await (await act(made.id, 'set', { priority: 'urgent', due_on: null, title: 'Chart by subject' })).json()) as SiteTask;
    assert.equal(set.priority, 'urgent');
    assert.equal(set.due_on, undefined);
    assert.equal(set.title, 'Chart by subject');
    assert.equal(set.status, 'fila');
    assert.deepEqual(set.history!.filter((entry) => entry.type === 'changed').map((entry) => entry.text), ['title', 'priority=urgent', 'due_on=']);
    // The same marks again change nothing and write nothing.
    const same = (await (await act(made.id, 'set', { priority: 'urgent' })).json()) as SiteTask;
    assert.equal(same.etag, set.etag);

    const edited = (await call(claude, { action: 'edit', task: made.id, detail: 'One bar per subject.', priority: null, as: 'Claude Code' })).task;
    assert.equal(edited.detail, 'One bar per subject.');
    assert.equal(edited.priority, undefined);
    assert.deepEqual(edited.history!.at(-1)!.by, { kind: 'agent', name: 'Claude', says: 'Claude Code' });

    assert.equal((await act(made.id, 'set', { priority: 'soon' })).status, 400);
    assert.equal((await act(made.id, 'set', { due_on: '2026-02-30' })).status, 400);
    await refused(() => call(agentOf(bo.user, 'agt_bo', 'Bo bot'), { action: 'edit', task: made.id, title: 'Mine' }), 'not_found');
    await act(made.id, 'stop');
    assert.equal((await act(made.id, 'set', { priority: 'low' })).status, 409);
    await refused(() => call(claude, { action: 'edit', task: made.id, title: 'Late' }), 'conflict');
  });

  it('the hosted tools list ArtifactTasks with an effect for every action', () => {
    const tools = new HostTools({ ctx: app.ctx, services: {} as never, config: { issuer: app.config.appOrigin, resource: `${app.config.appOrigin}/mcp` } as never, agent: agentOf(ada.user, 'agt_claude', 'Claude') });
    const tool = tools.definitions().find((definition) => definition.name === 'ArtifactTasks') as { inputSchema: { properties: { action: { enum: string[] } } }; actions: Record<string, string> };
    assert.deepEqual(Object.keys(tool.actions), tool.inputSchema.properties.action.enum);
  });

  it('refuses Bearer tokens (issued MCP token or unknown) on every task HTTP route', async () => {
    const made = await create('Session only');
    const issued = await app.catalog.issueAgentToken({
      userId: ada.user.id,
      label: 'Claude',
      scopes: ['artifacts.read', 'artifacts.write'],
      accessTtlMs: 3600_000,
    });
    for (const token of [issued.accessToken, 'oat_unknown']) {
      const headers = { authorization: `Bearer ${token}` };
      assert.equal((await app.fetch(SITE_TASK_ROUTES.list, { headers })).status, 401);
      assert.equal((await app.fetch(`${SITE_TASK_ROUTES.read}?id=${made.id}`, { headers })).status, 401);
      assert.equal((await app.fetch(SITE_TASK_ROUTES.create, { method: 'POST', headers, body: { title: 'No' } })).status, 401);
      assert.equal((await app.fetch(SITE_TASK_ROUTES.act, { method: 'POST', headers, body: { id: made.id, action: 'stop' } })).status, 401);
      // Even alongside a valid owner cookie, a Bearer header must never pass as a browser session.
      assert.equal((await app.fetch(SITE_TASK_ROUTES.act, { method: 'POST', cookie: ada.cookie, headers, body: { id: made.id, action: 'stop' } })).status, 401);
    }
  });

  it('rejects prototype action keys and non-string actions in ArtifactTasks with invalid_argument', async () => {
    const claude = agentOf(ada.user, 'agt_claude', 'Claude');
    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty', 42, { toString: () => 'list' }, null]) {
      await refused(() => call(claude, { action: bad }), 'invalid_argument');
    }
  });

  it('lists open tasks with histories and folder names in a constant number of SQL queries (no N+1)', async () => {
    const person = await app.person('NoNPlusOne');
    const f1 = await app.catalog.createFolder({ name: 'Alpha', createdBy: person.user.id });
    const f2 = await app.catalog.createFolder({ name: 'Beta', createdBy: person.user.id });
    const f3 = await app.catalog.createFolder({ name: 'Gamma', createdBy: person.user.id });
    const folderIds = [f1.id, f2.id, f3.id];

    const countListQueries = async (): Promise<{ queries: number; answer: SiteTaskList }> => {
      const driver = app.ctx.catalog.driver;
      const origAll = driver.all.bind(driver);
      const origGet = driver.get.bind(driver);
      let queries = 0;
      driver.all = (async (...args: Parameters<typeof driver.all>) => { queries++; return origAll(...args); }) as typeof driver.all;
      driver.get = (async (...args: Parameters<typeof driver.get>) => { queries++; return origGet(...args); }) as typeof driver.get;
      try {
        const response = await app.fetch(SITE_TASK_ROUTES.list, { cookie: person.cookie });
        assert.equal(response.status, 200);
        return { queries, answer: (await response.json()) as SiteTaskList };
      } finally {
        driver.all = origAll;
        driver.get = origGet;
      }
    };

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const created = (await (await post(person.cookie, SITE_TASK_ROUTES.create, { title: `Task ${i}`, folder_id: folderIds[i % folderIds.length] })).json()) as SiteTask;
      ids.push(created.id);
    }
    const closedRes = await act(ids[0]!, 'stop', {}, person.cookie);
    assert.equal(closedRes.status, 200);
    const small = await countListQueries();

    for (let i = 3; i < 12; i++) {
      const created = (await (await post(person.cookie, SITE_TASK_ROUTES.create, { title: `Task ${i}`, folder_id: folderIds[i % folderIds.length] })).json()) as SiteTask;
      ids.push(created.id);
    }
    const large = await countListQueries();

    assert.equal(large.queries, small.queries, `query count must not grow with task count (small=${small.queries}, large=${large.queries})`);
    assert.ok(large.queries <= 8, `expected constant <= 8 SQL queries (auth + list), got ${large.queries}`);
    const open = large.answer.tasks.filter((task) => task.status !== 'feito');
    const closed = large.answer.tasks.filter((task) => task.status === 'feito');
    assert.equal(open.length, 11);
    assert.equal(closed.length, 1);
    for (const task of open) {
      assert.ok(Array.isArray(task.history) && task.history.length === 1, `open task ${task.id} includes history`);
      assert.ok(task.folder && ['Alpha', 'Beta', 'Gamma'].includes(task.folder.name));
    }
    assert.equal(closed[0]!.history, undefined, 'closed task omits history on list');
  });

  it('performs multi-field edit atomically, checks etag on comment, and enforces SITE_TASK_EVENTS_MAX on edit', async () => {
    const made = (await (await post(ada.cookie, SITE_TASK_ROUTES.create, { title: 'Original title', priority: 'low', due_on: '2026-12-30' })).json()) as SiteTask;
    // Multi-field set bumps etag once and appends sequential history entries.
    const edited = (await (await act(made.id, 'set', { title: 'Updated title', priority: 'high', due_on: '2027-01-05', etag: made.etag })).json()) as SiteTask;
    assert.equal(edited.etag, made.etag + 1);
    assert.equal(edited.title, 'Updated title');
    assert.equal(edited.priority, 'high');
    assert.equal(edited.due_on, '2027-01-05');
    assert.deepEqual(edited.history!.filter((e) => e.type === 'changed').map((e) => e.text), ['title', 'priority=high', 'due_on=2027-01-05']);

    // Stale etag on multi-field set writes nothing at all.
    const staleSet = await act(made.id, 'set', { title: 'Stale', priority: 'urgent', etag: made.etag });
    assert.equal(staleSet.status, 409);
    const afterStaleSet = (await (await app.fetch(`${SITE_TASK_ROUTES.read}?id=${made.id}`, { cookie: ada.cookie })).json()) as SiteTask;
    assert.equal(afterStaleSet.title, 'Updated title');
    assert.equal(afterStaleSet.priority, 'high');
    assert.equal(afterStaleSet.etag, edited.etag);

    // Comment checks etag when supplied.
    assert.equal((await act(made.id, 'comment', { text: 'Stale note', etag: edited.etag - 1 })).status, 409);
    const commented = (await (await act(made.id, 'comment', { text: 'Fresh note', etag: edited.etag })).json()) as SiteTask;
    assert.equal(commented.etag, edited.etag + 1);
    assert.equal(commented.history!.at(-1)!.text, 'Fresh note');

    // Fill history to 299 entries (SITE_TASK_EVENTS_MAX - 1); a 2-field edit must fail atomically with zero partial writes.
    const currentCount = commented.history!.length;
    const statements = [];
    for (let seq = currentCount + 1; seq <= 299; seq++) {
      statements.push({
        sql: 'INSERT INTO task_events (task_id, seq, at, actor_kind, actor_id, actor_label, says, type, text, from_status, to_status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)',
        params: [made.id, seq, '2026-12-26T00:00:00.000Z', 'owner', ada.user.id, ada.user.name, 'comment', `pad ${seq}`],
      });
    }
    await app.ctx.catalog.driver.batch(statements);
    const overCap = await act(made.id, 'set', { title: 'Should not save', priority: 'low', etag: commented.etag });
    assert.equal(overCap.status, 409);
    const afterCap = (await (await app.fetch(`${SITE_TASK_ROUTES.read}?id=${made.id}`, { cookie: ada.cookie })).json()) as SiteTask;
    assert.equal(afterCap.title, 'Updated title');
    assert.equal(afterCap.priority, 'high');
    assert.equal(afterCap.history!.length, 299);
    // A single-field edit fits at 300 exactly.
    const exactCap = await act(made.id, 'set', { priority: 'medium', etag: commented.etag });
    assert.equal(exactCap.status, 200);
    assert.equal(((await exactCap.json()) as SiteTask).history!.length, 300);
    // Past 300, both comment and edit are refused.
    assert.equal((await act(made.id, 'comment', { text: 'One too many' })).status, 409);
    assert.equal((await act(made.id, 'set', { priority: 'low' })).status, 409);
  });

  it('enforces SITE_TASK_OPEN_MAX on create', async () => {
    const person = await app.person('CapOwner');
    const now = new Date().toISOString();
    const statements = [];
    for (let i = 0; i < 200; i++) {
      statements.push({
        sql: `INSERT INTO tasks (id, owner_user, folder_id, title, detail, status, priority, due_on, reason, opened_kind, opened_label, opened_says, request_key, etag, write_id, created_at, updated_at)
          VALUES (?, ?, NULL, ?, NULL, 'fila', NULL, NULL, NULL, 'owner', 'CapOwner', NULL, NULL, 1, 'w0', ?, ?)`,
        params: [`tsk_cap_${i}`, person.user.id, `Open ${i}`, now, now],
      });
    }
    await app.ctx.catalog.driver.batch(statements);
    const res = await post(person.cookie, SITE_TASK_ROUTES.create, { title: 'Task 201' });
    assert.equal(res.status, 409);
  });
});
