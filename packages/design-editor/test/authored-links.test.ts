import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseDcDocument, parseTemplate } from '@openartifactsai/dc';
import { authoredLinkId, findAuthoredLink, sourceForArtboardCopy } from '../src/lib/authored-links.ts';

const id = 'e_4c3d36eab1ef4b0eb723f15fe425b2c5';
const part = `<button id="existing" data-oa-selection-id="${id}">Continue</button>`;

it('resolves the same marker after file renames and node reordering without modifying authored HTML ids', () => {
  const before = parseTemplate(`<main>${part}</main>`);
  const after = parseTemplate(`<main><p>Earlier sibling</p><div>${part}</div></main>`);
  assert.equal(authoredLinkId(before.elements[1]!), id);
  assert.deepEqual(findAuthoredLink(id, [['first.dc.html', before]]), { board: 'first.dc.html', item: { tid: 1, path: [0, 0], instance: 0 } });
  assert.deepEqual(findAuthoredLink(id, [['moved.dc.html', after]]), { board: 'moved.dc.html', item: { tid: 3, path: [0, 1, 0], instance: 0 } });
  assert.match(after.text, /id="existing"/);
});

it('refuses duplicated, scripted, conditional, loop and malformed targets', () => {
  const one = parseTemplate(part);
  assert.equal(findAuthoredLink(id, [['a', one], ['b', one]]), null);
  assert.equal(findAuthoredLink(id, [['a', parseTemplate(part + part)]]), null);
  for (const tag of ['sc-for', 'sc-if', 'template', 'dc-import', 'helmet']) {
    assert.equal(findAuthoredLink(id, [['a', parseTemplate(`<${tag}>${part}</${tag}>`)]]), null);
  }
  assert.equal(findAuthoredLink('constructor', [['a', one]]), null);
});

it('preserves the original descendant link when duplicating the entire artboard', () => {
  const original = `<!doctype html><html><head><title>Template</title></head><body><x-dc><main>${part}</main></x-dc><script>const marker = "data-oa-selection-id";</script></body></html>`;
  const copy = sourceForArtboardCopy(original);
  assert.equal(copy, original.replace(` data-oa-selection-id="${id}"`, ''));
  const parseBoard = (source: string) => parseTemplate(parseDcDocument(source).template!.text);
  assert.deepEqual(findAuthoredLink(id, [['Copy.dc.html', parseBoard(copy)], ['Main.dc.html', parseBoard(original)]])?.board, 'Main.dc.html');
  assert.equal(sourceForArtboardCopy(copy), copy);
});
