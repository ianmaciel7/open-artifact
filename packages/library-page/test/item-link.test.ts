/**
 * An artifact's or a folder's card and row as a real link (#240): what a click does, and what the page renders.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PAGE_MOVE_TYPE, dragOffersLink } from '../src/import-link.ts';
import { ItemLink, itemClick, type ItemLinkProps } from '../src/item-link.ts';

const click = (over: Partial<Parameters<typeof itemClick>[0]> = {}) => ({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over });

describe('a card or row: what a click does', () => {
  it('opens it in the page on a plain click, as before, link or not', () => {
    assert.equal(itemClick(click(), { link: true, select: true, busy: false }), 'open');
    assert.equal(itemClick(click(), { link: false, select: true, busy: false }), 'open');
    assert.equal(itemClick(click({ altKey: true }), { link: true, select: true, busy: false }), 'open');
  });

  it('keeps Ctrl, Cmd and Shift for selecting where the page selects', () => {
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey'] as const) {
      assert.equal(itemClick(click({ [key]: true }), { link: true, select: true, busy: false }), 'select');
      assert.equal(itemClick(click({ [key]: true }), { link: false, select: true, busy: false }), 'select');
    }
  });

  it("leaves a modified click to the browser on a link where the page does not select, and opens a button's", () => {
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey'] as const) {
      assert.equal(itemClick(click({ [key]: true }), { link: true, select: false, busy: false }), 'native');
      assert.equal(itemClick(click({ [key]: true }), { link: false, select: false, busy: false }), 'open');
    }
  });

  it("leaves any button but the main one to the browser: a middle click opens the link's own tab", () => {
    assert.equal(itemClick(click({ button: 1 }), { link: true, select: true, busy: false }), 'native');
    assert.equal(itemClick(click({ button: 1 }), { link: true, select: true, busy: true }), 'native');
  });

  it('does nothing in the page while another one opens', () => {
    assert.equal(itemClick(click(), { link: true, select: true, busy: true }), 'none');
    assert.equal(itemClick(click({ ctrlKey: true }), { link: true, select: true, busy: true }), 'none');
  });
});

describe('a card or row: what the page renders', () => {
  const noop = () => {};

  it('is a link to its own address when the host has one', () => {
    const html = renderToStaticMarkup(
      createElement(ItemLink, { href: '/a/art_1', className: 'oa-card', title: 'Deck', busy: false, disabled: false, onOpen: noop, 'data-type': 'slides' }, 'Deck'),
    );
    assert.match(html, /^<a /);
    assert.match(html, /href="\/a\/art_1"/);
    assert.match(html, /class="oa-card"/);
    assert.match(html, /data-type="slides"/);
    assert.doesNotMatch(html, /target=/, 'a plain click stays in this tab');
    assert.doesNotMatch(html, /aria-disabled/);
  });

  it('says it cannot be used while another one opens, as a link has no disabled', () => {
    const html = renderToStaticMarkup(createElement(ItemLink, { href: '/a/art_1', className: 'oa-row', busy: true, disabled: true, onOpen: noop }, 'Deck'));
    assert.match(html, /aria-disabled="true"/);
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /href="\/a\/art_1"/, 'a middle click still opens it in a new tab');
  });

  it('stays a button where there is no address (inside an app that frames the page)', () => {
    const html = renderToStaticMarkup(createElement(ItemLink, { href: null, className: 'oa-card', busy: false, disabled: true, onOpen: noop, 'aria-label': 'Folder Research' }, 'Research'));
    assert.match(html, /^<button /);
    assert.match(html, /type="button"/);
    assert.match(html, / disabled=""/);
    assert.match(html, /aria-label="Folder Research"/);
    assert.doesNotMatch(html, /href=/);
  });
});

describe('a card or row: its handlers', () => {
  type Handlers = { onClick(event: unknown): void; onKeyDown?(event: unknown): void; onDragStart?(event: unknown): void };
  const made = (over: Partial<ItemLinkProps> = {}) => {
    const said: string[] = [];
    const props: ItemLinkProps = { href: '/a/art_1', className: 'oa-card', disabled: false, onOpen: () => said.push('open'), onSelect: () => said.push('select'), ...over };
    return { said, element: ItemLink(props) as { type: string; props: Handlers } };
  };
  const mouse = (over: Record<string, unknown> = {}) => {
    const event = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, prevented: false, preventDefault() { event.prevented = true; }, ...over };
    return event;
  };

  it('opens in the page on a plain click, and the browser does not follow the link', () => {
    const { said, element } = made();
    const event = mouse();
    element.props.onClick(event);
    assert.deepEqual(said, ['open']);
    assert.equal(event.prevented, true);
  });

  it('selects with Ctrl, and the browser does not open a tab for it', () => {
    const { said, element } = made();
    const event = mouse({ ctrlKey: true });
    element.props.onClick(event);
    assert.deepEqual(said, ['select']);
    assert.equal(event.prevented, true);
  });

  it("lets the browser have a click it does not handle (Cmd without the page's selection)", () => {
    const { said, element } = made({ onSelect: undefined });
    const event = mouse({ metaKey: true });
    element.props.onClick(event);
    assert.deepEqual(said, []);
    assert.equal(event.prevented, false);
  });

  it('opens on Space as the button did; Enter is the link\'s own click', () => {
    const { said, element } = made();
    const space = { key: ' ', ctrlKey: false, metaKey: false, altKey: false, prevented: false, preventDefault() { space.prevented = true; } };
    element.props.onKeyDown!(space);
    assert.deepEqual(said, ['open']);
    assert.equal(space.prevented, true);
    const enter = { key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, prevented: false, preventDefault() { enter.prevented = true; } };
    element.props.onKeyDown!(enter);
    assert.equal(enter.prevented, false);
    assert.deepEqual(said, ['open']);
  });

  it('opens only once while Space is held, suppresses repeated defaults, and accepts a new press', () => {
    const { said, element } = made();
    const key = (repeat: boolean) => {
      const event = { key: ' ', ctrlKey: false, metaKey: false, altKey: false, repeat, prevented: false, preventDefault() { event.prevented = true; } };
      element.props.onKeyDown!(event);
      assert.equal(event.prevented, true);
    };
    key(false);
    key(true);
    key(true);
    assert.deepEqual(said, ['open']);
    key(false);
    assert.deepEqual(said, ['open', 'open']);
  });

  it('suppresses Space defaults but never opens a disabled link, including repeats', () => {
    const { said, element } = made({ disabled: true });
    for (const repeat of [false, true, true]) {
      const event = { key: ' ', ctrlKey: false, metaKey: false, altKey: false, repeat, prevented: false, preventDefault() { event.prevented = true; } };
      element.props.onKeyDown!(event);
      assert.equal(event.prevented, true);
    }
    assert.deepEqual(said, []);
  });

  it('does not open on Space while one is opening', () => {
    const { said, element } = made({ disabled: true });
    element.props.onKeyDown!({ key: ' ', ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} });
    element.props.onClick(mouse());
    assert.deepEqual(said, []);
  });

  it("marks the browser's drag of the link as the page's own, so the page does not offer to import it", () => {
    const { element } = made();
    const types = ['text/uri-list', 'text/plain'];
    const dataTransfer = { setData(type: string) { if (!types.includes(type)) types.push(type); } };
    assert.equal(dragOffersLink(types), true);
    element.props.onDragStart!({ dataTransfer });
    assert.ok(types.includes(PAGE_MOVE_TYPE));
    assert.equal(dragOffersLink(types), false);
  });
});
