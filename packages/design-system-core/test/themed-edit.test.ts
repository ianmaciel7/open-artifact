import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearThemeOverride, compileTokensCss, familyEntries, normalizeTokens, setThemedValue } from '../src/index.ts';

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
