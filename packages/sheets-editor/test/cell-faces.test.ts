import assert from 'node:assert/strict';
import { it } from 'node:test';
import { CELLS_FONT_VAR, cellsFontFamilyOf } from '../src/grid/cell-faces.ts';

/** A computed style with the chrome's family on `font-family` and the cells' own stack in their variable. */
const style = (cells: string) => ({
  fontFamily: '"Inter Variable", "Inter", sans-serif',
  getPropertyValue: (name: string) => (name === CELLS_FONT_VAR ? cells : ''),
});

it('measures cell text in the cells’ stack, not the chrome’s', () => {
  assert.equal(cellsFontFamilyOf(style(' "Inter", ui-sans-serif, sans-serif')), '"Inter", ui-sans-serif, sans-serif');
});

it('falls back to the inherited family where the cells’ stack is not set', () => {
  assert.equal(cellsFontFamilyOf(style('')), '"Inter Variable", "Inter", sans-serif');
});
