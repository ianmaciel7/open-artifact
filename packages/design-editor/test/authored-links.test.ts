import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseDcDocument, parseTemplate } from '@openartifactsai/dc';
import { authoredLinkId, canAssignAuthoredLinkId, findAuthoredLink, sourceForArtboardCopy, withoutAuthoredLinkIds } from '../src/lib/authored-links.ts';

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
  assert.equal(findAuthoredLink('e_00000000000000000000000000000000', [['a', one]]), null);
});

it('checks eligibility for lazy authored link IDs across static, root, and non-static elements', () => {
  const doc = parseDcDocument(`<!doctype html><html><head></head><body><x-dc>
    <helmet><style>.x{}</style></helmet>
    <main>
      <h1 id="title">Title</h1>
      <svg><defs><linearGradient id="g"></linearGradient></defs><rect width="10" height="10"></rect></svg>
      <sc-for each="{{items}}"><p>Item</p></sc-for>
      <sc-if test="{{ok}}"><span>Yes</span></sc-if>
      <x-import component="Card" from="./card.dc.html">Hi</x-import>
    </main>
  </x-dc></body></html>`);
  const model = parseTemplate(doc.template!.text);
  const byTag = (tag: string) => model.elements.find((el) => el.tag === tag)!;
  assert.equal(canAssignAuthoredLinkId(byTag('main')), true);
  assert.equal(canAssignAuthoredLinkId(byTag('h1')), true);
  assert.equal(canAssignAuthoredLinkId(byTag('svg')), true);
  assert.equal(canAssignAuthoredLinkId(byTag('rect')), true);
  for (const tag of ['helmet', 'style', 'defs', 'lineargradient', 'sc-for', 'p', 'sc-if', 'span', 'x-import']) {
    assert.equal(canAssignAuthoredLinkId(byTag(tag)), false, `${tag} must not be eligible`);
  }
  for (const rootTag of ['html', 'head', 'body', 'x-dc']) {
    const rootModel = parseTemplate(`<${rootTag}><div></div></${rootTag}>`);
    assert.equal(canAssignAuthoredLinkId(rootModel.elements[0]!), false, `${rootTag} must not be eligible`);
  }
});

it('strips authored selection IDs from duplicated fragments while keeping native attributes', () => {
  const snippet = `<div id="card" class="box" data-oa-selection-id="${id}"><p data-oa-selection-id="e_11111111111111111111111111111111">Text</p></div>`;
  const stripped = withoutAuthoredLinkIds(snippet);
  assert.doesNotMatch(stripped, /data-oa-selection-id/);
  assert.match(stripped, /id="card" class="box"/);
});

it('preserves the original descendant link when duplicating the entire artboard', () => {
  const original = `<!doctype html><html><head><title>Template</title></head><body><x-dc><main>${part}</main></x-dc><script>const marker = "data-oa-selection-id";</script></body></html>`;
  const copy = sourceForArtboardCopy(original);
  assert.equal(copy, original.replace(` data-oa-selection-id="${id}"`, ''));
  const parseBoard = (source: string) => parseTemplate(parseDcDocument(source).template!.text);
  assert.deepEqual(findAuthoredLink(id, [['Copy.dc.html', parseBoard(copy)], ['Main.dc.html', parseBoard(original)]])?.board, 'Main.dc.html');
  assert.equal(sourceForArtboardCopy(copy), copy);
});
