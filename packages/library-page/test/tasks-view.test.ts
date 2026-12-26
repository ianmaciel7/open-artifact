/**
 * TasksView regression tests: verified actor identity display, monotonic stale-response guard,
 * closed-task history preservation across background polls, and top-level error styling.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SiteTask, SiteTaskList } from '@openartifactsai/protocol';
import { actorName, createTaskListGuard, holderName, mergeTaskView } from '../src/tasks-view.ts';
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
});
