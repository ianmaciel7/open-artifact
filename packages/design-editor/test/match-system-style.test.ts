import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import { matchSystemStyle, systemFromTokens, systemStylePatch, type InstalledSystem, type SystemTextStyle } from '../src/lib/design-systems.ts';

/** A system titled "Brand" with one style, "Heading". */
function system(namespace: string, family: string, style: Record<string, unknown> = {}): InstalledSystem {
  const tokens = {
    name: 'Brand',
    type: { fonts: [], families: { main: family }, groups: [{ name: 'All', family: 'main', styles: [{ name: 'Heading', fontSize: '40px', lineHeight: 1.2, fontWeight: 700, ...style }] }] },
  };
  return systemFromTokens({ namespace, title: 'Brand' }, normalizeTokens(tokens).tokens);
}

/** The inline style of an element a text style was applied to, as the properties panel writes it. */
const applied = (style: SystemTextStyle): Record<string, string> =>
  Object.fromEntries(Object.entries(systemStylePatch(style)).filter((entry): entry is [string, string] => entry[1] !== null));

describe('which installed style an element has', () => {
  it('is the applied one where two systems share title, style name and measures, whichever comes first', () => {
    const alpha = system('alpha', '"Harbor Sans", sans-serif');
    const beta = system('beta', '"Meadow Serif", serif');
    for (const systems of [[alpha, beta], [beta, alpha]]) {
      for (const { styles } of systems) assert.equal(matchSystemStyle(systems, applied(styles[0]!))?.id, styles[0]!.id);
    }
  });

  it('tells an upright style from an italic one', () => {
    const systems = [system('alpha', 'Harbor'), system('beta', 'Harbor', { fontStyle: 'italic' })];
    for (const { styles } of systems) assert.equal(matchSystemStyle(systems, applied(styles[0]!))?.id, styles[0]!.id);
  });

  it('reads a font stack however it is quoted and spaced', () => {
    const systems = [system('alpha', 'Harbor'), system('beta', '"Meadow Serif", serif')];
    assert.equal(matchSystemStyle(systems, { ...applied(systems[1]!.styles[0]!), 'font-family': "'Meadow Serif',serif" })?.id, 'ds:beta:0');
  });

  it('still goes by the measures alone where the typeface was changed, and finds nothing where they differ', () => {
    const systems = [system('alpha', 'Harbor')];
    const inline = applied(systems[0]!.styles[0]!);
    assert.equal(matchSystemStyle(systems, { ...inline, 'font-family': 'Arial' })?.id, 'ds:alpha:0');
    assert.equal(matchSystemStyle(systems, { ...inline, 'font-size': '41px' }), undefined);
  });

  it('names no style where two match alike in every way, in either order', () => {
    const alpha = system('alpha', '"Harbor Sans", sans-serif');
    const beta = system('beta', '"Harbor Sans", sans-serif');
    for (const systems of [[alpha, beta], [beta, alpha]]) {
      assert.equal(matchSystemStyle(systems, applied(alpha.styles[0]!)), undefined);
    }
  });

  it('names no style where the measures tie and the typeface matches neither', () => {
    const systems = [system('alpha', 'Harbor'), system('beta', '"Meadow Serif", serif')];
    assert.equal(matchSystemStyle(systems, { ...applied(systems[0]!.styles[0]!), 'font-family': 'Arial' }), undefined);
  });

  it('lets the typeface settle a tie among three, and names none where it leaves two', () => {
    const alpha = system('alpha', 'Harbor');
    const beta = system('beta', '"Meadow Serif", serif');
    const gamma = system('gamma', 'Harbor');
    assert.equal(matchSystemStyle([alpha, beta, gamma], applied(beta.styles[0]!))?.id, 'ds:beta:0');
    assert.equal(matchSystemStyle([alpha, beta, gamma], applied(alpha.styles[0]!)), undefined);
  });

  it('keeps a single match as it was, alongside a system whose style differs', () => {
    const systems = [system('alpha', 'Harbor'), system('beta', 'Harbor', { fontSize: '32px' })];
    for (const { styles } of systems) assert.equal(matchSystemStyle(systems, applied(styles[0]!))?.id, styles[0]!.id);
    assert.equal(matchSystemStyle(systems, { ...applied(systems[1]!.styles[0]!), 'font-family': 'Arial' })?.id, 'ds:beta:0');
  });
});
