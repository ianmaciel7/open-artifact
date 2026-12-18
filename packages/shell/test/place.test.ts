import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageAddress } from '../src/shell/model.ts';
import { gotoCommand, placeOf, selectionLink, shareFragment } from '../src/shell/place.ts';

describe('the place the host is told about', () => {
  it('takes the place a page reports for its own type', () => {
    assert.equal(placeOf('slides', { openArtifacts: 'current_slide', hash: '#slide-~7' }), '#slide-~7');
    assert.equal(placeOf('slides', { openArtifacts: 'current_slide', hash: '#slide-~7.only.2.5' }), '#slide-~7.only.2.5');
    assert.equal(placeOf('docs', { openArtifacts: 'doc_place', hash: '#0123abcd-4567' }), '#0123abcd-4567');
    assert.equal(placeOf('sheets', { openArtifacts: 'sheet_page', page: 'Budget 2' }), '#page=Budget+2');
  });

  it('ignores places of another type, malformed ones and other messages', () => {
    assert.equal(placeOf('design', { openArtifacts: 'current_slide', hash: '#slide-~7' }), null);
    assert.equal(placeOf('slides', { openArtifacts: 'current_slide', hash: '#slide-~7.only.2' }), null);
    assert.equal(placeOf('sheets', { openArtifacts: 'sheet_page', page: null }), null);
    assert.equal(placeOf('slides', { openArtifacts: 'files_changed_ok' }), null);
  });

  it('turns a place the host sends into the command that shows it', () => {
    assert.deepEqual(gotoCommand('slides', '#slide-~7.only'), { cmd: 'goto_slide', hash: '#slide-~7.only' });
    assert.deepEqual(gotoCommand('slides', '#slide-3'), { cmd: 'goto_slide', hash: '#slide-3' });
    assert.deepEqual(gotoCommand('docs', '#0123abcd-4567.intro'), { cmd: 'goto_doc', hash: '#0123abcd-4567.intro' });
    assert.deepEqual(gotoCommand('sheets', '#page=Budget'), { cmd: 'goto_sheet', page: 'Budget' });
    assert.deepEqual(gotoCommand('sheets', '#sheet-s2'), { cmd: 'goto_sheet', page: 's2' });
    assert.deepEqual(gotoCommand('whiteboard', '#element=e12'), { cmd: 'goto_element', id: 'e12' });
  });

  it('carries Design note links from the canonical address into the frame and live navigation', () => {
    const shell = 'https://site.example/a/design#element=Note_42';
    const frame = pageAddress({ page: 'https://content.example/render', id: 'art_test', type: 'design' }, shell);
    assert.equal(new URL(frame!).hash, '#element=Note_42');
    assert.deepEqual(gotoCommand('design', '#element=Note_42'), { cmd: 'goto_element', id: 'Note_42' });
    assert.equal(gotoCommand('design', '#element=a&b'), null);
  });

  it('turns down a place that is not one of this type', () => {
    assert.equal(gotoCommand('slides', '#view-inline'), null);
    assert.equal(gotoCommand('slides', 7), null);
    assert.equal(gotoCommand('docs', '#slide-~7'), null);
    assert.equal(gotoCommand('design', '#page=a'), null);
    assert.equal(gotoCommand('whiteboard', '#element=..'), null);
    assert.equal(gotoCommand('whiteboard', '#element=a b'), null);
    assert.equal(gotoCommand('slides', '#element=e1'), null);
    assert.equal(gotoCommand('slides', '#slide-~' + 'a'.repeat(2000)), null);
  });
});

it('keeps only validated canvas selection fragments on shared links', () => {
  const id = 'e_4c3d36eab1ef4b0eb723f15fe425b2c5';
  for (const type of ['design', 'whiteboard'] as const) {
    assert.equal(shareFragment(type, '#element=' + id), '#element=' + id);
    assert.equal(shareFragment(type, '#element=' + id + '&token=private'), '');
    assert.equal(shareFragment(type, '#element=../path'), '');
  }
  assert.equal(shareFragment('design', '#page=Review&session=private'), '#page=Review');
  assert.equal(shareFragment('slides', '#element=' + id), '');
});

it('copies a canonical selection reference without reusing invites or query parameters', () => {
  const hash = '#element=e_4c3d36eab1ef4b0eb723f15fe425b2c5';
  assert.equal(selectionLink({ type: 'design', id: 'art_example' }, new URL('https://app.example/s/invite?session=example'), hash),
    'https://app.example/a/art_example' + hash);
  const guest = { type: 'whiteboard', id: 'art_example', typeServer: { role: 'viewer', invite: 'http://local.example/s/invite' } } as const;
  assert.equal(selectionLink(guest, new URL('http://local.example/whiteboard/example/?session=example#page=default'), hash),
    'http://local.example/whiteboard/example/' + hash);
  assert.equal(selectionLink(guest, new URL('http://local.example/s/invite'), hash), null);
  assert.equal(selectionLink(guest, new URL('http://local.example/whiteboard/example/'), hash + '&session=example'), null);
});
