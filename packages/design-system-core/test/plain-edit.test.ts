/**
 * Typing a spacing, radius or other list-family value (#58, T58-3): the page reads tokens.json through the
 * normalizer, which drops a value it cannot use, and the token with it. `plainValueProblem` says so before the value
 * is written, with the normalizer's own note, so the page can refuse it instead of losing the token.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeTokens, plainValueProblem, updateEntry, type RawTokens } from '../src/index.ts';

const RAW: RawTokens = {
  spacing: { tokens: [{ name: 'sm', value: 8 }, { name: 'md', value: '16px' }] },
  radius: { tokens: [{ name: 'card', value: '12px' }] },
  opacity: { tokens: [{ name: 'muted', value: 0.6 }] },
};

describe('plainValueProblem', () => {
  for (const [family, name, value] of [
    ['spacing', 'md', '24px'],
    ['spacing', 'md', 24],
    ['spacing', 'md', '1.5rem'],
    ['spacing', 'md', 0],
    ['radius', 'card', 'full'],
    ['opacity', 'muted', 0.4],
  ] as const) {
    it(`keeps ${family}.${name} = ${JSON.stringify(value)}`, () => {
      assert.equal(plainValueProblem(RAW, family, name, value), null);
    });
  }

  for (const [family, name, value] of [
    ['spacing', 'md', '16 px'],
    ['spacing', 'md', 'wide'],
    ['radius', 'card', 'round'],
    ['opacity', 'muted', 'var(--x)'],
  ] as const) {
    it(`refuses ${family}.${name} = ${JSON.stringify(value)} with the normalizer's note`, () => {
      const problem = plainValueProblem(RAW, family, name, value);
      assert.ok(problem, 'a reason');
      assert.match(problem, new RegExp(`^${family}: "${name}" = ${JSON.stringify(JSON.stringify(value)).slice(1, -1).replace(/[()]/g, '\\$&')} dropped`));
      // What it predicts is what the page would read: the token is gone after that edit.
      const after = normalizeTokens(updateEntry(RAW, family, name, { value }));
      const list = family === 'spacing' ? after.tokens.spacing : family === 'radius' ? after.tokens.radius : after.tokens.extras.find((f) => f.key === family)!.tokens;
      assert.ok(!list.some((token) => token.name === name));
    });
  }

  it('does not blame the edit for another token already dropped', () => {
    const raw: RawTokens = { spacing: { tokens: [{ name: 'sm', value: 'wide' }, { name: 'md', value: '16px' }] } };
    assert.equal(plainValueProblem(raw, 'spacing', 'md', '20px'), null);
    assert.match(plainValueProblem(raw, 'spacing', 'sm', 'wide') ?? '', /spacing: "sm" = "wide" dropped/, 'typing the same wrong value again is still refused');
  });

  it('says nothing for a token that does not exist', () => {
    assert.equal(plainValueProblem(RAW, 'spacing', 'nope', 'wide'), null);
  });
});
