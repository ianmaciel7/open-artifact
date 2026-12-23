/**
 * `open-artifacts folder ref|unref`: the CLI pins, places and removes a folder's references as the whole list
 * `folders.update` takes (with the folder's etag), and `folder show` lists them with their state.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, type FolderRefView, type FolderView } from '@openartifactsai/protocol';
import { folderCommand, folderText } from '../src/cli-folders.ts';

const R = LIBRARY_ROUTES;

function view(refs: FolderRefView[]): FolderView {
  return { id: 'fld_0000000000refs01', name: 'Overview', parentId: null, path: [], createdAt: '', updatedAt: '', pinned: false, etag: '4', shared: false, can: [], refs };
}

const ref = (artifact: string, role: FolderRefView['role'], extra: Partial<FolderRefView> = {}): FolderRefView => ({ artifact, role, addedAt: '2026-12-01T00:00:00.000Z', state: 'available', title: artifact, folderId: null, ...extra });

/** Runs `folder <sub> …args` against a folder whose references are `refs`; answers the updates it sent. */
async function run(sub: string, args: string[], refs: FolderRefView[]): Promise<{ sent: unknown[]; printed: unknown[] }> {
  const sent: unknown[] = [];
  const printed: unknown[] = [];
  await folderCommand(sub, {
    args,
    out: (value) => printed.push(value),
    say: () => {},
    personOnly: () => {},
    interactive: false,
    ask: async () => '',
    agent: null,
    cwd: '/',
    call: async <T>(name: string, body?: unknown): Promise<T> => {
      if (name === R.folders) return { folders: [view(refs)] } as T;
      if (name === R.foldersUpdate) {
        sent.push(body);
        return { folder: view(refs) } as T;
      }
      throw new Error(`unexpected ${name}`);
    },
  });
  return { sent, printed };
}

const A = 'art_0000000000aaaaaa';
const B = 'art_0000000000bbbbbb';
const C = 'art_0000000000cccccc';

test('folder ref: adds at the end, or at --at; naming one kept again moves it or changes its role; the etag goes along', async () => {
  const kept = [ref(A, 'specification'), ref(B, 'memory')];
  assert.deepEqual((await run('ref', ['fld_0000000000refs01', `open-artifacts://artifact/${C}`, '--role', 'validation'], kept)).sent, [
    { id: 'fld_0000000000refs01', etag: '4', refs: [{ artifact: A, role: 'specification' }, { artifact: B, role: 'memory' }, { artifact: C, role: 'validation' }] },
  ]);
  assert.deepEqual((await run('ref', ['fld_0000000000refs01', B, '--role', 'design_system', '--at', '1'], kept)).sent, [
    { id: 'fld_0000000000refs01', etag: '4', refs: [{ artifact: B, role: 'design_system' }, { artifact: A, role: 'specification' }] },
  ]);
  assert.deepEqual((await run('ref', ['fld_0000000000refs01', C], [])).sent, [{ id: 'fld_0000000000refs01', etag: '4', refs: [{ artifact: C, role: 'reference' }] }], 'role: reference by default');
  await assert.rejects(run('ref', ['fld_0000000000refs01', C, '--at', '4'], kept), { code: 'invalid_argument' });
  await assert.rejects(run('ref', ['fld_0000000000refs01'], kept), { code: 'invalid_argument' });
});

test('folder unref: removes only the references named; one it does not keep sends nothing', async () => {
  const kept = [ref(A, 'specification'), ref(B, 'memory', { state: 'missing', title: undefined, folderId: undefined })];
  assert.deepEqual((await run('unref', ['fld_0000000000refs01', B], kept)).sent, [{ id: 'fld_0000000000refs01', etag: '4', refs: [{ artifact: A, role: 'specification' }] }]);
  const none = await run('unref', ['fld_0000000000refs01', C], kept);
  assert.deepEqual(none.sent, []);
  assert.match(String(none.printed[0]), /not one of its references/);
});

test('folder show: references are listed in order with their role and state, an unavailable one by id only', () => {
  const text = folderText(view([ref(A, 'specification', { title: 'Spec v2' }), ref(B, 'design_system', { state: 'trashed', title: undefined, folderId: undefined }), ref(C, 'validation', { state: 'missing', title: undefined, folderId: undefined })]));
  assert.match(text, /References:\n {2}1\. Spec v2 \(art_0000000000aaaaaa\), specification\n {2}2\. art_0000000000bbbbbb, design_system: in the trash\n {2}3\. art_0000000000cccccc, validation: no longer in the library/);
});
