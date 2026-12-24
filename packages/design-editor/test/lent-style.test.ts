import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lendStyle } from '../src/lib/lent-style.ts';

/** An element with an inline style, enough of one for {@link lendStyle}: longhands only. */
function elementWith(text: string | null): HTMLElement & { style: CSSStyleDeclaration } {
  let own = text !== null;
  const held = new Map<string, [string, string]>();
  const parse = (css: string): void => {
    held.clear();
    for (const part of css.split(';')) {
      const [name, value] = part.split(/:(.*)/s).map((word) => word.trim());
      if (name && value) held.set(name, [value.replace(/\s*!important$/, ''), /!important$/.test(value) ? 'important' : '']);
    }
  };
  parse(text ?? '');
  return {
    style: {
      [Symbol.iterator]: () => held.keys(),
      getPropertyValue: (name: string) => held.get(name)?.[0] ?? '',
      getPropertyPriority: (name: string) => held.get(name)?.[1] ?? '',
      setProperty: (name: string, value: string, priority = '') => { own = true; held.set(name, [value, priority]); },
      removeProperty: (name: string) => { held.delete(name); },
    },
    getAttribute: () => (own ? [...held].map(([name, [value, priority]]) => `${name}: ${value}${priority && ' !important'}`).join('; ') : null),
    setAttribute: (_: string, css: string) => { own = true; parse(css); },
    removeAttribute: () => { own = false; held.clear(); },
  } as unknown as HTMLElement;
}

const lend = (element: HTMLElement) => lendStyle(element, () => {
  element.style.setProperty('overflow', 'visible', 'important');
  element.style.setProperty('min-height', '900px', 'important');
});

describe('style lent to an element while it is drawn', () => {
  it('is taken back whole when nothing else changed', () => {
    for (const text of [null, '', 'color: red; overflow: hidden !important']) {
      const element = elementWith(text);
      const takeBack = lend(element);
      assert.equal(element.style.getPropertyValue('overflow'), 'visible');
      takeBack();
      assert.equal(element.getAttribute('style'), text);
    }
  });

  it('leaves what the page changed meanwhile, its priority too', () => {
    const element = elementWith('color: red; overflow: hidden; margin: 0');
    const takeBack = lend(element);
    element.style.setProperty('color', 'blue', 'important');
    element.style.setProperty('width', '10px');
    element.style.removeProperty('margin');
    takeBack();
    assert.equal(element.getAttribute('style'), 'color: blue !important; overflow: hidden; width: 10px');
  });

  it('leaves the page’s own value for a property that was lent', () => {
    const element = elementWith('overflow: hidden');
    const takeBack = lend(element);
    element.style.setProperty('min-height', '20px');
    element.style.removeProperty('overflow');
    takeBack();
    assert.equal(element.getAttribute('style'), 'min-height: 20px');
  });
});
