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

const SPACING_REASON = 'A spacing must be a length such as 16px or 1.5rem, or 0.';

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

  const RADIUS = 'A radius must be a length such as 16px or 1.5rem, 0, or full.';
  const PLAIN = 'Values in "opacity" must be a number or plain text of up to 200 characters (letters, digits, spaces and # % ( ) , . / + _ -, with every parenthesis closed), and may not use var() or url().';
  for (const [family, name, value, accepted] of [
    ['spacing', 'md', '16 px', SPACING_REASON],
    ['spacing', 'md', 'wide', SPACING_REASON],
    ['radius', 'card', 'round', RADIUS],
    ['opacity', 'muted', 'var(--x)', PLAIN],
  ] as const) {
    it(`refuses ${family}.${name} = ${JSON.stringify(value)} and says what the family accepts`, () => {
      assert.equal(plainValueProblem(RAW, family, name, value), accepted);
      // What it predicts is what the page would read: the token is gone after that edit.
      const after = normalizeTokens(updateEntry(RAW, family, name, { value }));
      const list = family === 'spacing' ? after.tokens.spacing : family === 'radius' ? after.tokens.radius : after.tokens.extras.find((f) => f.key === family)!.tokens;
      assert.ok(!list.some((token) => token.name === name));
    });
  }

  it('does not blame the edit for another token already dropped', () => {
    const raw: RawTokens = { spacing: { tokens: [{ name: 'sm', value: 'wide' }, { name: 'md', value: '16px' }] } };
    assert.equal(plainValueProblem(raw, 'spacing', 'md', '20px'), null);
    assert.equal(plainValueProblem(raw, 'spacing', 'sm', 'wide'), SPACING_REASON, 'typing the same wrong value again is still refused');
  });

  // The file may spell a name as the page shows it or not (`--md`, `.md`, ` md `): the normalizer cleans it, and its
  // note names the entry as stored. The edit is judged by the entry it changes, whatever its spelling.
  for (const stored of ['md', '--md', '.md', ' md ']) {
    describe(`a token stored as ${JSON.stringify(stored)}`, () => {
      const raw: RawTokens = { spacing: { tokens: [{ name: 'sm', value: 8 }, { name: stored, value: '16px' }] } };

      it('refuses a value the page would drop, saying what a spacing accepts', () => {
        assert.equal(plainValueProblem(raw, 'spacing', 'md', 'wide'), SPACING_REASON);
        assert.ok(!normalizeTokens(updateEntry(raw, 'spacing', 'md', { value: 'wide' })).tokens.spacing.some((token) => token.name === 'md'));
      });

      it('keeps a valid value', () => {
        assert.equal(plainValueProblem(raw, 'spacing', 'md', '24px'), null);
        assert.equal(plainValueProblem(raw, 'spacing', 'md', 24), null);
      });

      it('is not blocked by another token already dropped under a stored spelling', () => {
        const broken: RawTokens = { spacing: { tokens: [{ name: '--sm', value: 'wide' }, { name: stored, value: '16px' }] } };
        assert.equal(plainValueProblem(broken, 'spacing', 'md', '20px'), null);
        assert.equal(plainValueProblem(broken, 'spacing', 'sm', 'wide'), SPACING_REASON);
      });
    });
  }

  it('says nothing for a token that does not exist', () => {
    assert.equal(plainValueProblem(RAW, 'spacing', 'nope', 'wide'), null);
  });
});
