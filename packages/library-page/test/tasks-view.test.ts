/**
 * TasksView regression tests: verified actor identity display, monotonic stale-response guard,
 * closed-task history preservation across background polls, and top-level error styling.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { SiteTask, SiteTaskList } from '@openartifactsai/protocol';
import { actorName, createTaskListGuard, holderName, mergeTaskList, mergeTaskView } from '../src/tasks-view.ts';
import { PAGE_CSS } from '../src/styles.ts';

const taskOf = (over: Partial<SiteTask> = {}): SiteTask => ({
  id: 'tsk_1',
  title: 'Fix button',
  folder: null,
  status: 'feito',
  outcome: 'feita',
  opened_by: { kind: 'agent', name: 'Claude Connection', says: 'Claude Code' },
  holder: { kind: 'agent', name: 'Claude Connection', says: 'Ada' },
  etag: 3,
  created_at: '2026-12-26T00:00:00.000Z',
  updated_at: '2026-12-26T00:05:00.000Z',
  closed_at: '2026-12-26T00:05:00.000Z',
  ...over,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('TasksView identity display', () => {
  it('always shows the verified connection name, placing distinct says in parentheses', () => {
    assert.equal(actorName({ name: 'Claude Connection', says: 'Ada' }), 'Claude Connection (Ada)');
    assert.equal(actorName({ name: 'Claude Connection', says: 'Claude Code' }), 'Claude Connection (Claude Code)');
    assert.equal(actorName({ name: 'Claude Connection', says: 'Claude Connection' }), 'Claude Connection');
    assert.equal(actorName({ name: 'Claude Connection', says: '   ' }), 'Claude Connection');
    assert.equal(actorName({ name: 'Ada' }), 'Ada');
    assert.equal(holderName(taskOf()), 'Claude Connection (Ada)');
    assert.equal(holderName(taskOf({ holder: undefined })), '');
  });

  it('styles top-level .oa-field-error outside dialogs', () => {
    assert.match(PAGE_CSS, /\.oa-dialog \.oa-field-error,\.oa-tasks>\.oa-field-error\{/);
    assert.match(PAGE_CSS, /\.oa-tasks>\.oa-field-error\{margin:0\}/);
  });
});

describe('TasksView stale-response guard', () => {
  it('ignores a slow list() response or error after a newer load() started, and after unmount invalidation', async () => {
    const guard = createTaskListGuard();
    const first = deferred<SiteTaskList>();
    const second = deferred<SiteTaskList>();
    const applied: string[] = [];
    const errors: string[] = [];

    const run = (promise: Promise<SiteTaskList>) => {
      const seq = guard.next();
      return promise.then(
        (answer) => { if (guard.isCurrent(seq)) applied.push(answer.tasks[0]!.title); },
        (err: unknown) => { if (guard.isCurrent(seq)) errors.push(String(err)); },
      );
    };

    const p1 = run(first.promise);
    const p2 = run(second.promise);
    second.resolve({ tasks: [taskOf({ title: 'After put' })], counts: { voce: 0, fazendo: 0, fila: 0, feito_today: 1 } });
    await p2;
    first.resolve({ tasks: [taskOf({ title: 'Before put' })], counts: { voce: 0, fazendo: 0, fila: 0, feito_today: 0 } });
    await p1;

    assert.deepEqual(applied, ['After put']);
    assert.deepEqual(errors, []);

    const third = deferred<SiteTaskList>();
    const p3 = run(third.promise);
    guard.invalidate();
    third.reject(new Error('stale failure'));
    await p3;
    assert.deepEqual(errors, []);
  });
});

describe('TaskDialog history merge', () => {
  it('preserves fetched closed-task history when a background poll returns the same version without history', () => {
    const fetched = taskOf({
      etag: 4,
      history: [{ seq: 1, at: '2026-12-26T00:00:00.000Z', by: { kind: 'owner', name: 'Ada' }, type: 'created' }],
    });
    const polled = taskOf({ etag: 4, history: undefined });
    const merged = mergeTaskView(fetched, polled);
    assert.deepEqual(merged.history, fetched.history);
  });

  it('accepts newer etags, ignores stale lower etags, and replaces on different task ids', () => {
    const current = taskOf({
      id: 'tsk_1',
      etag: 5,
      status: 'fila',
      history: [{ seq: 1, at: '2026-12-26T00:00:00.000Z', by: { kind: 'owner', name: 'Ada' }, type: 'created' }],
    });
    assert.equal(mergeTaskView(current, taskOf({ id: 'tsk_1', etag: 4, history: undefined })), current);
    const reopened = taskOf({ id: 'tsk_1', etag: 6, status: 'voce', history: undefined });
    assert.equal(mergeTaskView(current, reopened), reopened);
    const other = taskOf({ id: 'tsk_2', etag: 1, history: undefined });
    assert.equal(mergeTaskView(current, other), other);
  });

  it('TasksView.put merges through mergeTaskList instead of blindly replacing matching rows', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/components/TasksView.tsx', import.meta.url)), 'utf8');
    assert.match(source, /const put = useCallback\(\(task: SiteTask\) => \{[\s\S]*?mergeTaskList\(before\.tasks, task\)/);
  });

  it('ignores a deferred mutation response with a lower etag after a list poll already showed a newer version', async () => {
    const guard = createTaskListGuard();
    const mutation = deferred<SiteTask>();
    const poll = deferred<SiteTaskList>();
    const followUp = deferred<SiteTaskList>();
    const history = [{ seq: 1, at: '2026-12-26T00:00:00.000Z', by: { kind: 'owner' as const, name: 'Ada' }, type: 'created' as const }];
    const other = taskOf({ id: 'tsk_2', etag: 1, title: 'Other task' });
    let list: SiteTaskList = { tasks: [taskOf({ id: 'tsk_1', etag: 1, title: 'v1' }), other], counts: { voce: 0, fazendo: 0, fila: 0, feito_today: 2 } };
    let error = '';

    const load = (promise: Promise<SiteTaskList>) => {
      const seq = guard.next();
      return promise.then(
        (answer) => {
          if (!guard.isCurrent(seq)) return;
          list = answer;
          error = '';
        },
        (failure: unknown) => {
          if (!guard.isCurrent(seq)) return;
          error = String(failure);
        },
      );
    };

    const put = (task: SiteTask, refresh: Promise<SiteTaskList>) => {
      list = { ...list, tasks: mergeTaskList(list.tasks, task) };
      return load(refresh);
    };

    // Poll completes first with etag 3; the in-flight mutation then resolves late with etag 2; follow-up load fails.
    const mutationDone = mutation.promise.then((task) => put(task, followUp.promise));
    const pollDone = load(poll.promise);
    poll.resolve({
      tasks: [taskOf({ id: 'tsk_1', etag: 3, title: 'v3', history }), other],
      counts: { voce: 0, fazendo: 0, fila: 0, feito_today: 2 },
    });
    await pollDone;
    assert.equal(list.tasks[0]!.etag, 3);

    mutation.resolve(taskOf({ id: 'tsk_1', etag: 2, title: 'v2', history: undefined }));
    followUp.reject(new Error('offline'));
    await mutationDone;

    assert.equal(list.tasks[0]!.etag, 3);
    assert.equal(list.tasks[0]!.title, 'v3');
    assert.deepEqual(list.tasks[0]!.history, history);
    assert.equal(list.tasks[1], other);
    assert.match(error, /offline/);

    // Equal etag preserves existing history when incoming omits it, and accepts incoming history when current lacks it.
    list = { ...list, tasks: mergeTaskList(list.tasks, taskOf({ id: 'tsk_1', etag: 3, title: 'v3', history: undefined })) };
    assert.deepEqual(list.tasks[0]!.history, history);

    const noHistory = taskOf({ id: 'tsk_1', etag: 4, title: 'v4', history: undefined });
    list = { ...list, tasks: mergeTaskList(list.tasks, noHistory) };
    assert.equal(list.tasks[0], noHistory);

    const withHistory4 = taskOf({ id: 'tsk_1', etag: 4, title: 'v4', history });
    list = { ...list, tasks: mergeTaskList(list.tasks, withHistory4) };
    assert.deepEqual(list.tasks[0]!.history, history);

    // A brand-new task is prepended.
    const created = taskOf({ id: 'tsk_3', etag: 1, title: 'new' });
    list = { ...list, tasks: mergeTaskList(list.tasks, created) };
    assert.deepEqual(list.tasks.map((t) => t.id), ['tsk_3', 'tsk_1', 'tsk_2']);
  });
});
