/**
 * The Doubao Work plugin: its harness profile, the SKILL.md of its light skill, and the checks its ZIP passes before
 * a build writes it (`packages/daemon/src/doubao-package.ts`). The ZIPs here are made in memory; the plugin folder the
 * build writes is checked by e2e/doubao.test.mjs.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { SKILL_GENERATED_BY, skillFileKey } from '@openartifactsai/protocol';
import { zipBytes, zipEntries, type ArchiveEntry } from '@openartifactsai/server-sdk/zip';
import { rawZip } from '../../server-sdk/test/zip-builder.ts';
import pkg from '../package.json' with { type: 'json' };
import { renderSkillFor } from '../src/cli-skill.ts';
import {
  DOUBAO_CLI,
  DOUBAO_LIMITS,
  DOUBAO_SKILL_DESCRIPTION,
  DOUBAO_ZIP_NAME,
  doubaoFolderProblems,
  doubaoSkillFile,
  doubaoZipBytes,
  doubaoZipProblems,
  imageSize,
  readFrontmatter,
  writeDoubaoZip,
} from '../src/doubao-package.ts';
import { harnessProfile, sanitizeAdapterProfile } from '../src/harness-profiles.ts';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PLUGIN = join(REPO, 'plugins', 'doubao');
const ICON = readFileSync(join(PLUGIN, 'com.doubao', 'assets', 'plugin-icon.png'));

/** A PNG header of `width`×`height` (all `imageSize` reads), padded to `bytes`. */
function png(width: number, height: number, bytes = 64): Buffer {
  const out = Buffer.alloc(Math.max(bytes, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'latin1');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

/** A JPEG with an APP0 segment, then a SOF0 of `width`×`height`. */
function jpeg(width: number, height: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
}

const MANIFEST = {
  name: 'open-artifacts',
  version: '1.0.0',
  description: '在本机做幻灯片。Slides on this computer.',
  extensions: { 'com.doubao': { displayName: { zh: 'Open Artifacts', en: 'Open Artifacts' }, displayDescription: { zh: '幻灯片', en: 'Slides' }, icon: './com.doubao/assets/plugin-icon.png' } },
};

const SKILL = doubaoSkillFile({ body: '# Make an artifact\n\nText.\n\n## Installed types\n\n- `slides`: Slides.\n', version: '1.0.0' });

/** The files of a plugin that passes, with `changes` over them (`null` removes one). */
function files(changes: Record<string, string | Uint8Array | null> = {}): Record<string, string | Uint8Array> {
  const out: Record<string, string | Uint8Array | null> = {
    'plugin.json': JSON.stringify(MANIFEST),
    'com.doubao/assets/plugin-icon.png': ICON,
    'skills/open-artifacts/SKILL.md': SKILL,
    'skills/open-artifacts/scripts/open-artifacts.mjs': '#!/usr/bin/env node\n',
    ...changes,
  };
  return Object.fromEntries(Object.entries(out).filter((entry): entry is [string, string | Uint8Array] => entry[1] !== null));
}

/** A ZIP of `content` (path → text or bytes). */
async function zip(content: Record<string, string | Uint8Array>): Promise<Buffer> {
  const entries: ArchiveEntry[] = Object.entries(content).map(([name, value]) => {
    const data = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
    return { name, file: '', data, size: data.length, mode: 0o644, mtime: new Date(2000, 0, 1) };
  });
  return zipBytes(entries);
}

/** The problems of a ZIP of the passing plugin with `changes`. */
const problemsWith = async (changes: Record<string, string | Uint8Array | null>): Promise<string[]> => doubaoZipProblems(await zip(files(changes)));

/** A manifest with `patch` over the passing one. */
const manifest = (patch: Record<string, unknown>): string => JSON.stringify({ ...MANIFEST, ...patch });
/** A manifest whose `com.doubao` has `patch` over the passing one. */
const doubao = (patch: Record<string, unknown>): string => manifest({ extensions: { 'com.doubao': { ...MANIFEST.extensions['com.doubao'], ...patch } } });
/** A SKILL.md with this front matter. */
const skill = (front: string): string => `---\n${front}\n---\n\n# Body\n`;
const GOOD_FRONT = 'name: open-artifacts\ndescription: Makes artifacts.\nmetadata:\n  display_name: Open Artifacts\n  display_description: Artifacts.';

const has = (problems: string[], pattern: RegExp): void => assert.ok(problems.some((p) => pattern.test(p)), `no problem like ${pattern} in:\n${problems.join('\n')}`);

test('doubao profile: a command-line harness whose sessions are Doubao tasks', () => {
  const profile = harnessProfile('doubao');
  assert.equal(profile.entry, 'cli');
  assert.equal(profile.sessionEnv, 'MCP_VM_CONVERSATION_ID');
  assert.deepEqual(profile.markers, ['DOUBAO_OFFICE_AGENT_NAME']);
  assert.equal(profile.caps?.tools, 'cli');
  assert.deepEqual(profile.caps?.commands?.names, ['open-artifacts']);
  assert.equal(profile.policy?.artifacts, 'workspace');
  assert.equal(profile.open, 'browser');
  assert.equal(profile.hookDialect, undefined);
  assert.equal(sanitizeAdapterProfile({ entry: 'cli' }).profile.entry, 'cli', 'cli is an entry a profile may name');
  assert.equal(sanitizeAdapterProfile({ entry: 'shell' }).profile.entry, undefined);
});

test('doubao plugin: plugin.json has the version of this build and passes the manifest checks', async () => {
  const text = readFileSync(join(PLUGIN, 'plugin.json'), 'utf8');
  assert.equal((JSON.parse(text) as { version: string }).version, (pkg as { version: string }).version, 'one version for the plugin and the runtime it downloads');
  assert.deepEqual(await problemsWith({ 'plugin.json': text }), []);
  assert.deepEqual(imageSize(ICON)?.width, DOUBAO_LIMITS.iconSide);
  assert.ok(ICON.length <= DOUBAO_LIMITS.iconBytes);
});

test('doubao skill: SKILL.md rendered for the harness, under the front matter Doubao takes', () => {
  const rendered = renderSkillFor({ harness: 'doubao', cli: DOUBAO_CLI });
  const text = doubaoSkillFile({ body: rendered.body, version: rendered.version });
  const front = readFrontmatter(text)!;
  assert.deepEqual(front.problems, []);
  assert.deepEqual([...front.values.keys()], ['name', 'description', 'metadata']);
  assert.equal(front.values.get('name'), 'open-artifacts');
  assert.equal(front.values.get('description'), DOUBAO_SKILL_DESCRIPTION);
  assert.ok([...DOUBAO_SKILL_DESCRIPTION].length <= DOUBAO_LIMITS.skillDescription);
  const metadata = front.values.get('metadata') as Map<string, string>;
  assert.equal(metadata.get('display_name'), 'Open Artifacts');
  assert.ok(metadata.get('display_description'));
  assert.equal(skillFileKey(text, SKILL_GENERATED_BY), `open-artifacts ${(pkg as { version: string }).version}`, 'what installed it is read under metadata');
  // The command line, quoted (Doubao's skill folder has a space), and what <skill> stands for.
  assert.ok(text.includes(`${DOUBAO_CLI} artifact '{"action":"list","scope":"types"}'`));
  assert.match(text, /`<skill>` stands for this skill's folder/);
  assert.ok(!/(^|\s)open-artifacts artifact '/m.test(text), 'never the bare command, which is not on the PATH');
  assert.ok(!/Artifact tool \(MCP\)|mcp__/.test(text), 'the command-line form only');
  assert.match(text, /Send to Doubao/);
  // The launcher's section, before the types.
  assert.ok(text.indexOf(`${DOUBAO_CLI} runtime-path`) > 0);
  assert.ok(text.indexOf('## When the command line does not start') < text.indexOf('## Installed types'));
  assert.ok(text.includes('- `slides`: Slides'), 'the built-in types are listed');
});

test('doubao skill: without a list of types, the launcher section ends the file; the name is the folder asked for', () => {
  const text = doubaoSkillFile({ body: '# Make an artifact\n\nText.\n', version: '1.0.0', name: 'artifacts' });
  assert.equal(readFrontmatter(text)!.values.get('name'), 'artifacts');
  assert.match(text, /Text\.\n\n## When the command line does not start\n[\s\S]*by hand\.\n$/);
  assert.equal(readFrontmatter('no front matter'), null);
});

test('front matter: plain, quoted and nested values; what it does not read', () => {
  const read = readFrontmatter(skill(`name: a\ndescription: 'it''s'\nmetadata:\n  display_name: "A \\"b\\""\n  icon: ./icon.png`))!;
  assert.deepEqual(read.problems, []);
  assert.equal(read.values.get('description'), "it's");
  assert.equal((read.values.get('metadata') as Map<string, string>).get('display_name'), 'A "b"');
  const bad = readFrontmatter(skill('name: a\nname: b\ndescription: >\n  folded\nversion: 1.0\nlist: [a, b]\nmetadata:\n  deep:\n    more: x'))!;
  has(bad.problems, /name is given twice/);
  has(bad.problems, /block, flow and tagged values/);
  has(bad.problems, /1\.0 is not read as a string/);
  has(bad.problems, /metadata\.deep has no value/);
});

test('image size: PNG and JPEG, anything else is neither', () => {
  assert.deepEqual(imageSize(png(512, 512)), { kind: 'png', width: 512, height: 512 });
  assert.deepEqual(imageSize(jpeg(640, 480)), { kind: 'jpeg', width: 640, height: 480 });
  assert.equal(imageSize(Buffer.from('GIF89a')), null);
});

test('doubao zip: the plugin passes; size, entries and paths', async () => {
  assert.deepEqual(await problemsWith({}), []);
  has(doubaoZipProblems(Buffer.from('not a zip')), /not a zip/);
  has(await problemsWith({ 'skills/open-artifacts/big.bin': Buffer.alloc(DOUBAO_LIMITS.fileBytes + 1) }), /big\.bin: 2000001 bytes, more than 2000000/);
  const many: Record<string, string> = {};
  for (let i = 0; i <= DOUBAO_LIMITS.entries; i++) many[`skills/open-artifacts/reference/${i}.md`] = 'x';
  has(await problemsWith(many), /entries, more than 1024/);
  // 16 MB of bytes that do not compress, in files of at most 2 MB.
  const noise: Record<string, Uint8Array> = {};
  for (let i = 0; i < 9; i++) noise[`skills/open-artifacts/noise-${i}.bin`] = randomBytes(DOUBAO_LIMITS.fileBytes - 16);
  has(await problemsWith(noise), /the zip is \d+ bytes, more than 16000000/);
  for (const name of ['../escape.md', '/abs.md', 'a\\b.md', 'skills//x.md', 'C:/x.md']) has(await problemsWith({ [name]: 'x' }), /not a plain relative path/);
});

test('doubao zip: a symbolic link, an encrypted entry and a file twice are refused', async () => {
  const good = await zip(files());
  const patched = Buffer.from(good);
  // The central directory entry of the first file: made by Unix, a link.
  const at = patched.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  patched.writeUInt16LE((3 << 8) | 20, at + 4);
  patched.writeUInt32LE((0o120777 << 16) >>> 0, at + 38);
  const name = zipEntries(patched).entries[0]!.name;
  has(doubaoZipProblems(patched), new RegExp(`${name.replace(/[.]/g, '\\.')}: a symbolic link`));
  const encrypted = Buffer.from(good);
  encrypted.writeUInt16LE(encrypted.readUInt16LE(at + 8) | 1, at + 8);
  has(doubaoZipProblems(encrypted), /encrypted/);
  // Built by hand: the zip writer refuses a name twice (#68).
  const twice = rawZip(['skills/open-artifacts/x.md', 'skills/open-artifacts/x.md'].map((name) => ({ name, data: 'x' })));
  has(doubaoZipProblems(twice), /x\.md: in the zip twice/);
});

test('doubao zip: what Doubao refuses or drops', async () => {
  has(await problemsWith({ 'com.doubao/hooks/hooks.json': '{}' }), /^com\.doubao\/hooks: Doubao refuses hooks/);
  has(await problemsWith({ 'hooks.json': '{}' }), /^hooks\.json: Doubao refuses hooks/);
  has(await problemsWith({ 'com.doubao/app/index.js': '' }), /app module/);
  has(await problemsWith({ 'com.doubao/cli.json': '{}' }), /drops a CLI connector/);
  has(await problemsWith({ 'mcp.json': JSON.stringify({ mcpServers: { local: { type: 'stdio', command: 'node' } } }) }), /type is "streamable-http" or "sse"/);
  has(await problemsWith({ 'mcp.json': JSON.stringify({ mcpServers: { local: { type: 'streamable-http', url: 'http://127.0.0.1:4801/mcp' } } }) }), /is not https/);
  has(await problemsWith({ 'mcp.json': JSON.stringify({ mcpServers: { local: { type: 'sse', url: 'https://localhost/mcp' } } }) }), /is this computer/);
  assert.deepEqual(await problemsWith({ 'mcp.json': JSON.stringify({ mcpServers: { remote: { type: 'streamable-http', url: 'https://example.com/mcp' } } }) }), []);
});

test('doubao zip: plugin.json', async () => {
  has(await problemsWith({ 'plugin.json': null }), /plugin\.json is missing/);
  has(await problemsWith({ 'plugin.json': '{' }), /plugin\.json is not JSON/);
  for (const name of ['Open-Artifacts', 'open_artifacts', '-oa', 'oa.', 'a--b', 'x'.repeat(65)]) has(await problemsWith({ 'plugin.json': manifest({ name }) }), /name ".*" is not 1–64/);
  assert.deepEqual(await problemsWith({ 'plugin.json': manifest({ name: 'open.artifacts-2' }) }), []);
  has(await problemsWith({ 'plugin.json': manifest({ description: 'x'.repeat(301) }) }), /description is 301 characters/);
  assert.deepEqual(await problemsWith({ 'plugin.json': manifest({ description: '字'.repeat(300) }) }), [], 'counted in characters, not bytes');
  has(await problemsWith({ 'plugin.json': doubao({ displayName: 'Open Artifacts' }) }), /displayName is an object of texts by language/);
  has(await problemsWith({ 'plugin.json': doubao({ displayName: { chinese: 'x' } }) }), /"chinese" is not a language tag/);
  has(await problemsWith({ 'plugin.json': doubao({ displayDescription: { zh: '' } }) }), /displayDescription has no text/);
  has(await problemsWith({ 'plugin.json': doubao({ icon: 'com.doubao/assets/plugin-icon.png' }) }), /icon is a path that starts with \.\//);
  has(await problemsWith({ 'plugin.json': doubao({ icon: './missing.png' }) }), /names \.\/missing\.png, which is not in the package/);
  has(await problemsWith({ 'com.doubao/assets/plugin-icon.png': png(256, 256) }), /is 256×256, not 512×512/);
  has(await problemsWith({ 'com.doubao/assets/plugin-icon.png': png(512, 512, DOUBAO_LIMITS.iconBytes + 1) }), /500001 bytes, more than 500000/);
  has(await problemsWith({ 'com.doubao/assets/plugin-icon.png': 'GIF89a' }), /is not a PNG or JPEG/);
  assert.deepEqual(await problemsWith({ 'com.doubao/assets/plugin-icon.png': jpeg(512, 512) }), [], 'a JPEG icon');
  has(await problemsWith({ 'plugin.json': doubao({ pluginVisiblePlatforms: ['desktop'] }) }), /pluginVisiblePlatforms/);
});

test('doubao zip: each skill SKILL.md', async () => {
  const at = 'skills/open-artifacts/SKILL.md';
  has(await problemsWith({ [at]: null }), /skills\/open-artifacts\/ has no SKILL\.md/);
  has(await problemsWith({ [at]: '# no front matter' }), /has no front matter/);
  has(await problemsWith({ [at]: skill(GOOD_FRONT.replace('name: open-artifacts', 'name: other')) }), /name "other" is not its folder's name "open-artifacts"/);
  has(await problemsWith({ [at]: skill(GOOD_FRONT.replace('name: open-artifacts\n', '')) }), /name is missing/);
  has(await problemsWith({ [at]: skill(GOOD_FRONT.replace('Makes artifacts.', 'x'.repeat(301))) }), /description is 301 characters, more than 300/);
  has(await problemsWith({ [at]: skill(`${GOOD_FRONT}\nversion: "1"`) }), /version is not a key Doubao's skills take/);
  has(await problemsWith({ [at]: skill(GOOD_FRONT.replace(/metadata:[\s\S]*/, 'metadata: none')) }), /metadata \(display_name, display_description\) is missing/);
  has(await problemsWith({ [at]: skill(GOOD_FRONT.replace('  display_name: Open Artifacts\n', '')) }), /metadata\.display_name is missing/);
  has(await problemsWith({ [at]: skill(`${GOOD_FRONT}\n  icon: ./icon.png`) }), /metadata\.icon names \.\/icon\.png, which is not in the package/);
  assert.deepEqual(await problemsWith({ [at]: skill(`${GOOD_FRONT}\n  icon: ./icon.png`), 'skills/open-artifacts/icon.png': png(512, 512) }), []);
  has(await problemsWith({ 'skills/loose.md': 'x' }), /belongs in a skill's folder/);
  has(await problemsWith({ 'skills/Bad_Name/SKILL.md': skill(GOOD_FRONT.replace('name: open-artifacts', 'name: Bad_Name')) }), /name "Bad_Name" is not 1–64 lowercase/);
});

test('doubao zip: a folder zips to the same bytes each time, plain files only, and the build writes it only when it passes', async () => {
  const dir = tempDir('open-artifacts-doubao-plugin-');
  for (const [name, value] of Object.entries(files())) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), value);
  }
  writeFileSync(join(dir, '.DS_Store'), 'junk');
  const first = await doubaoZipBytes(dir);
  assert.ok(first.equals(await doubaoZipBytes(dir)), 'the same bytes');
  assert.deepEqual(
    zipEntries(first).entries.map((e) => e.name),
    ['com.doubao/assets/plugin-icon.png', 'plugin.json', 'skills/open-artifacts/SKILL.md', 'skills/open-artifacts/scripts/open-artifacts.mjs'],
    'sorted, at the top of the zip, without .DS_Store',
  );
  assert.deepEqual(await doubaoFolderProblems(dir), []);
  const out = join(tempDir('open-artifacts-doubao-out-'), DOUBAO_ZIP_NAME);
  const written = await writeDoubaoZip(dir, out);
  assert.deepEqual(written, { file: out, files: 4, bytes: first.length });
  assert.ok(readFileSync(out).equals(first));

  writeFileSync(join(dir, 'com.doubao', 'cli.json'), '{}');
  const refused = join(tempDir('open-artifacts-doubao-out-'), DOUBAO_ZIP_NAME);
  await assert.rejects(writeDoubaoZip(dir, refused), /not one Doubao takes:\n {2}- com\.doubao\/cli\.json: Doubao drops a CLI connector/);
  assert.equal(existsSync(refused), false, 'nothing written');
  assert.deepEqual(readdirSync(join(refused, '..')), [], 'no temporary file left');

  if (process.platform !== 'win32') {
    const linked = tempDir('open-artifacts-doubao-link-');
    writeFileSync(join(linked, 'plugin.json'), JSON.stringify(MANIFEST));
    symlinkSync(join(linked, 'plugin.json'), join(linked, 'other.json'));
    has(await doubaoFolderProblems(linked), /other\.json is a symbolic link/);
  }
});
