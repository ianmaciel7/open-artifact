/**
 * A folder page's References & handoff section, as data: references grouped by role in the protocol's order (the
 * person's order kept within a role), an unavailable one by id only, the checkpoint's sources with whether each changed,
 * nothing at all for a folder with neither, and a summary that is word for word what `open-artifacts folder handoff`
 * prints.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { folderHandoffText, type FolderCheckpointView, type FolderRefView } from '@openartifactsai/protocol';
import { folderHandoffView, handoffSourceWords, refLabel } from '../src/folder-handoff.ts';
import { en, zh } from '../src/i18n.ts';
import type { PageFolder } from '../src/library/routes.ts';

const ID = 'fld_0000000000chk001';
const A = 'art_0000000000aaaaaa';
const B = 'art_0000000000bbbbbb';
const C = 'art_0000000000cccccc';
const D = 'art_0000000000dddddd';

const folder = (over: Partial<PageFolder> = {}): PageFolder => ({ id: ID, name: 'Overview', parentId: null, path: [], createdAt: '', updatedAt: '', pinned: false, etag: '7', shared: false, can: [], ...over });

const refs: FolderRefView[] = [
  { artifact: A, role: 'specification', addedAt: '2026-12-20T00:00:00.000Z', state: 'available', title: 'Spec v2', folderId: null },
  { artifact: B, role: 'memory', addedAt: '2026-12-20T00:00:00.000Z', state: 'trashed' },
  { artifact: C, role: 'specification', addedAt: '2026-12-21T00:00:00.000Z', state: 'missing' },
  { artifact: D, role: 'validation', addedAt: '2026-12-22T00:00:00.000Z', state: 'available', title: 'Phone check', folderId: 'fld_0000000000other1' },
];

const checkpoint: FolderCheckpointView = {
  decisions: ['Keep the existing editors'],
  questions: [],
  next: 'Open the spec on a phone.',
  at: '2026-12-23T10:00:00.000Z',
  sources: [
    { artifact: A, role: 'specification', state: 'available', title: 'Spec v2', folderId: null, revision: 'current', sinceCheckpoint: 'changed' },
    { artifact: B, role: 'memory', state: 'trashed', revision: 'current', sinceCheckpoint: 'unknown' },
    { artifact: D, state: 'available', title: 'Phone check', folderId: null, revision: 'current', sinceCheckpoint: 'unchanged' },
  ],
};

describe('folderHandoffView', () => {
  it('is nothing for a folder with no references and no checkpoint, or an empty list of references', () => {
    assert.equal(folderHandoffView(folder()), null);
    assert.equal(folderHandoffView(folder({ refs: [] })), null);
  });

  it('groups references by role in the protocol order, keeping the person’s order within a role', () => {
    const view = folderHandoffView(folder({ refs }))!;
    assert.deepEqual(
      view.refs.map((group) => [group.role, group.refs.map((ref) => ref.artifact)]),
      [
        ['memory', [B]],
        ['specification', [A, C]],
        ['validation', [D]],
      ],
    );
    assert.equal(view.checkpoint, null);
    assert.equal(view.summary, null);
  });

  it('files a role it does not know under reference, rather than dropping it', () => {
    const odd = { ...refs[0]!, role: 'notes' } as unknown as FolderRefView;
    assert.deepEqual(folderHandoffView(folder({ refs: [odd] }))!.refs.map((group) => [group.role, group.refs.length]), [['reference', 1]]);
  });

  it('shows a checkpoint without references, and its summary is the CLI’s text word for word', () => {
    const shown = folder({ checkpoint });
    const view = folderHandoffView(shown)!;
    assert.deepEqual(view.refs, []);
    assert.equal(view.checkpoint, checkpoint);
    assert.equal(view.summary, folderHandoffText(shown));
    assert.match(view.summary!, /^Handoff for Overview \(fld_0000000000chk001\), recorded 2026-12-23T10:00:00.000Z\.\nNext test: Open the spec on a phone\.\nDecisions:\n {2}- Keep the existing editors\nOpen questions: none recorded\.\n/);
    assert.match(view.summary!, /1\. Spec v2 \(art_0000000000aaaaaa\), specification, changed since this checkpoint was recorded\n {2}2\. art_0000000000bbbbbb, memory: in the trash, not available\n {2}3\. Phone check \(art_0000000000dddddd\), no longer a reference, unchanged since this checkpoint was recorded\n/);
    assert.doesNotMatch(view.summary!, /has read|was read|adopted/);
  });

  it('a checkpoint with no sources says so in the summary', () => {
    const view = folderHandoffView(folder({ checkpoint: { ...checkpoint, sources: [] } }))!;
    assert.match(view.summary!, /\nSources: none selected\.\n/);
  });
});

describe('the words of a reference and a source', () => {
  const t = (key: keyof typeof en) => en[key];

  it('an available one by its title; one that is not, by its id only, never a title it may carry', () => {
    assert.equal(refLabel(refs[0]!), 'Spec v2');
    assert.equal(refLabel(refs[1]!), B);
    assert.equal(refLabel({ ...refs[1]!, title: 'Private plan' }), B);
    assert.equal(refLabel({ ...refs[0]!, title: '' }), A);
  });

  it('a source says its role, or that it is no longer a reference, and whether it changed or is not available', () => {
    assert.deepEqual(handoffSourceWords(checkpoint.sources[0]!, t), ['Specification', 'Changed since this checkpoint was recorded']);
    assert.deepEqual(handoffSourceWords(checkpoint.sources[1]!, t), ['Memory', 'In the trash', 'Not available']);
    assert.deepEqual(handoffSourceWords(checkpoint.sources[2]!, t), ['No longer a reference', 'Unchanged since this checkpoint was recorded']);
    assert.deepEqual(handoffSourceWords({ ...checkpoint.sources[0]!, sinceCheckpoint: 'unknown' }, t), ['Specification', 'Not known whether it changed since']);
    assert.deepEqual(handoffSourceWords({ ...checkpoint.sources[0]!, state: 'missing', sinceCheckpoint: 'changed' }, t), ['Specification', 'No longer in the library', 'Not available']);
  });


  it('explains the metadata-only meaning of unchanged in both languages, without claiming a content comparison', () => {
    assert.match(en['fh.hint'], /not that anyone opened or read/);
    assert.match(en['fh.hint'], /file paths, sizes and modification times; contents were not compared/);
    assert.match(zh['fh.hint'], /不表示有人打开或读过/);
    assert.match(zh['fh.hint'], /文件路径、大小和修改时间相同；没有比较文件内容/);
    assert.match(folderHandoffView(folder({ checkpoint }))!.summary!, /same file paths, sizes and modification times, not that what they hold was compared/);
  });

  it('every word of the section is in both languages', () => {
    for (const key of Object.keys(zh).filter((key) => key.startsWith('fh.'))) assert.ok(en[key as keyof typeof en], key);
    assert.ok(Object.keys(en).filter((key) => key.startsWith('fh.')).length >= 20);
  });
});
