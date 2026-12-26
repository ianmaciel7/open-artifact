import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { anchorOf, readTarget, ROOT_ID } from '../src/app/comment-targets.ts';

class MockElement {
  readonly tagName: string;
  readonly namespaceURI: string;
  readonly attrs: Map<string, string>;
  readonly children: MockElement[] = [];
  parentElement: MockElement | null = null;
  textContent = '';

  constructor(tag: string, attrs: Record<string, string> = {}, text = '') {
    this.tagName = tag.toUpperCase();
    this.namespaceURI = 'http://www.w3.org/1999/xhtml';
    this.attrs = new Map(Object.entries(attrs));
    this.textContent = text;
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  get previousElementSibling(): MockElement | null {
    if (this.parentElement === null) return null;
    const index = this.parentElement.children.indexOf(this);
    return index > 0 ? this.parentElement.children[index - 1] : null;
  }

  append(...nodes: MockElement[]): this {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
    return this;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  contains(other: unknown): boolean {
    for (let at: unknown = other; at instanceof MockElement; at = at.parentElement) {
      if (at === this) return true;
    }
    return false;
  }

  closest(selector: string): MockElement | null {
    const selectors = selector.split(',').map((part) => part.trim());
    for (let at: MockElement | null = this; at !== null; at = at.parentElement) {
      if (selectors.some((part) => at !== null && at.matches(part))) return at;
    }
    return null;
  }

  matches(selector: string): boolean {
    if (selector.startsWith('[') && selector.endsWith(']')) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) return this.hasAttribute(inner);
      const name = inner.slice(0, eq);
      const value = inner.slice(eq + 1).replace(/^"|"$/g, '');
      return this.getAttribute(name) === value;
    }
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    return this.tagName.toLowerCase() === selector.toLowerCase();
  }

  querySelector(_selector: string): MockElement | null {
    return null;
  }
}

type QueryHandler = (selector: string) => MockElement[];

function createMockEnv(root: MockElement, querySelectorAll: QueryHandler): { doc: Document; win: Window } {
  const findById = (node: MockElement, id: string): MockElement | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const found = findById(child, id);
      if (found !== null) return found;
    }
    return null;
  };
  const doc = {
    getElementById: (id: string) => findById(root, id),
    querySelectorAll: (selector: string) => querySelectorAll(selector),
  } as unknown as Document;
  const win = {
    document: doc,
    getComputedStyle: () => ({
      display: 'block',
      backgroundColor: 'transparent',
      boxShadow: 'none',
      getPropertyValue: () => 'none',
    }),
  } as unknown as Window;
  return { doc, win };
}

function resolveSimplePath(root: MockElement, selector: string): MockElement[] {
  const steps = selector.split(' > ');
  if (steps[0] !== `#${ROOT_ID}`) return [];
  let current: MockElement = root;
  for (const step of steps.slice(1)) {
    const match = /^([a-z0-9-]+):nth-of-type\((\d+)\)$/i.exec(step);
    if (match === null) return [];
    const tag = match[1].toUpperCase();
    const targetIndex = Number(match[2]);
    let seen = 0;
    const next = current.children.find((child) => {
      if (child.tagName !== tag) return false;
      seen++;
      return seen === targetIndex;
    });
    if (next === undefined) return [];
    current = next;
  }
  return [current];
}

const asEl = (el: MockElement): Element => el as unknown as Element;

const cssEscapeStub = (value: string): string =>
  value.replace(/\0/g, '\uFFFD').replace(/([^a-zA-Z0-9_\-\u0080-\uFFFF])/g, '\\$1');

let priorCssDescriptor: PropertyDescriptor | undefined;

before(() => {
  priorCssDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  Object.defineProperty(globalThis, 'CSS', {
    value: { escape: cssEscapeStub },
    configurable: true,
    writable: true,
  });
});

after(() => {
  if (priorCssDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'CSS');
  } else {
    Object.defineProperty(globalThis, 'CSS', priorCssDescriptor);
  }
});

describe('comment-targets exact node verification', () => {
  it('resolves a valid unique #id and returns the target', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const heading = new MockElement('h2', { id: 'revenue-heading' }, 'Revenue');
    root.append(heading);
    const { doc, win } = createMockEnv(root, (selector) => (selector === '#revenue-heading' ? [heading] : []));

    assert.equal(anchorOf(asEl(heading), doc), '#revenue-heading');
    const target = readTarget(asEl(heading), win);
    assert.ok(target !== null);
    assert.equal(target.el, asEl(heading));
    assert.equal(target.anchor, '#revenue-heading');
    assert.equal(target.kind, 'Heading');
    assert.equal(target.name, 'Revenue');
  });

  it('rejects a CSS.escape NUL->U+FFFD collision and falls back to a working path', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const decoy = new MockElement('p', { id: 'a\uFFFDb' }, 'Decoy');
    const clicked = new MockElement('p', { id: 'a\0b' }, 'Target');
    root.append(decoy, clicked);
    const { doc, win } = createMockEnv(root, (selector) => {
      if (selector === '#a\uFFFDb') return [decoy];
      return resolveSimplePath(root, selector);
    });

    assert.equal(anchorOf(asEl(clicked), doc), `#${ROOT_ID} > p:nth-of-type(2)`);
    const target = readTarget(asEl(clicked), win);
    assert.ok(target !== null);
    assert.equal(target.el, asEl(clicked));
    assert.equal(target.anchor, `#${ROOT_ID} > p:nth-of-type(2)`);
  });

  it('returns null on a CSS.escape collision when the fallback path also fails', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const decoy = new MockElement('p', { id: 'a\uFFFDb' }, 'Decoy');
    const clicked = new MockElement('p', { id: 'a\0b' }, 'Target');
    root.append(decoy, clicked);
    const { win } = createMockEnv(root, (selector) => (selector === '#a\uFFFDb' ? [decoy] : [decoy]));

    assert.equal(readTarget(asEl(clicked), win), null);
  });

  it('does not throw when querySelectorAll throws SyntaxError on uniqueId', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const section = new MockElement('section', { id: 'bad-id' });
    root.append(section);
    const { doc, win } = createMockEnv(root, (selector) => {
      if (selector === '#bad-id') throw new SyntaxError('invalid selector');
      return resolveSimplePath(root, selector);
    });

    assert.equal(anchorOf(asEl(section), doc), `#${ROOT_ID} > section:nth-of-type(1)`);
    const target = readTarget(asEl(section), win);
    assert.ok(target !== null);
    assert.equal(target.el, asEl(section));
    assert.equal(target.anchor, `#${ROOT_ID} > section:nth-of-type(1)`);
  });

  it('does not throw when querySelectorAll throws SyntaxError on data-source', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const value = new MockElement('span', { 'data-source': 'sales', 'data-field': 'total' }, '42');
    root.append(value);
    const { doc, win } = createMockEnv(root, (selector) => {
      if (selector.includes('[data-source=')) throw new SyntaxError('invalid attribute selector');
      return resolveSimplePath(root, selector);
    });

    assert.equal(anchorOf(asEl(value), doc), `#${ROOT_ID} > span:nth-of-type(1)`);
    const target = readTarget(asEl(value), win);
    assert.ok(target !== null);
    assert.equal(target.el, asEl(value));
    assert.equal(target.anchor, `#${ROOT_ID} > span:nth-of-type(1)`);
  });

  it('returns null when a non-root final anchor resolves to a different node, multiple nodes, or throws', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const other = new MockElement('p', {}, 'Other');
    const clicked = new MockElement('p', {}, 'Target');
    root.append(other, clicked);
    const expectedPath = `#${ROOT_ID} > p:nth-of-type(2)`;

    const wrongNodeEnv = createMockEnv(root, (selector) => (selector === expectedPath ? [other] : []));
    assert.equal(readTarget(asEl(clicked), wrongNodeEnv.win), null);

    const multiNodeEnv = createMockEnv(root, (selector) => (selector === expectedPath ? [other, clicked] : []));
    assert.equal(readTarget(asEl(clicked), multiNodeEnv.win), null);

    const throwingEnv = createMockEnv(root, () => {
      throw new SyntaxError('bad selector');
    });
    assert.equal(readTarget(asEl(clicked), throwingEnv.win), null);
  });

  it('preserves the whole #dash-root element and returns #dash-root', () => {
    const root = new MockElement('div', { id: ROOT_ID });
    const { doc, win } = createMockEnv(root, () => []);

    assert.equal(anchorOf(asEl(root), doc), `#${ROOT_ID}`);
    const target = readTarget(asEl(root), win);
    assert.ok(target !== null);
    assert.equal(target.el, asEl(root));
    assert.equal(target.anchor, `#${ROOT_ID}`);
    assert.equal(target.kind, 'Page');
    assert.equal(target.name, '');
  });
});
