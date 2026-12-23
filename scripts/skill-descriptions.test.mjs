/**
 * Every skill's description, as an agent reads it from the front matter, stays within the 1024 characters the Agent
 * Skills specification allows.
 *
 * Run: node --test scripts/skill-descriptions.test.mjs
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 1024;

const skills = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*SKILL.md'], { cwd: REPO, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

/** The front matter's `description` with its lines folded as YAML folds them, or null when there is none. */
function descriptionOf(text) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (front === undefined) return null;
  const lines = front.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith('description:'));
  if (at < 0) return null;
  let first = lines[at].slice('description:'.length).trim();
  const block = /^[>|][+-]?$/.test(first) ? first[0] : null;
  if (block) first = '';
  const rest = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    rest.push(line.trim());
  }
  const all = [first, ...rest].join('\n').trim();
  const value = block === '|' ? all : all.replace(/(\S)\n(?=\S)/g, '$1 ');
  const quoted = block ? null : /^(["'])([\s\S]*)\1$/.exec(value);
  return { value: quoted ? quoted[2] : value, plain: !block && !quoted };
}

describe('skill descriptions', () => {
  it('finds the skills', () => {
    assert.ok(skills.length >= 10, skills.join(', '));
  });

  it('reads a folded description as one line', () => {
    assert.equal(descriptionOf('---\ndescription: >-\n  one\n  two\nname: x\n---\n').value, 'one two');
  });

  for (const file of skills) {
    it(`${file}: the description holds at most ${LIMIT} characters`, () => {
      const found = descriptionOf(readFileSync(join(REPO, file), 'utf8'));
      assert.ok(found, `${file}: no description could be read from its front matter`);
      const size = [...found.value].length;
      assert.ok(size <= LIMIT, `${file}: the description holds ${size} characters, over ${LIMIT}`);
      // An unquoted value cannot hold ": " or " #": a YAML reader would fail on it or cut it short.
      if (found.plain) assert.doesNotMatch(found.value, /: | #/, `${file}: quote or fold this description`);
    });
  }
});
