import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SiteTask } from '@openartifactsai/protocol';
import { TASK_DISPLAY, orderTasks, readTaskDisplay } from '../src/task-display.ts';

const task = (id: string, more: Partial<SiteTask>): SiteTask => ({ id, title: id, status: 'fila', updated_at: '2026-12-01T00:00:00Z', ...more }) as SiteTask;

describe("the Tasks tab's Display choice", () => {
  it('reads what it kept, and falls back to the defaults for anything it does not know', () => {
    assert.deepEqual(readTaskDisplay(null), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay('not json'), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay('"board"'), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay(JSON.stringify({ view: 'board', order: 'due', done: true, empty: false, hide: ['when', 'nothing', 'holder'] })), { view: 'board', order: 'due', done: true, empty: false, hide: ['when', 'holder'] });
    assert.deepEqual(readTaskDisplay(JSON.stringify({ view: 'timeline', order: 7, done: 'yes', hide: 'when' })), TASK_DISPLAY);
  });

  it('orders by last change, priority, due day or name without changing the list it was given', () => {
    const tasks = [
      task('b', { priority: 'low', due_on: '2026-12-30', updated_at: '2026-12-02T00:00:00Z' }),
      task('a', { updated_at: '2026-12-03T00:00:00Z' }),
      task('c', { priority: 'urgent', due_on: '2026-12-28', updated_at: '2026-12-01T00:00:00Z' }),
    ];
    const ids = (order: Parameters<typeof orderTasks>[1]) => orderTasks(tasks, order, 'en').map((one) => one.id).join('');
    assert.equal(ids('recent'), 'abc');
    assert.equal(ids('priority'), 'cba');
    assert.equal(ids('due'), 'cba');
    assert.equal(ids('title'), 'abc');
    assert.equal(tasks.map((one) => one.id).join(''), 'bac');
  });
});
