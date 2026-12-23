/**
 * The page type's reference teaches the agent the data of the Dev panel. These checks keep it from drifting from the
 * code that reads that data: the collections, the card's statuses and the confidence words.
 *
 * Run: node --import ./scripts/test-env.mjs --test scripts/dev-panel-docs.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(REPO, path), 'utf8');

const reference = read('artifact-types/page/artifact-type/reference/capabilities.md');
const dev = read('packages/server-sdk/src/frame/dev.ts');
const shell = read('packages/server-sdk/src/frame/client/shell.ts');

/** The quoted words the first group of `pattern` holds in `source`. */
function words(source, pattern, what) {
  const found = pattern.exec(source)?.[1];
  assert.ok(found, `cannot read ${what} from the code: change the pattern in scripts/dev-panel-docs.test.mjs`);
  return [...found.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

describe('the Dev panel in the page reference', () => {
  it('names the collections the code reads', () => {
    for (const name of ['DEV_DUVIDAS', 'DEV_ANDAMENTO', 'DEV_LEITURA']) {
      const [path] = words(dev, new RegExp(`export const ${name} = ('[^']+')`), name);
      assert.ok(reference.includes(`\`${path}\``), `the reference does not name \`${path}\``);
    }
  });

  it('names every status of a card', () => {
    const statuses = words(dev, /const CARD_STATUS[^=]*= \[([^\]]+)\]/, 'CARD_STATUS');
    assert.equal(statuses.length, 4);
    for (const status of statuses) assert.ok(reference.includes(`\`${status}\``), `the reference does not name the status \`${status}\``);
  });

  it('names every confidence word the panel shows', () => {
    const map = /const DEV_CONF = new Map\(\[([\s\S]*?)\]\);/.exec(shell)?.[1] ?? '';
    const conf = [...map.matchAll(/\[\s*'([^']+)',/g)].map((m) => m[1]);
    assert.ok(conf.length >= 3, 'cannot read DEV_CONF from shell.ts: change the pattern in scripts/dev-panel-docs.test.mjs');
    for (const word of conf) assert.ok(reference.includes(`\`${word}\``), `the reference does not name \`conf\` \`${word}\``);
  });
});
