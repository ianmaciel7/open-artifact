import assert from 'node:assert/strict';
import { test } from 'node:test';
import { figmaHtmlEmbedPlaceholder, htmlEmbedBounds } from '../src/lib/html-embed-export.ts';

test('Figma page embeds are inert placeholders with the original bounds and orientation', () => {
  const note = { kind: 'html' as const, x: -20, y: 22, w: 310, h: 145, rotate: 12, flipX: true,
    title: '<em>Fixture</em>', html: '<p>PRIVATE_SOURCE</p>', htmlState: '{"secret":"PRIVATE_STATE"}' };
  const html = figmaHtmlEmbedPlaceholder(note, { x: -30, y: -12 });
  assert.match(html, /left:10px;top:34px;width:310px;height:145px/);
  assert.match(html, /rotate\(12deg\) scale\(-1, 1\)/);
  assert.match(html, /&lt;em&gt;Fixture&lt;\/em&gt;/);
  assert.match(html, /Interactive HTML not included/);
  assert.doesNotMatch(html, /PRIVATE_SOURCE|PRIVATE_STATE|<iframe|<script|srcdoc|<em>/i);
});

test('export uses matching default geometry and does not interpolate malformed dimensions', () => {
  assert.deepEqual(htmlEmbedBounds({ kind: 'html', x: 5, y: 8 }), { x: 5, y: 8, w: 360, h: 160 });
  assert.deepEqual(htmlEmbedBounds({ kind: 'html', x: 5, y: 8, w: NaN, h: -2 }), { x: 5, y: 8, w: 360, h: 160 });
});
