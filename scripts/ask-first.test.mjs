/**
 * The types that may ask before building keep the limit and the four cases in which they do not ask.
 *
 * Run: node --import ./scripts/test-env.mjs --test scripts/ask-first.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const KEPT = {
  'one round per request': 'at most one round per request',
  'only when it changes the result': 'only when the answer would change the result',
  'small and clear': 'Do not ask when the request is small and clear',
  'you decide': 'when the person said "you decide"',
  'a change to an artifact': 'when the artifact already exists and the request is a change to it',
  'nobody to answer': 'when nobody is there to answer',
  'say the choice': 'say in one line what you chose and why',
};

describe('asking before building', () => {
  for (const type of ['page', 'sheets', 'docs']) {
    const text = readFileSync(join(REPO, 'artifact-types', type, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    for (const [what, words] of Object.entries(KEPT)) {
      it(`${type}: ${what}`, () => assert.ok(text.includes(words), `artifact-types/${type}/SKILL.md no longer says "${words}"`));
    }
  }
});
