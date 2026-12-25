/**
 * The type instructions an agent reads on a hosted server are the same files as on a computer. Where they promise
 * what `snapshot` returns locally (a PNG `image`, an `outline`, `problems`), they must also say what the hosted
 * server returns instead (`page_url` until `expires_at`, no picture), and that an address alone is not a look (#122).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { SNAPSHOT_LINK_ACTION } from '../src/core/mcp/tools.ts';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const read = (path: string): string => readFileSync(join(repo, path), 'utf8').replace(/\s+/g, ' ');

test('snapshot contract: the hosted action says it takes no pictures', () => {
  assert.equal(SNAPSHOT_LINK_ACTION.name, 'snapshot');
  assert.match(SNAPSHOT_LINK_ACTION.title, /takes no pictures/);
});

test('snapshot contract: type instructions that describe snapshot also describe the hosted answer', () => {
  for (const path of ['artifact-types/page/SKILL.md', 'artifact-types/motion/reference/look.md']) {
    const text = read(path);
    assert.match(text, /name"?: "snapshot"/, `${path} still describes snapshot`);
    assert.match(text, /hosted server/, path);
    assert.match(text, /takes no pictures/, path);
    assert.match(text, /`page_url`/, path);
    assert.match(text, /`expires_at`/, path);
    assert.match(text, /`view_url`/, `${path}: the person gets view_url, not the temporary address`);
  }
  assert.match(read('artifact-types/page/SKILL.md'), /An address alone is not a look/);
  assert.match(read('artifact-types/motion/reference/look.md'), /do not say that you looked/);
});

test('snapshot contract: a page has no check, so its instructions send nobody to it', () => {
  const page = JSON.parse(readFileSync(join(repo, 'artifact-types/page/artifact-type.json'), 'utf8')) as { actions?: Array<{ name: string }> };
  assert.equal((page.actions ?? []).some((a) => a.name === 'check'), false);
  const text = read('artifact-types/page/SKILL.md');
  assert.doesNotMatch(text, /run `check`/);
  assert.match(text, /has no `check` action/);
  assert.match(text, /owner and editors/);
});
