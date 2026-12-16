import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkHtmlNote, normalizeCanvas } from '../src/index.ts';

test('native Design HTML record round-trips source and JSON state separately from boards', () => {
  const note = { x: 18, y: 22, kind: 'html', html: '<p>Demo</p>', htmlState: '{"sample":true}' };
  const parsed = normalizeCanvas({ notes: { sample: note } });
  assert.deepEqual(parsed.notes.sample, note);
  assert.deepEqual(parsed.boards, {});
  assert.equal(checkHtmlNote(parsed.notes.sample!), undefined);
});

test('HTML note checker rejects unsupported source and malformed or oversized state', () => {
  assert.match(checkHtmlNote({ html: '' })!, /missing/);
  assert.match(checkHtmlNote({ html: '<iframe title="Not allowed"></iframe>' })!, /frames/);
  assert.match(checkHtmlNote({ html: '<p>Demo</p>', htmlState: 'not json' })!, /bounded JSON/);
  assert.match(checkHtmlNote({ html: '<p>Demo</p>', htmlState: JSON.stringify('a'.repeat(20_000)) })!, /bounded JSON/);
});
