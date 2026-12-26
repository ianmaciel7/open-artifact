import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SiteTask } from '@openartifactsai/protocol';
import { TASK_DISPLAY, filterTasks, orderTasks, readTaskDisplay, taskFilterValues } from '../src/task-display.ts';

const task = (id: string, more: Partial<SiteTask>): SiteTask => ({ id, title: id, status: 'fila', updated_at: '2026-12-01T00:00:00Z', ...more }) as SiteTask;

describe("the Tasks tab's Display choice", () => {
  it('reads what it kept, and falls back to the defaults for anything it does not know', () => {
    assert.deepEqual(readTaskDisplay(null), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay('not json'), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay('"board"'), TASK_DISPLAY);
    assert.deepEqual(readTaskDisplay(JSON.stringify({ view: 'board', order: 'due', done: true, empty: false, hide: ['when', 'nothing', 'holder'], filters: [{ field: 'priority', not: true, value: 'high' }, { field: 'priority', value: 'low' }, { field: 'colour', value: 'red' }, { field: 'folder', value: 7 }] })), { view: 'board', order: 'due', done: true, empty: false, hide: ['when', 'holder'], filters: [{ field: 'priority', not: true, value: 'high' }] });
    assert.deepEqual(readTaskDisplay(JSON.stringify({ filters: [{ field: 'priority', value: 'critical' }, { field: 'priority', value: 'x'.repeat(250) }, { field: 'priority', value: 'urgent' }] })), { ...TASK_DISPLAY, filters: [{ field: 'priority', not: false, value: 'urgent' }] });
    assert.deepEqual(readTaskDisplay(JSON.stringify({ filters: [{ field: 'priority', value: '' }] })), { ...TASK_DISPLAY, filters: [{ field: 'priority', not: false, value: '' }] });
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

  it('filters by priority, agent and folder, with is and is not, and counts the values a field has', () => {
    const holder = { kind: 'agent', name: 'Claude' } as SiteTask['holder'];
    const tasks = [
      task('a', { priority: 'high', holder, folder: { id: 'fld_1', name: 'Exams' } }),
      task('b', { priority: 'high', folder: null }),
      task('c', { holder, folder: { id: 'fld_1', name: 'Exams' } }),
    ];
    const ids = (filters: Parameters<typeof filterTasks>[1]) => filterTasks(tasks, filters).map((one) => one.id).join('');
    assert.equal(ids([]), 'abc');
    assert.equal(ids([{ field: 'priority', not: false, value: 'high' }]), 'ab');
    assert.equal(ids([{ field: 'priority', not: true, value: 'high' }]), 'c');
    assert.equal(ids([{ field: 'holder', not: false, value: '' }]), 'b');
    assert.equal(ids([{ field: 'priority', not: false, value: 'high' }, { field: 'folder', not: false, value: 'fld_1' }]), 'a');
    assert.deepEqual(taskFilterValues(tasks, 'folder'), [{ value: 'fld_1', label: 'Exams', count: 2 }, { value: '', label: '', count: 1 }]);
    assert.deepEqual(taskFilterValues(tasks, 'holder').map((one) => `${one.value}:${one.count}`), ['Claude:2', ':1']);
  });
});
