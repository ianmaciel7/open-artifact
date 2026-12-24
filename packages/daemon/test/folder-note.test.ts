/**
 * `open-artifacts folder note`: the hand-off note of a folder on a site, read and written through this computer's own
 * sign-in there (the Link), against a real Node host in this process. The checkpoint of a folder here is another thing.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LIBRARY_ROUTES as R, type DaemonState, type FolderNoteAnswer, type FolderView } from '@openartifactsai/protocol';
import { folderCommand } from '../src/cli-folders.ts';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { startRealHost, type RealHost } from './real-host.ts';

process.env.OPEN_ARTIFACTS_LINK_RESCAN_MS = '0';

let real: RealHost;
let daemon: Daemon;
let state: DaemonState;
let box: string;
const home = tempDir('open-artifacts-note-');

before(async () => {
  real = await startRealHost();
  const { user: ada, cookie } = await real.person('Ada', 'ada@example.com');
  box = (await real.host.catalog.createFolder({ name: 'Plans', createdBy: ada.id })).id;
  daemon = await startDaemon({ port: 0, quiet: true, homeDir: join(home, 'no-home') });
  state = (await readDaemon())!;
  const start = await api<{ user_code: string }>(state, 'remotes.add', { name: 'cloud', host: real.app });
  assert.equal((await real.decide(cookie, start.user_code)).status, 200);
  assert.equal((await api<{ status: string }>(state, 'remotes.add.wait', { name: 'cloud', ms: 20_000 })).status, 'done');
});
after(async () => {
  await daemon?.close();
  await real?.stop();
});

/** Runs `folder note …` as the command line does, for the person or inside an agent's session. */
async function note(args: string[], agent = false): Promise<any> {
  const printed: unknown[] = [];
  await folderCommand('note', {
    args: [...args], out: (value) => printed.push(value), say: () => {}, interactive: false, ask: async () => '', cwd: home,
    personOnly: () => { throw new Error('person only'); },
    agent: agent ? { harness: 'claude-code', session: 's1' } : null,
    call: async <T>(route: string, body?: unknown): Promise<T> => {
      const answer = await api<T & { code?: string; message?: string }>(state, route, body, { headers: agent ? { 'X-Open-Artifacts-Agent': 'claude-code' } : {} });
      if (answer.code) throw Object.assign(new Error(answer.message), answer);
      return answer;
    },
  });
  return printed[0];
}
const now = async (): Promise<FolderNoteAnswer> => note([box, '--json']);

test('a note is written over the one read, by the person or an agent, and shown with whose it is', async () => {
  assert.match(await note([box]), /Plans .* on http.*\nNo hand-off note\. The first one is written with --follows none/);
  await assert.rejects(note([box, 'Slide 3 is next']), (error: any) => error.code === 'invalid_argument' && /--follows none/.test(error.message) && /folder note fld_/.test(error.fix));
  assert.match(await note([box, 'Slide 3 is next', '--follows', 'none']), /^Saved on /);
  const first = (await now()).folder_note!;
  assert.deepEqual([first.text, first.written_by.name, first.from_computer, first.from_your_user], ['Slide 3 is next', 'Ada', true, true]);

  writeFileSync(join(home, 'note.md'), '\ufeffSlide 4 is next\nColours are open');
  await note([`${real.app}/f/${box}`, '--file', 'note.md', '--follows', first.id, '--site', 'cloud'], true);
  const text: string = await note([box, '--all']);
  assert.match(text, /by Ada \(from their computer\)/);
  assert.match(text, / {2}\| Slide 4 is next\n {2}\| Colours are open\nEarlier, fnt_.*\n {2}\| Slide 3 is next/);
});

test('a write over an older note is refused, showing the one there now and what to follow', async () => {
  const there = (await now()).folder_note!;
  await assert.rejects(note([box, 'Mine', '--follows', 'none']), (error: any) => {
    assert.equal(error.code, 'folder_note_stale');
    assert.match(error.message, /Colours are open/);
    assert.ok(error.fix.includes(`--follows "${there.id}"`), error.fix);
    return true;
  });
  await assert.rejects(note([box, '--clear', '--follows', 'none']), { code: 'folder_note_stale' });
  assert.match(await note([box, '--clear', '--follows', there.id]), /Plans on .* is cleared/);
  assert.equal((await now()).folder_note, undefined);
});

test('a slip at the command line changes nothing', async () => {
  for (const args of [[], ['nowhere', 'x', '--follows', 'none'], [box, '--cleer', '--follows', 'none'], [box, 'a', '--al', '--follows', 'none'], [box, ' ', '--follows', 'none'], [box, '--follows', 'none'], [box, 'x', '--all', '--follows', 'none']]) {
    await assert.rejects(note(args), { code: 'invalid_argument' }, args.join(' '));
  }
  await assert.rejects(note([box, `gh${'p'}_${'aB3dE5gH'.repeat(5)}`, '--follows', 'none']), { code: 'folder_note_secret' });
  assert.equal((await now()).folder_note, undefined);
});

test('a folder of this computer is the site’s one it is shared as, or none; its checkpoint is not a note', async () => {
  const here = (await api<{ folder: FolderView }>(state, R.foldersCreate, { name: 'Local' })).folder.id;
  await assert.rejects(note([here]), (error: any) => error.code === 'not_found' && /checkpoint/.test(error.fix));
  await api(state, R.foldersUpdate, { id: here, checkpoint: { next: 'Stays here' } });
  assert.equal((await now()).folder_note, undefined);
  daemon.folders.patch(here, (record) => {
    record.shares = { cloud: { id: box, url: `${real.app}/f/${box}`, endpoint: real.app, sync: 'live', auto: false, allow_copy: false, updated_at: '', members: {} } };
  });
  assert.equal((await note([here, '--json'])).folder.id, box);
});

test('a folder given by its address is that site’s: the text goes to no other one', async () => {
  const before = (await now()).folder_note;
  await assert.rejects(note([`https://other.example/f/${box}`, 'for the other site', '--follows', 'none']), (error: any) => error.code === 'not_found' && /other\.example/.test(error.message));
  await assert.rejects(note([`https://other.example/f/${box}`, 'for the other site', '--follows', 'none', '--site', 'cloud']), { code: 'not_found' });
  assert.deepEqual((await now()).folder_note, before);
  assert.equal((await note([`${real.app}/f/${box}`, '--json'])).folder.id, box);
});

test('while sharing, or the site, is turned off no text is sent; reading and clearing go on', async () => {
  await note([box, 'Before', '--follows', 'none']);
  const { id } = (await now()).folder_note!;
  const settings = (value: unknown): Promise<unknown> => api(state, 'sites.settings', value);
  for (const [off, on, code] of [
    [{ enabled: false }, { enabled: true }, 'share_disabled'],
    [{ site: 'cloud', enabled: false }, { site: 'cloud', enabled: true }, 'site_disabled'],
  ] as const) {
    await settings(off);
    await assert.rejects(note([box, 'Sent while off', '--follows', id, '--site', 'cloud'], true), (error: any) => (assert.equal(error.code, code), true));
    assert.equal((await note([box, '--site', 'cloud', '--json'])).folder_note.text, 'Before');
    await settings(on);
  }
  assert.match(await note([box, '--clear', '--follows', id]), /is cleared/);
});

test('a page of another origin gets nowhere', async () => {
  const answer = await fetch(`${state.url}/api/open-artifacts.${R.foldersNote}`, {
    method: 'POST', headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: JSON.stringify({ id: box }),
  });
  assert.equal(answer.status, 403);
});
