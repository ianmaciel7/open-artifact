import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteWaiting } from '../src/waiting.ts';

test('noteWaiting ignores only exact scalar handled statuses', () => {
  for (const status of ['seen', 'fixing', 'fixed']) {
    assert.equal(noteWaiting('dev_notes/n1', { text: 'Open note', status, createdAt: 1 }), null, `status=${status}`);
  }
});

test('noteWaiting treats missing, unknown, array, symbol, and non-coercible object statuses as open', () => {
  const createdAt = Date.parse('2026-01-02T03:04:05.000Z');
  const expected = { id: 'dev_notes/n1', since: '2026-01-02T03:04:05.000Z', text: 'Title is cut' };

  const nullProto = Object.create(null);
  const cases: Array<[string, unknown]> = [
    ['missing', undefined],
    ['new', 'new'],
    ['null', null],
    ['empty string', ''],
    ['uppercase SEEN', 'SEEN'],
    ['padded seen', ' seen '],
    ['unknown word', 'later'],
    ['boolean', true],
    ['number', 0],
    ['array with seen', ['seen']],
    ['array with fixing', ['fixing']],
    ['array with fixed', ['fixed']],
    ['array with seen and extra', ['seen', 'new']],
    ['object with toString -> seen', { toString: () => 'seen' }],
    ['object with toString -> fixing', { toString: () => 'fixing' }],
    ['object with toString -> fixed', { toString: () => 'fixed' }],
    ['object with valueOf -> seen', { valueOf: () => 'seen', toString: () => 'seen' }],
    ['object with null prototype', nullProto],
    ['object with null toString', { toString: null, valueOf: null }],
    ['symbol', Symbol('seen')],
  ];

  for (const [label, status] of cases) {
    assert.deepEqual(noteWaiting('dev_notes/n1', { text: 'Title is cut', status, createdAt }), expected, label);
  }

  assert.equal(noteWaiting('dev_notes/n1', { text: '   ', status: ['seen'] }), null);
  assert.equal(noteWaiting('dev_notes/n1', null), null);
  assert.equal(noteWaiting('dev_notes/n1', ['seen']), null);
});
