import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkHtmlNote, htmlPosterSource, MAX_HTML_POSTER_BYTES, normalizeCanvas } from '../src/index.ts';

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

test('static HTML poster only accepts bounded inline PNG, not URLs, SVG, animation or inflated headers', () => {
  const prefix = 'data:image/png;base64,';
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQrDwKAAIeAWAo14T4AAAAAElFTkSuQmCC', 'base64');
  const image = (data: Buffer) => prefix + data.toString('base64');
  assert.equal(htmlPosterSource(image(bytes)), image(bytes));
  const oversized = Buffer.from(bytes);
  oversized.writeUInt32BE(4096, 16);
  assert.equal(htmlPosterSource(image(oversized)), undefined);
  const animated = Buffer.from(bytes);
  animated.write('acTL', 37);
  assert.equal(htmlPosterSource(image(animated)), undefined);
  assert.equal(htmlPosterSource(image(bytes.subarray(0, -1))), undefined);
  assert.equal(htmlPosterSource(image(Buffer.alloc(MAX_HTML_POSTER_BYTES + 1))), undefined);
  assert.equal(htmlPosterSource('https://example.invalid/image.png'), undefined);
  assert.equal(htmlPosterSource('data:image/svg+xml,<svg/>'), undefined);
  assert.equal(htmlPosterSource(prefix + 'A'.repeat(48) + '"'), undefined);
  assert.match(checkHtmlNote({ html: '<p>Demo</p>', htmlPoster: 'https://example.invalid' })!, /inline PNG/);
});
