import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearThemeOverride, compileTokensCss, familyEntries, normalizeTokens, setThemedValue, themedValueProblem } from '../src/index.ts';

const THEMES = [{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }, { id: 'dim', name: 'Dim' }];

/** A palette whose `scrim` is declared only for dark: light borrows it and dim inherits it. */
const raw = () => ({
  meta: { source: 'agent', revision: 7 },
  color: {
    themes: THEMES,
    note: 'Palette.',
    tokens: [
      { name: 'ink', value: '#111111' },
      { name: 'scrim', value: { dark: '#0000' }, usage: 'Overlay.', extra: { keep: true } },
      { name: 'text', value: { light: '{ink}', dark: '#eeeeee' } },
      { name: 'veil', value: { light: 'not-a-color', dark: '#0000' } },
    ],
  },
  shadow: { tokens: [{ name: 'raise', value: { dark: 'none' } }] },
});

const resolved = (input: unknown, name: string) => normalizeTokens(input).tokens.colors.find((c) => c.name === name)?.resolved;

describe('editing one theme keeps the others', () => {
  it('editing dark of a dark-only #0000 token leaves light and dim transparent', () => {
    const before = raw();
    assert.deepEqual(resolved(before, 'scrim'), { light: '#0000', dark: '#0000', dim: '#0000' });
    const next = setThemedValue(before, 'color', 'scrim', '#000000', 'dark');
    assert.deepEqual(resolved(next, 'scrim'), { light: '#0000', dark: '#000000', dim: '#0000' });
    const css = compileTokensCss(normalizeTokens(next).tokens);
    assert.match(css, /:root, \[data-theme="light"\] \{[^}]*--scrim: #0000;/);
    assert.match(css, /\[data-theme="dark"\] \{[^}]*--scrim: #000000;/);
    assert.doesNotMatch(css, /\[data-theme="dim"\] \{[^}]*--scrim/);
    const entry = familyEntries(next, 'color').find((e) => e.name === 'scrim')!;
    assert.equal(entry.usage, 'Overlay.');
    assert.deepEqual(entry.extra, { keep: true });
    assert.deepEqual(next.meta, { source: 'agent', revision: 7 });
    assert.deepEqual(raw().color.tokens[1]!.value, { dark: '#0000' }, 'input not mutated');
  });

  it('editing dim of a dark-only token does not move light or dark', () => {
    const next = setThemedValue(raw(), 'color', 'scrim', '#ff000080', 'dim');
    assert.deepEqual(resolved(next, 'scrim'), { light: '#0000', dark: '#0000', dim: '#ff000080' });
  });

  it('an invalid base value keeps showing the borrowed value after a secondary edit', () => {
    const before = raw();
    assert.deepEqual(resolved(before, 'veil'), { light: '#0000', dark: '#0000', dim: '#0000' });
    const next = setThemedValue(before, 'color', 'veil', '#123456', 'dark');
    assert.deepEqual(resolved(next, 'veil'), { light: '#0000', dark: '#123456', dim: '#0000' });
  });

  it('keeps a base alias and the shadow none a later theme declared', () => {
    const text = setThemedValue(raw(), 'color', 'text', '#dddddd', 'dim');
    assert.deepEqual(familyEntries(text, 'color').find((e) => e.name === 'text')!.value, { light: '{ink}', dark: '#eeeeee', dim: '#dddddd' });
    const shadow = setThemedValue(raw(), 'shadow', 'raise', '0 1px 2px #0003', 'dim');
    const raise = normalizeTokens(shadow).tokens.shadows[0]!;
    assert.equal(raise.declared.light, 'none');
    assert.equal(raise.declared.dark, 'none');
    assert.equal(raise.declared.dim, '0 1px 2px #0003');
  });

  it('a base edit is explicit and dark-only values still collapse when themes agree', () => {
    const base = setThemedValue(raw(), 'color', 'scrim', '#ffffff', 'light');
    assert.deepEqual(resolved(base, 'scrim'), { light: '#ffffff', dark: '#0000', dim: '#ffffff' });
    const agree = setThemedValue(raw(), 'color', 'scrim', '#0000', 'dark');
    assert.equal(familyEntries(agree, 'color').find((e) => e.name === 'scrim')!.value, '#0000');
  });

  it('clearing an override restores inheritance from the effective base, not an invalid one', () => {
    const edited = setThemedValue(raw(), 'color', 'veil', '#123456', 'dim');
    const cleared = clearThemeOverride(edited, 'color', 'veil', 'dim');
    assert.deepEqual(resolved(cleared, 'veil'), { light: '#0000', dark: '#0000', dim: '#0000' });
    const direct = clearThemeOverride(raw(), 'color', 'veil', 'dark');
    assert.deepEqual(resolved(direct, 'veil'), { light: '#0000', dark: '#0000', dim: '#0000' });
  });
});

describe('stored text survives', () => {
  it('a valid first-theme value keeps its spelling when another theme is edited or cleared', () => {
    const input = { color: { themes: THEMES, tokens: [{ name: 'bg', value: { light: '#FFFFFF', dim: '#222' } }, { name: 'link', value: { light: '{--bg}', dim: '#333' } }] } };
    const edited = setThemedValue(input, 'color', 'bg', '#000', 'dark');
    assert.deepEqual(familyEntries(edited, 'color')[0]!.value, { light: '#FFFFFF', dim: '#222', dark: '#000' });
    const cleared = clearThemeOverride(input, 'color', 'link', 'dim');
    assert.equal(familyEntries(cleared, 'color')[1]!.value, '{--bg}');
  });
});

describe('a value the page would not keep is refused with the reason (T58-3)', () => {
  it('accepts a valid color, a valid alias and a valid shadow', () => {
    assert.equal(themedValueProblem(raw(), 'color', 'ink', '#222222', 'dark'), null);
    assert.equal(themedValueProblem(raw(), 'color', 'ink', '#222222', null), null);
    assert.equal(themedValueProblem(raw(), 'color', 'scrim', '{ink}', 'dim'), null);
    assert.equal(themedValueProblem(raw(), 'shadow', 'raise', '0 1px 2px #0003', 'light'), null);
  });

  it('refuses a value that is not a color, naming the token and the theme', () => {
    const problem = themedValueProblem(raw(), 'color', 'ink', 'bluish', 'dark');
    assert.match(problem ?? '', /color\.ink: value "bluish" for "dark"/);
  });

  it('refuses a token that would point at itself, at a missing token, or round in a circle', () => {
    assert.match(themedValueProblem(raw(), 'color', 'ink', '{ink}', 'light') ?? '', /color\.ink: alias \{ink\} in "light" does not resolve/);
    assert.match(themedValueProblem(raw(), 'color', 'ink', '{nowhere}', 'dark') ?? '', /alias \{nowhere\} in "dark" does not resolve/);
    // text is {ink} in light; ink pointing back at {text} closes a circle, which would drop both.
    assert.match(themedValueProblem(raw(), 'color', 'ink', '{text}', 'light') ?? '', /does not resolve/);
  });

  it('refuses a value that would drop the only theme a token has', () => {
    const single = { color: { tokens: [{ name: 'ink', value: '#111111' }] } };
    assert.match(themedValueProblem(single, 'color', 'ink', 'bluish', null) ?? '', /color\.ink/);
  });

  it('refuses a shadow the normalizer does not take (a var() in it)', () => {
    assert.match(themedValueProblem(raw(), 'shadow', 'raise', '0 0 4px var(--glow)', 'dark') ?? '', /shadow\.raise: value "0 0 4px var\(--glow\)" for "dark"/);
  });

  it('refuses typing again a value that is already wrong in that theme', () => {
    // veil's light value is already dropped on read; typing it again is not a value the page keeps.
    assert.match(themedValueProblem(raw(), 'color', 'veil', 'not-a-color', 'light') ?? '', /color\.veil: value "not-a-color" for "light"/);
    const bluish = { color: { themes: THEMES, tokens: [{ name: 'ink', value: { light: '#111111', dark: 'bluish' } }] } };
    assert.match(themedValueProblem(bluish, 'color', 'ink', 'bluish', 'dark') ?? '', /color\.ink: value "bluish" for "dark"/);
    const circle = { color: { themes: THEMES, tokens: [
      { name: 'ink', value: { light: '#111111', dark: '{text}' } },
      { name: 'text', value: { light: '#222222', dark: '{ink}' } },
    ] } };
    assert.match(themedValueProblem(circle, 'color', 'ink', '{text}', 'dark') ?? '', /color\.ink: alias \{text\} in "dark" does not resolve/);
    assert.equal(themedValueProblem(raw(), 'shadow', 'raise', 'none', 'dark'), null, 'a value the page keeps is still accepted when it is unchanged');
  });

  it('judges only the theme edited: a wrong value in another theme of the same token stays and is not blamed', () => {
    assert.equal(themedValueProblem(raw(), 'color', 'veil', '#111111', 'dark'), null);
    const bluish = { color: { themes: THEMES, tokens: [{ name: 'ink', value: { light: '#111111', dark: 'bluish' } }] } };
    assert.equal(themedValueProblem(bluish, 'color', 'ink', '#333333', 'light'), null);
    assert.equal((familyEntries(setThemedValue(bluish, 'color', 'ink', '#333333', 'light'), 'color')[0]!.value as Record<string, string>).dark, 'bluish', 'the other theme is kept as typed');
  });

  it('does not blame the edit for what was already wrong elsewhere', () => {
    // veil's light value was invalid before the edit; editing ink leaves that note as it was.
    assert.ok(normalizeTokens(raw()).notes.some((n) => n.message.startsWith('color.veil')));
    assert.equal(themedValueProblem(raw(), 'color', 'ink', '#333333', 'light'), null);
  });
});
