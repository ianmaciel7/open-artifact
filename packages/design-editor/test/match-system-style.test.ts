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
});
