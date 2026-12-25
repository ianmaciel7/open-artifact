// `open-artifacts generate` on design systems: what it may remove, what it leaves (#64).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { emptySystemIndex } from '@openartifactsai/design-system-core';
import { main } from '../src/index.ts';

async function run(...argv: string[]): Promise<{ code: number; out: string[] }> {
  const out: string[] = [];
  const log = console.log;
  console.log = (line: unknown) => void out.push(String(line));
  try {
    return { code: await main(argv), out };
  } finally {
    console.log = log;
  }
}

async function writeFiles(project: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [path, data] of Object.entries(files)) {
    const file = join(project, ...path.split('/'));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }
}

const sha = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0xc3]);

describe('generate on design systems', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-ds-generate-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('removes only stale cards it wrote, keeps the bytes of other api/ files, and is then up to date', async () => {
    const root = join(dir, 'Converted');
    const project = join(root, 'project');
    await writeFiles(project, {
      'design-system.json': JSON.stringify({ ...emptySystemIndex('Acme'), convertedFrom: { kind: 'claude' } }),
      'README.md': '# Acme\n\nA person wrote this.\n',
      'components/Gone/preview.html': '<!-- @dsCard height=80 group="Display" -->\n<div></div>\n',
      'api/components/Old.md': 'a card no manifest records as written',
      'api/vendor-notes.md': '# Vendor notes\n',
      'api/reference/intent.txt': 'intent',
      'api/diagram.png': PNG,
    });
    const kept = ['api/components/Old.md', 'api/vendor-notes.md', 'api/reference/intent.txt', 'api/diagram.png'];
    const before = await Promise.all(kept.map((path) => sha(join(project, path))));
    const first = await run('generate', root);
    assert.equal(first.code, 0, first.out.join('\n'));
    assert.ok(first.out.includes('wrote   project/api/components/Gone.md'), first.out.join('\n'));
    await rm(join(project, 'components', 'Gone'), { recursive: true });
    const second = await run('generate', root);
    assert.equal(second.code, 0, second.out.join('\n'));
    assert.ok(second.out.includes('removed project/api/components/Gone.md'), second.out.join('\n'));
    assert.equal(second.out.at(-1), 'wrote   project/manifest.json', 'manifest.json is written last');
    for (const result of [first, second]) assert.ok(!result.out.some((line) => kept.some((path) => line.endsWith(path))), result.out.join('\n'));
    assert.deepEqual(await Promise.all(kept.map((path) => sha(join(project, path)))), before);
    assert.match(await readFile(join(project, 'README.md'), 'utf8'), /^# Acme\n\nA person wrote this\.\n/);
    const again = await run('generate', root);
    assert.deepEqual(again, { code: 0, out: ['Generated files are up to date.'] });
  });

  it('writes nothing over a legacy index and says why', async () => {
    const root = join(dir, 'Legacy');
    const project = join(root, 'project');
    const files = {
      'design-system.json': JSON.stringify({ v: 2, title: 'Old', content: { 'README.md': '# Old' } }),
      'manifest.json': '{"from":"elsewhere"}\n',
      'api/components/Button.md': '# Button, written by a person\n',
      'api/README.md': '# Notes\n',
    };
    await writeFiles(project, files);
    const result = await run('generate', root);
    assert.equal(result.code, 1);
    assert.match(result.out.join('\n'), /not yet a system kept in files/);
    for (const [path, text] of Object.entries(files)) assert.equal(await readFile(join(project, path), 'utf8'), text, path);
    assert.ok(!existsSync(join(project, 'api', 'tokens.md')));
  });
});
