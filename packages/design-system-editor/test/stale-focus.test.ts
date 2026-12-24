/**
 * A selected component stays selected only while a component of exactly that
 * name is in the catalog. When it is renamed or deleted the selection clears:
 * it never moves to another component by position or by a similar name.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listComponents } from '@openartifactsai/design-system-core';
import { liveFocus, pruneFocus } from '../src/lib/stale-focus.ts';
import { useView, type Focus } from '../src/state/view.ts';

const card = (group: string) => `<!-- @dsCard group="${group}" -->\n<div></div>\n`;

/** The catalog the page derives from these component folders. */
const catalog = (...names: string[]) => listComponents(new Map(names.map((name) => [`components/${name}/preview.html`, card('Actions')])));

const button: Focus = { kind: 'component', name: 'Button' };

describe('liveFocus', () => {
  it('clears the selection when the component is renamed', () => {
    assert.equal(liveFocus(button, catalog('ActionButton', 'Toggle')), null);
  });

  it('clears the selection when the component is deleted', () => {
    assert.equal(liveFocus(button, catalog('Toggle')), null);
    assert.equal(liveFocus(button, []), null);
  });

  it('keeps the selection while the name still exists', () => {
    const before = catalog('Button', 'Toggle');
    assert.equal(liveFocus(button, before), button);
    // Moved to another group, or listed in another order: still the same name.
    const moved = listComponents(new Map([
      ['components/Toggle/preview.html', card('Inputs')],
      ['components/Button/preview.html', card('Forms')],
    ]));
    assert.equal(liveFocus(button, moved), button);
  });

  it('never matches a similar name', () => {
    for (const names of [
      ['ButtonGroup', 'IconButton'],
      ['button', 'BUTTON'],
      ['Button ', 'Butto'],
      ['Button-2', 'Buttons'],
    ]) assert.equal(liveFocus(button, catalog(...names)), null, `matched one of ${names.join(', ')}`);
  });

  it('never matches the component that took its place in the list', () => {
    // Button was first; after a delete, the first component is another one.
    assert.equal(liveFocus(button, catalog('Alert', 'Toggle')), null);
  });

  it('leaves other kinds of selection alone', () => {
    const token: Focus = { kind: 'token', family: 'color', name: 'brand' };
    const cover: Focus = { kind: 'cover', name: 'Cover' };
    assert.equal(liveFocus(token, []), token);
    assert.equal(liveFocus(cover, []), cover);
    assert.equal(liveFocus(null, []), null);
  });
});

describe('pruneFocus', () => {
  it('clears the page selection when its component is gone, and keeps it otherwise', () => {
    useView.getState().setFocus(button);
    pruneFocus(catalog('Button', 'IconButton'));
    assert.deepEqual(useView.getState().focus, button);

    pruneFocus(catalog('IconButton', 'ButtonGroup'));
    assert.equal(useView.getState().focus, null);

    // A new component that later takes the old name is not selected.
    pruneFocus(catalog('Button', 'IconButton'));
    assert.equal(useView.getState().focus, null);
  });
});
