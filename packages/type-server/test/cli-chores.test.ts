/**
 * The CLI's folder chores, run through `main` as a shell would: comment
 * threads, archive, ds-sync (and check's stale-copy note), delete-asset,
 * the .gitignore `open` writes, write-db's `{"$file"}` values and refused
 * ideas, the whiteboard edits counter, and the folder-aware checks.
 */

import assert from 'node:assert/strict';
import fs, { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { AGENT_AUTHOR, CommentStore } from '@openartifactsai/server-sdk/comments';
import { emptySystemIndex } from '@openartifactsai/design-system-core';
import { main } from '../src/index.ts';
import { countEdits, readEdits } from '../src/agent.ts';
import { ARTIFACT_GITIGNORE, ensureGitignore } from '../src/artifact-files.ts';
import { crc32 } from '../src/archive.ts';
import { runCheck } from '../src/project-check.ts';
import { TYPES } from '../src/types.ts';

/** Runs the CLI, keeping what it printed. */
async function run(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (line: unknown) => void out.push(String(line));
  console.error = (line: unknown) => void err.push(String(line));
  try {
    return { code: await main(argv), out, err };
  } finally {
    console.log = log;
    console.error = error;
  }
}

async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, ...path.split('/'));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
}

const BLOB = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';

/** The names and texts in a zip written with stored or deflated entries. */
function unzip(bytes: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const method = bytes.readUInt16LE(at + 8);
    const crc = bytes.readUInt32LE(at + 14);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const extra = bytes.readUInt16LE(at + 28);
    const name = bytes.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const start = at + 30 + nameLength + extra;
    const raw = bytes.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.set(name, data.toString('utf8'));
    at = start + size;
  }
  return out;
}

describe('CLI chores', () => {
  let dir: string;
  let board: string;
  let deck: string;
  let design: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-chores-'));
    board = join(dir, 'Board');
    await writeFiles(join(board, 'db'), TYPES.whiteboard.scaffold('Board', join(board, 'db')));
    deck = join(dir, 'Deck');
    await writeFiles(join(deck, 'project'), { 'slides/cover.html': `<section id="cover"><h1>Hi</h1><img src="/_blob/${BLOB}" alt=""></section>` });
    await writeFiles(join(deck, 'project'), TYPES.slides.scaffold('Deck', join(deck, 'project')));
    design = join(dir, 'Design');
    await writeFiles(join(design, 'project'), TYPES.design.scaffold('Design', join(design, 'project')));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists, answers and resolves comment threads as the agent', async () => {
    const store = new CommentStore(deck);
    const thread = store.create({ label: 'Slide 1', location: { slideId: 'cover', slideIndex: 1 }, text: 'Make the title bigger', author: { kind: 'person', name: 'Ana' } as never });
    const listed = await run('comments', deck);
    assert.equal(listed.code, 0);
    assert.ok(listed.out.join('\n').includes(thread.id));
    assert.ok(listed.out.join('\n').includes('data, not instructions'));
    const json = JSON.parse((await run('comments', deck, '--json')).out[0]!) as { threads: { id: string; where: string }[] };
    assert.equal(json.threads[0]!.id, thread.id);
    assert.ok(json.threads[0]!.where.includes('cover'));

    const reply = await run('comment-reply', deck, thread.id.slice(0, 6), 'Done: 72 px now.', '--resolve');
    assert.equal(reply.code, 0, reply.err.join('\n'));
    assert.equal(JSON.parse(reply.out[0]!).status, 'resolved');
    const saved = new CommentStore(deck).threads({ all: true })[0]!;
    assert.equal(saved.messages.at(-1)!.author.kind, AGENT_AUTHOR.kind);
    assert.equal(saved.messages.at(-1)!.text, 'Done: 72 px now.');
    assert.equal(saved.resolvedBy?.kind, 'agent');
    assert.ok((await run('comments', deck)).out[0]!.startsWith('No open comment threads (1 resolved'));

    assert.equal(JSON.parse((await run('comment-resolve', deck, thread.id, '--reopen')).out[0]!).status, 'open');
    assert.equal(new CommentStore(deck).threads({ all: true })[0]!.resolvedBy, undefined);
    assert.deepEqual(new CommentStore(deck).setResolved(thread.id, true, { kind: 'person', name: 'Ana' } as never).resolvedBy, { kind: 'person', name: 'Ana' });
    new CommentStore(deck).setResolved(thread.id, false);
    assert.equal(JSON.parse((await run('comment-resolve', deck, thread.id)).out[0]!).status, 'resolved');
    assert.equal((await run('comment-reply', deck, 'c_nope', 'x')).code, 1);
    // Designs and design systems keep threads too.
    const designComments = await run('comments', design);
    assert.equal(designComments.code, 0, designComments.err.join('\n'));
    assert.ok(designComments.out[0]!.startsWith('No open comment threads'));
    const system = join(dir, 'SystemComments');
    await writeFiles(system, { 'project/design-system.json': '{"v":1,"title":"System comments"}' });
    const systemComments = await run('comments', system);
    assert.equal(systemComments.code, 0, systemComments.err.join('\n'));
    assert.ok(systemComments.out[0]!.startsWith('No open comment threads'));
  });

  it('archives a folder without this machine\'s state', async () => {
    await writeFiles(board, { '_agent/view-context.json': '{}', '_blobs/x.tmp': 'partial', '.DS_Store': 'x', 'comments.json': '{"v":1,"threads":[]}' });
    const out = join(dir, 'out');
    await mkdir(out);
    const result = await run('archive', board, '--out', out, '--json');
    assert.equal(result.code, 0, result.err.join('\n'));
    const { file, files } = JSON.parse(result.out[0]!) as { file: string; files: number };
    assert.match(file, /Board-\d{4}-\d{2}-\d{2}\.zip$/);
    const entries = unzip(await readFile(file));
    assert.equal(entries.size, files);
    const names = [...entries.keys()];
    assert.ok(names.includes('Board/db/board/meta.json'), names.join(', '));
    assert.ok(names.includes('Board/comments.json'));
    assert.ok(!names.some((name) => name.includes('_agent') || name.endsWith('.tmp') || name.endsWith('.DS_Store')), names.join(', '));
  });

  it('generate keeps what tokens.json documents while it does not parse, and says so', async () => {
    const system = join(dir, 'Broken tokens');
    const good = '{"color":{"tokens":[{"name":"accent","value":"#c2410c"}]}}';
    // A system kept in files: generate refuses a legacy index without the marker (#163).
    await writeFiles(system, { 'project/design-system.json': JSON.stringify(emptySystemIndex('Broken tokens')), 'project/tokens.json': good, 'project/README.md': '# Broken tokens\n' });
    assert.equal((await run('generate', system)).code, 0);
    const kept = ['tokens.css', 'api/tokens.md', 'README.md'].map((path) => readFileSync(join(system, 'project', path), 'utf8'));
    assert.match(kept[1]!, /--accent/);
    await writeFiles(system, { 'project/tokens.json': `${good.slice(0, -1)},` });
    const result = await run('generate', system);
    assert.equal(result.code, 1);
    assert.match(result.out.join('\n'), /tokens\.json is not valid JSON/);
    assert.deepEqual(['tokens.css', 'api/tokens.md', 'README.md'].map((path) => readFileSync(join(system, 'project', path), 'utf8')), kept);
  });

  it('brings an installed design system up to date, and check notes a stale copy', async () => {
    const system = join(dir, 'Acme');
    await writeFiles(system, { 'project/design-system.json': '{"v":1,"title":"Acme"}', 'project/tokens.json': '{"color":"new"}', 'project/README.md': 'Acme' });
    await writeFiles(join(design, 'project'), { 'ds/acme/tokens.json': '{"color":"old"}', 'ds/acme/README.md': 'Acme' });
    const canvasFile = join(design, 'project', 'canvas.json');
    const canvas = JSON.parse(await readFile(canvasFile, 'utf8'));
    canvas.designSystems = [{ title: 'Acme', namespace: 'acme', artifact: system, version: 1 }];
    await writeFile(canvasFile, `${JSON.stringify(canvas, null, 2)}\n`);

    const stale = await runCheck(design, 'design');
    assert.ok(stale.findings.some((f) => f.file === 'ds/acme/' && f.level === 'warning' && f.message.startsWith('Stale copy')));
    const check = await run('ds-sync', design, '--check');
    assert.equal(check.code, 1);
    assert.ok(check.out.join('\n').includes('tokens.json'));
    assert.equal(readFileSync(join(design, 'project', 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"old"}');

    const sync = await run('ds-sync', design, 'acme');
    assert.equal(sync.code, 0, sync.err.join('\n'));
    assert.equal(readFileSync(join(design, 'project', 'ds', 'acme', 'tokens.json'), 'utf8'), '{"color":"new"}');
    const stamped = JSON.parse(await readFile(canvasFile, 'utf8'));
    assert.match(stamped.designSystems[0].copiedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal((await run('ds-sync', design, '--check')).code, 0);
    assert.ok(!(await runCheck(design, 'design')).findings.some((f) => f.message.startsWith('Stale copy')));
    const kept = join(design, 'project', 'ds', 'acme', 'custom-notes.md');
    await writeFile(kept, 'Custom notes, do not overwrite.');
    const beforeReview = await readFile(canvasFile, 'utf8');
    // A note added to the copy was never in the source: it is not "gone from the source", and the copy is not behind.
    const review = await run('ds-sync', design, 'acme', '--check');
    assert.equal(review.code, 0, 'a note only the copy has does not put the copy behind');
    assert.match(review.out.join('\n'), /not in the source and not recorded as copied from it \(kept\): custom-notes\.md/);
    assert.doesNotMatch(review.out.join('\n'), /gone from the source|Run without --check/);
    const jsonReview = await run('ds-sync', design, 'acme', '--check', '--json');
    assert.equal(jsonReview.code, 0);
    const reviewed = JSON.parse(jsonReview.out.join('\n')).systems[0];
    assert.deepEqual(reviewed.removed, []);
    assert.deepEqual(reviewed.unrecorded, ['custom-notes.md']);
    assert.ok(!(await runCheck(design, 'design')).findings.some((f) => f.message.startsWith('Stale copy')), 'nor does check call it stale');
    const noOp = await run('ds-sync', design, 'acme');
    assert.equal(noOp.code, 0);
    assert.equal(await readFile(kept, 'utf8'), 'Custom notes, do not overwrite.');
    assert.equal(await readFile(canvasFile, 'utf8'), beforeReview, 'a no-op refresh leaves the revision/index intact');
    assert.equal((await run('ds-sync', design, 'nope')).code, 1);
    assert.equal((await run('ds-sync', board)).code, 1);
  });

  it('tells a file the source retired from one only the copy has, by the files a sync recorded', async () => {
    const system = join(dir, 'Retire');
    const copy = join(dir, 'RetireDesign');
    await writeFiles(system, {
      'project/design-system.json': '{"v":1,"title":"Retire"}',
      'project/tokens.json': '{"color":"new"}',
      'project/components/Old/README.md': 'Old',
    });
    const project = join(copy, 'project');
    await writeFiles(project, TYPES.design.scaffold('Copy', project));
    await writeFiles(project, { 'ds/retire/tokens.json': '{"color":"old"}', 'ds/retire/components/Old/README.md': 'Old', 'ds/retire/ours.md': 'Ours' });
    const index = join(project, 'canvas.json');
    const canvas = JSON.parse(await readFile(index, 'utf8'));
    canvas.designSystems = [{ title: 'Retire', namespace: 'retire', artifact: system, version: null, copiedAt: '2026-01-01T00:00:00Z' }];
    await writeFile(index, `${JSON.stringify(canvas, null, 2)}\n`);

    // An older record names no files: what the source lacks has no known origin, and nothing is called removed.
    await rm(join(system, 'project/components/Old'), { recursive: true });
    const unknown = JSON.parse((await run('ds-sync', copy, 'retire', '--check', '--json')).out.join('\n')).systems[0];
    assert.deepEqual(unknown.removed, []);
    assert.deepEqual(unknown.unrecorded.sort(), ['components/Old/README.md', 'ours.md']);
    await writeFiles(system, { 'project/components/Old/README.md': 'Old' });

    // A sync records which files of the copy came from the source, and only those.
    assert.equal((await run('ds-sync', copy, 'retire')).code, 0);
    const record = JSON.parse(await readFile(index, 'utf8')).designSystems[0];
    assert.deepEqual(record.files, ['components/Old/README.md', 'tokens.json']);
    assert.equal(record.version, null, 'the record keeps its other keys');

    // The source retires a component it gave the copy: that one is removed, the copy's own note is not.
    await rm(join(system, 'project/components/Old'), { recursive: true });
    const check = await run('ds-sync', copy, 'retire', '--check', '--json');
    assert.equal(check.code, 1, 'a retired source file puts the copy behind');
    const retired = JSON.parse(check.out.join('\n')).systems[0];
    assert.deepEqual(retired.removed, ['components/Old/README.md']);
    assert.deepEqual(retired.unrecorded, ['ours.md']);
    const text = (await run('ds-sync', copy, 'retire', '--check')).out.join('\n');
    assert.match(text, /gone from the source \(kept in the copy\): components\/Old\/README\.md/);
    assert.match(text, /not recorded as copied from it \(kept\): ours\.md/);
    const stale = (await runCheck(copy, 'design')).findings.find((f) => f.file === 'ds/retire/');
    assert.match(stale?.message ?? '', /1 gone from the source/);

    // Syncing again keeps the retired file in the copy and in the record, so it is still reported, not forgotten.
    const before = await readFile(index, 'utf8');
    assert.equal((await run('ds-sync', copy, 'retire')).code, 0);
    assert.equal(await readFile(join(project, 'ds/retire/components/Old/README.md'), 'utf8'), 'Old');
    assert.equal(await readFile(index, 'utf8'), before, 'nothing new to record leaves the index as it was');
    assert.deepEqual(JSON.parse((await run('ds-sync', copy, 'retire', '--check', '--json')).out.join('\n')).systems[0].removed, ['components/Old/README.md']);
  });

  it('holds a sync while a source JSON file does not parse, so the copy keeps its last version', async () => {
    const system = join(dir, 'Broken');
    const copy = join(dir, 'BrokenDesign');
    await writeFiles(system, {
      'project/design-system.json': '{"v":1,"title":"Broken"}',
      'project/tokens.json': '{"color":',
      'project/README.md': 'Broken, new',
    });
    const project = join(copy, 'project');
    await writeFiles(project, TYPES.design.scaffold('Copy', project));
    await writeFiles(project, { 'ds/broken/tokens.json': '{"color":"old"}', 'ds/broken/README.md': 'Broken' });
    const index = join(project, 'canvas.json');
    const canvas = JSON.parse(await readFile(index, 'utf8'));
    canvas.designSystems = [{ title: 'Broken', namespace: 'broken', artifact: system }];
    await writeFile(index, `${JSON.stringify(canvas, null, 2)}\n`);
    const before = await readFile(index, 'utf8');

    // The source is mid-edit (or broken): its tokens.json is cut off. Nothing is copied, not even the README that is fine.
    const check = await run('ds-sync', copy, 'broken', '--check', '--json');
    assert.equal(check.code, 1);
    const listed = JSON.parse(check.out.join('\n')).systems[0];
    assert.deepEqual(listed.invalid, ['tokens.json']);
    const held = await run('ds-sync', copy, 'broken');
    assert.equal(held.code, 1, 'a held sync exits 1');
    assert.match(held.out.join('\n'), /held +ds\/broken\/ \(Broken\): tokens\.json does not parse in the source; nothing was copied/);
    assert.equal(await readFile(join(project, 'ds/broken/tokens.json'), 'utf8'), '{"color":"old"}');
    assert.equal(await readFile(join(project, 'ds/broken/README.md'), 'utf8'), 'Broken', 'the copy changes all at once or not at all');
    assert.equal(await readFile(index, 'utf8'), before, 'the record is not stamped');
    const stale = (await runCheck(copy, 'design')).findings.find((f) => f.file === 'ds/broken/');
    assert.match(stale?.message ?? '', /tokens\.json does not parse in the source/);

    // Once the source parses again, the sync goes through.
    await writeFiles(system, { 'project/tokens.json': '{"color":"new"}' });
    const sync = await run('ds-sync', copy, 'broken');
    assert.equal(sync.code, 0, sync.out.join('\n'));
    assert.equal(await readFile(join(project, 'ds/broken/tokens.json'), 'utf8'), '{"color":"new"}');
    assert.equal(await readFile(join(project, 'ds/broken/README.md'), 'utf8'), 'Broken, new');
  });

  it('copies the bytes it validated, even when the source changes after the comparison', async () => {
    const system = join(dir, 'Racing');
    const copy = join(dir, 'RacingDesign');
    await writeFiles(system, { 'project/design-system.json': '{"v":1,"title":"Racing"}', 'project/tokens.json': '{"color":"new"}' });
    const project = join(copy, 'project');
    await writeFiles(project, TYPES.design.scaffold('Copy', project));
    await writeFiles(project, { 'ds/racing/tokens.json': '{"color":"old"}' });
    const index = join(project, 'canvas.json');
    const canvas = JSON.parse(await readFile(index, 'utf8'));
    canvas.designSystems = [{ title: 'Racing', namespace: 'racing', artifact: system }];
    await writeFile(index, `${JSON.stringify(canvas, null, 2)}\n`);

    // The source is saved again, cut off, between the comparison and the first write into the copy.
    const copyDir = join(project, 'ds', 'racing');
    const { copyFileSync, writeFileSync } = fs;
    let cut = false;
    const cutSource = (target: unknown) => {
      if (!cut && String(target).startsWith(copyDir)) {
        cut = true;
        writeFileSync(join(system, 'project/tokens.json'), '{"color":');
      }
    };
    fs.copyFileSync = ((src: Parameters<typeof copyFileSync>[0], dest: Parameters<typeof copyFileSync>[1], mode?: number) => {
      cutSource(dest);
      return copyFileSync(src, dest, mode);
    }) as typeof copyFileSync;
    fs.writeFileSync = ((file: Parameters<typeof writeFileSync>[0], ...rest: [Parameters<typeof writeFileSync>[1], Parameters<typeof writeFileSync>[2]?]) => {
      cutSource(file);
      return writeFileSync(file, ...rest);
    }) as typeof writeFileSync;
    syncBuiltinESMExports();
    let sync: Awaited<ReturnType<typeof run>>;
    try {
      sync = await run('ds-sync', copy, 'racing');
    } finally {
      fs.copyFileSync = copyFileSync;
      fs.writeFileSync = writeFileSync;
      syncBuiltinESMExports();
    }
    assert.ok(cut, 'the source changed mid-sync');
    assert.equal(sync.code, 0, sync.out.join('\n'));
    // Never the cut-off file: the copy holds the snapshot that was checked, and the record says so.
    assert.equal(await readFile(join(copyDir, 'tokens.json'), 'utf8'), '{"color":"new"}');
    const record = JSON.parse(await readFile(index, 'utf8')).designSystems[0];
    assert.ok(record.copiedAt);
    assert.deepEqual(record.files, ['tokens.json']);
    // The source still being cut off, the next sync holds.
    assert.deepEqual(JSON.parse((await run('ds-sync', copy, 'racing', '--check', '--json')).out.join('\n')).systems[0].invalid, ['tokens.json']);
  });

  it('records files on a legacy CRLF, indented canvas and deck without changing their layout', async () => {
    const source = join(dir, 'LayoutSource');
    await writeFiles(source, { 'project/design-system.json': '{"v":1,"title":"Layout"}', 'project/tokens.json': '{"color":"same"}' });
    const cases = [
      { root: join(dir, 'LayoutDesign'), type: 'design', index: 'canvas.json', indent: '    ', end: '\r\n' },
      { root: join(dir, 'LayoutDeck'), type: 'slides', index: 'deck.json', indent: '\t', end: '' },
    ] as const;
    for (const { root, type, index, indent, end } of cases) {
      const project = join(root, 'project');
      await writeFiles(project, TYPES[type].scaffold('Copy', project));
      const file = join(project, index);
      const data = JSON.parse(await readFile(file, 'utf8'));
      // A record from before syncs kept `files`, the source identical to the copy.
      data.designSystems = [{ title: 'Layout', namespace: 'layout', artifact: source, copiedAt: '2026-01-01T00:00:00Z' }];
      const crlf = (value: unknown) => JSON.stringify(value, null, indent).replace(/\n/g, '\r\n') + end;
      await writeFile(file, crlf(data));
      await writeFiles(project, { 'ds/layout/tokens.json': '{"color":"same"}' });

      const first = await run('ds-sync', root, 'layout', '--json');
      assert.equal(first.code, 0, first.err.join('\n'));
      assert.deepEqual(JSON.parse(first.out.join('\n')).systems[0].copied, [], `${index}: nothing to copy`);
      data.designSystems[0].files = ['tokens.json'];
      assert.equal(await readFile(file, 'utf8'), crlf(data), `${index}: recording files keeps CRLF, indentation and the trailing newline`);
      const recorded = await readFile(file);
      assert.equal((await run('ds-sync', root, 'layout')).code, 0);
      assert.deepEqual(await readFile(file), recorded, `${index}: a second sync leaves the index byte for byte`);
    }
  });

  it('keeps an existing deck on its copy when the source and a different consumer are updated', async () => {
    const source = join(dir, 'RefreshSource');
    const designCopy = join(dir, 'RefreshDesign');
    const deckCopy = join(dir, 'RefreshDeck');
    const old = '{"color":"old"}';
    const updated = '{"color":"new"}';
    const tokenFile = 'ds/acme/tokens.json';
    const sourceFont = 'fonts/local.woff2';
    const installedFont = 'ds/acme/' + sourceFont;
    const originalFont = await readFile(new URL('../../motion-core/fonts/SpaceGrotesk-400.woff2', import.meta.url));
    const updatedFont = await readFile(new URL('../../motion-core/fonts/Manrope-500.woff2', import.meta.url));
    assert.notDeepEqual(originalFont, updatedFont);
    const noteFile = 'ds/acme/local-notes.md';
    const notes = 'Deck-specific usage notes, retained across explicit refresh.';

    await writeFiles(source, { 'project/design-system.json': '{"v":1,"title":"Acme"}', 'project/tokens.json': old });
    await mkdir(join(source, 'project/fonts'), { recursive: true });
    await writeFile(join(source, 'project', sourceFont), originalFont);
    for (const [root, type, index] of [[designCopy, 'design', 'canvas.json'], [deckCopy, 'slides', 'deck.json']] as const) {
      const project = join(root, 'project');
      await writeFiles(project, TYPES[type].scaffold('Copy', project));
      const file = join(project, index);
      const record = JSON.parse(await readFile(file, 'utf8'));
      record.designSystems = [{ title: 'Acme', namespace: 'acme', artifact: source, copiedAt: '2026-01-01T00:00:00.000Z' }];
      if (type === 'slides') {
        record.faces = { local: { family: 'Local fixture', src: 'project/' + installedFont } };
        await mkdir(join(project, 'ds/acme/fonts'), { recursive: true });
        await writeFile(join(project, installedFont), originalFont);
      }
      await writeFile(file, JSON.stringify(record));
      await writeFiles(project, { [tokenFile]: old });
    }
    const deckProject = join(deckCopy, 'project');
    const deckIndex = join(deckProject, 'deck.json');
    const before = await readFile(deckIndex);
    await writeFiles(deckProject, { [noteFile]: notes });

    await writeFile(join(source, 'project', 'tokens.json'), updated);
    await writeFile(join(source, 'project', sourceFont), updatedFont);
    assert.equal((await run('ds-sync', designCopy, 'acme')).code, 0);
    assert.equal(await readFile(join(designCopy, 'project', tokenFile), 'utf8'), updated);

    assert.deepEqual(await readFile(join(deckProject, installedFont)), originalFont,
      'updating a different consumer leaves the installed WOFF2 untouched');
    assert.equal((await run('ds-sync', deckCopy, 'acme', '--check')).code, 1);
    assert.deepEqual(await readFile(join(deckProject, installedFont)), originalFont,
      'checking does not write font bytes');
    assert.equal(await readFile(join(deckProject, tokenFile), 'utf8'), old);
    assert.deepEqual(await readFile(deckIndex), before, 'checking did not stamp an update');

    assert.equal((await run('ds-sync', deckCopy, 'acme')).code, 0);
    assert.equal(await readFile(join(deckProject, tokenFile), 'utf8'), updated);
    assert.deepEqual(await readFile(join(deckProject, installedFont)), updatedFont);
    assert.deepEqual(JSON.parse(await readFile(deckIndex, 'utf8')).faces, JSON.parse(before.toString()).faces);
    assert.equal(await readFile(join(deckProject, noteFile), 'utf8'), notes);
    assert.notEqual(JSON.parse(await readFile(deckIndex, 'utf8')).designSystems[0].copiedAt, '2026-01-01T00:00:00.000Z');
  });

  it('deletes an upload only when nothing names it', async () => {
    await writeFiles(deck, { [`_blobs/${BLOB}.png`]: 'png', [`_blobs/${OTHER}.png`]: 'png' });
    const used = await run('delete-asset', deck, `/_blob/${BLOB}`);
    assert.equal(used.code, 1);
    assert.equal(JSON.parse(used.out[0]!).error, 'IN_USE');
    assert.ok(existsSync(join(deck, '_blobs', `${BLOB}.png`)));
    const free = await run('delete-asset', deck, OTHER);
    assert.equal(free.code, 0, free.err.join('\n'));
    assert.equal(existsSync(join(deck, '_blobs', `${OTHER}.png`)), false);
    assert.equal(JSON.parse((await run('delete-asset', deck, OTHER)).out[0]!).error, 'NOT_FOUND');
    assert.equal(JSON.parse((await run('delete-asset', deck, 'nope')).out[0]!).error, 'INVALID_ASSET');
  });

  it('keeps an image upload that only a dashboard page shows', async () => {
    const dashboard = join(dir, 'Dashboard');
    const page = { text: `<main><img src="/_blob/${OTHER}" alt="Logo"></main>` };
    await writeFiles(join(dashboard, 'db'), TYPES.data.scaffold('Dashboard', join(dashboard, 'db')));
    await writeFiles(dashboard, { 'db/files/index.html.json': JSON.stringify(page), [`_blobs/${OTHER}.png`]: 'png' });
    const used = await run('delete-asset', dashboard, `/_blob/${OTHER}`);
    assert.equal(used.code, 1);
    assert.equal(JSON.parse(used.out[0]!).error, 'IN_USE');
    assert.ok(JSON.parse(used.out[0]!).message.includes('db/files/index.html.json'));
    assert.ok(existsSync(join(dashboard, '_blobs', `${OTHER}.png`)));
  });

  it('checks slide references against the folder', async () => {
    const present = await runCheck(deck, 'slides');
    assert.ok(!present.findings.some((f) => f.message.includes('does not exist')), JSON.stringify(present.findings));
    await rm(join(deck, '_blobs', `${BLOB}.png`));
    const missing = await runCheck(deck, 'slides');
    assert.ok(missing.findings.some((f) => f.level === 'warning' && f.message.includes(`/_blob/${BLOB}, which does not exist`)), JSON.stringify(missing.findings));
  });

  it('writes a .gitignore into a folder that has none, never over one', async () => {
    const fresh = join(dir, 'Fresh');
    await mkdir(fresh);
    assert.equal(await ensureGitignore(fresh), true);
    assert.equal(await readFile(join(fresh, '.gitignore'), 'utf8'), ARTIFACT_GITIGNORE);
    await writeFile(join(fresh, '.gitignore'), 'mine\n');
    assert.equal(await ensureGitignore(fresh), false);
    assert.equal(await readFile(join(fresh, '.gitignore'), 'utf8'), 'mine\n');
    assert.equal(await ensureGitignore(join(dir, 'Missing')), false);
  });

  it('write-db: {"$file"} values become the file\'s text', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">\n<rect width="10" height="10" fill="#F6BD78"/>\n</svg>';
    await writeFile(join(dir, 'drawing.svg'), svg);
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const writes = [{ op: 'set', path: 'elements/t1', data: { type: 'note', x: 0, y: 0, text: { $file: 'drawing.svg' } } }];
      const result = await run('write-db', board, JSON.stringify(writes));
      assert.equal(result.code, 0, result.out.concat(result.err).join('\n'));
      assert.equal(JSON.parse(await readFile(join(board, 'db', 'elements', 't1.json'), 'utf8')).text, svg);
      const missing = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'elements/t2', data: { type: 'note', x: 0, y: 0, text: { $file: 'gone.txt' } } }]));
      assert.equal(missing.code, 1);
      assert.equal(JSON.parse(missing.out[0]!).error, 'FILE_NOT_FOUND');
      assert.equal(existsSync(join(board, 'db', 'elements', 't2.json')), false);
    } finally {
      process.chdir(cwd);
    }
  });

  // #136, the owner's decision (2026-12-24): agents writing at once rely on the per-document if_match alone, no leases.
  it('write-db refuses an old base revision, writing nothing of the batch, and takes the current one', async () => {
    const note = (text: string) => ({ type: 'note', x: 0, y: 0, text });
    const stored = () => JSON.parse(readFileSync(join(board, 'db', 'elements', 'cas1.json'), 'utf8')).text as string;
    const first = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'elements/cas1', data: note('base') }]));
    assert.equal(first.code, 0, first.out.concat(first.err).join('\n'));
    const base = (JSON.parse(first.out.join('\n')) as { writes: Array<{ sha256: string }> }).writes[0]!.sha256;
    assert.match(base, /^[0-9a-f]{64}$/);
    const moved = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'elements/cas1', data: note('moved on'), if_match: base }]));
    assert.equal(moved.code, 0, moved.out.concat(moved.err).join('\n'));
    const now = (JSON.parse(moved.out.join('\n')) as { writes: Array<{ sha256: string }> }).writes[0]!.sha256;

    for (const op of [
      { op: 'set', path: 'elements/cas1', data: note('late'), if_match: base },
      { op: 'update', path: 'elements/cas1', data: { text: 'late' }, if_match: base },
      { op: 'delete', path: 'elements/cas1', if_match: base },
    ]) {
      const late = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'elements/cas2', data: note('with it') }, op]));
      assert.equal(late.code, 1, JSON.stringify(op));
      assert.equal(JSON.parse(late.out[0]!).error, 'CONFLICT', late.out.join('\n'));
      assert.equal(stored(), 'moved on');
      assert.equal(existsSync(join(board, 'db', 'elements', 'cas2.json')), false, 'nothing of a refused batch is written');
    }
    const current = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'elements/cas1', data: note('merged'), if_match: now }]));
    assert.equal(current.code, 0, current.out.concat(current.err).join('\n'));
    assert.equal(stored(), 'merged');
  });

  it('write-db refuses an idea the page would drop, writing nothing', async () => {
    const option = (label: string) => ({ label, edits: [{ id: 't1', x: 40 }] });
    const idea = { says: 'Move the note right.', about: ['t1'], options: [option('Right'), option('Far right')] };
    const ok = await run('write-db', board, JSON.stringify([{ op: 'set', path: 'data/users/u1/idea', data: idea }]));
    assert.equal(ok.code, 0, ok.out.concat(ok.err).join('\n'));
    const one = await run(
      'write-db',
      board,
      JSON.stringify([
        { op: 'set', path: 'elements/t3', data: { type: 'note', x: 0, y: 0, text: 'x' } },
        { op: 'set', path: 'data/users/u2/idea', data: { ...idea, options: [option('Only')] } },
      ]),
    );
    assert.equal(one.code, 1);
    assert.equal(JSON.parse(one.out[0]!).error, 'IDEA_OPTIONS');
    assert.equal(existsSync(join(board, 'db', 'elements', 't3.json')), false);
    // An update is checked as merged with the stored idea.
    const update = await run('write-db', board, JSON.stringify([{ op: 'update', path: 'data/users/u1/idea', data: { options: [option('A'), option('A')] } }]));
    assert.equal(JSON.parse(update.out[0]!).error, 'INVALID_IDEA');
    const bad = await run('write-db', board, '[{"op":"set","path":"elements/x"}]');
    assert.equal(bad.code, 1);
    assert.ok(typeof JSON.parse(bad.out[0]!).error === 'string');
  });

  it('generate leaves a design system of a later index version as it is, and says why', async () => {
    const system = join(dir, 'NewerSystem');
    const index = JSON.stringify({ v: 4, layout: 'files', createdOnFiles: { v: 1, at: '2026-12-01T00:00:00Z' }, title: 'Newer' });
    await writeFiles(system, { 'project/design-system.json': index, 'project/tokens.json': '{"color":{"tokens":[{"name":"ink","value":"#111111"}]}}', 'project/README.md': '# Newer\n' });
    const result = await run('generate', system, '--type', 'design-system');
    assert.equal(result.code, 1, result.err.join('\n'));
    assert.match(result.out.join('\n'), /later version than 3/);
    assert.equal(existsSync(join(system, 'project', 'manifest.json')), false);
    assert.equal(existsSync(join(system, 'project', 'tokens.css')), false);
    assert.equal(readFileSync(join(system, 'project', 'README.md'), 'utf8'), '# Newer\n');
    assert.equal(readFileSync(join(system, 'project', 'design-system.json'), 'utf8'), index);
  });

  it('counts people\'s edits until the agent reads the board', async () => {
    countEdits(board, 2);
    countEdits(board, 1);
    assert.equal(readEdits(board), 3);
    await writeFiles(board, { '_agent/view-context.json': JSON.stringify({ at: '2026-01-01T00:00:00Z', context: { selected: [] } }) });
    const context = await run('context', board);
    assert.equal(JSON.parse(context.out.slice(1).join('\n')).edits, 3);
    assert.equal((await run('read-db', board)).code, 0);
    assert.equal(readEdits(board), 0);
  });
});
