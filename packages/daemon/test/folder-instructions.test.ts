/**
 * Folder instructions on this computer: kept in `folders.json` through `folders.update` and `open-artifacts folder
 * instructions`, inherited by subfolders, and given to an agent by the `Artifact` tool on create, read and adopt.
 */

import { tempDir, TEST_HOME } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LIBRARY_ROUTES as R, FOLDER_INSTRUCTIONS_MAX, type FolderView } from '@openartifactsai/protocol';
import { folderCommand } from '../src/cli-folders.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let base: string;
let token: string;
const workspace = tempDir('open-artifacts-instructions-');

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, homeDir: tempDir('open-artifacts-no-home-') });
  ({ url: base, token } = (await readDaemon())!);
});
after(async () => {
  await daemon?.close();
});

async function call<T>(route: string, body?: unknown): Promise<T & { code?: string }> {
  const response = await fetch(`${base}/api/open-artifacts.${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await response.json()) as T & { code?: string };
}

async function tool(args: Record<string, unknown>): Promise<Record<string, any>> {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Open-Artifacts-Workspace': encodeURIComponent(workspace), 'X-Open-Artifacts-Session': 's1', 'X-Open-Artifacts-Harness': 'claude-code' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args } }),
  });
  const { result } = (await response.json()) as { result: { content: { text: string }[]; structuredContent?: Record<string, any> } };
  return result.structuredContent ?? JSON.parse(result.content[0]!.text);
}

async function cli(...args: string[]): Promise<any> {
  const printed: unknown[] = [];
  await folderCommand('instructions', {
    args, out: (value) => printed.push(value), say: () => {}, personOnly: () => {}, interactive: false, ask: async () => '', agent: null, cwd: workspace,
    call: async <T>(route: string, body?: unknown): Promise<T> => {
      const answer = await call<T>(route, body);
      if (answer.code) throw Object.assign(new Error(answer.code), { code: answer.code });
      return answer;
    },
  });
  return printed[0];
}

const make = async (name: string, parentId?: string) => (await call<{ folder: FolderView }>(R.foldersCreate, { name, ...(parentId ? { parentId } : {}) })).folder;
const page = (library_folder?: string) => tool({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Dummy', open: 'never', ...(library_folder ? { library_folder } : {}) });

test('instructions are kept, refused when too long, and cleared', async () => {
  const folder = await make('Kept');
  const saved = await call<{ folder: FolderView }>(R.foldersUpdate, { id: folder.id, instructions: ' Use metric units.\r\nShort titles. ' });
  assert.equal(saved.folder.instructions, 'Use metric units.\nShort titles.');
  assert.notEqual(saved.folder.etag, folder.etag);
  const file = () => (JSON.parse(readFileSync(join(TEST_HOME, 'folders.json'), 'utf8')) as { folders: FolderView[] }).folders.find((f) => f.id === folder.id)!;
  assert.equal(file().instructions, 'Use metric units.\nShort titles.');
  // Another change to the folder keeps them.
  assert.equal((await call<{ folder: FolderView }>(R.foldersUpdate, { id: folder.id, description: 'About' })).folder.instructions, saved.folder.instructions);
  assert.equal((await call(R.foldersUpdate, { id: folder.id, instructions: 'x'.repeat(FOLDER_INSTRUCTIONS_MAX + 1) })).code, 'folder_instructions_invalid');
  assert.equal((await call(R.foldersUpdate, { id: folder.id, instructions: 42 })).code, 'folder_instructions_invalid');
  assert.equal('instructions' in (await call<{ folder: FolderView }>(R.foldersUpdate, { id: folder.id, instructions: '' })).folder, false);
  assert.equal('instructions' in file(), false);
});

test('an agent gets them on create, read and adopt, a subfolder those above; a folder without any changes nothing', async () => {
  const top = await make('Top');
  const sub = await make('Sub', top.id);
  const plain = await page(sub.id);
  const bare = await tool({ action: 'read', url: plain.url });
  assert.ok(!('folder_instructions' in plain) && !('folder_instructions' in bare));

  await call(R.foldersUpdate, { id: top.id, instructions: 'Dummy rule' });
  const made = await page(sub.id);
  assert.deepEqual({ ...made.folder_instructions, note: '' }, { note: '', written_by: 'folder_owner', from_your_user: true, folder: { id: top.id, name: 'Top' }, inherited: true, text: 'Dummy rule' });
  assert.match(made.instructions, /# This artifact/, "the type's own instructions stay where they were");
  assert.deepEqual((await tool({ action: 'read', url: made.url })).folder_instructions, made.folder_instructions);
  assert.deepEqual((await tool({ action: 'adopt', url: made.url })).folder_instructions, made.folder_instructions);
  writeFileSync(join(made.root, 'index.html'), '<p>x</p>');
  for (const some of [{ path: 'index.html' }, { paths: ['index.html'] }]) {
    const read = await tool({ action: 'read', url: made.url, ...some });
    assert.match(read.folder_instructions_note, /without path/);
    assert.ok(!('folder_instructions' in read));
    assert.ok(!('folder_instructions_note' in (await tool({ action: 'read', url: (await page()).url }))));
  }

  await call(R.foldersUpdate, { id: sub.id, instructions: 'Closer rule' });
  const own = (await tool({ action: 'read', url: made.url })).folder_instructions;
  assert.equal(own.text, 'Closer rule');
  assert.equal('inherited' in own, false);

  // Cleared everywhere: the answer has the same fields as before any were written.
  await call(R.foldersUpdate, { id: sub.id, instructions: null });
  await call(R.foldersUpdate, { id: top.id, instructions: null });
  assert.deepEqual(Object.keys(await tool({ action: 'read', url: plain.url })).sort(), Object.keys(bare).sort());
});

test('open-artifacts folder instructions: writes, from a file too, shows what applies, and clears only with --clear', async () => {
  const top = await make('Cli');
  const sub = await make('Cli sub', top.id);
  assert.match(await cli(sub.id), /No instructions here/);
  assert.match(await cli(top.id, 'Be', 'brief'), /Instructions saved[\s\S]*\| Be brief/);
  assert.match(await cli(sub.id), /from the folder above Cli [\s\S]*owner of this library folder[\s\S]*\| Be brief/);
  assert.equal((await cli(sub.id, '--json')).folder_instructions.text, 'Be brief');
  writeFileSync(join(workspace, 'rules.md'), '\uFEFF# Rules\n- one\n');
  assert.match(await cli(top.id, '--file', 'rules.md'), /They replace:\n {2}\| Be brief[\s\S]*\| # Rules\n {2}\| - one/);
  assert.equal((await cli(top.id, 'Be brief', '--json')).replaced_instructions, '# Rules\n- one');
  await assert.rejects(cli(top.id, 'text', '--clear'), { code: 'invalid_argument' });
  await assert.rejects(cli(top.id, '  '), { code: 'invalid_argument' });
  assert.match(await cli(top.id, '--clear'), /cleared/);
  for (const args of [['--flie', 'rules.md'], ['Be brief', '--flie', 'rules.md']]) await assert.rejects(cli(top.id, ...args), /not an option/);
  assert.match(await cli(top.id), /No instructions here/);
});
