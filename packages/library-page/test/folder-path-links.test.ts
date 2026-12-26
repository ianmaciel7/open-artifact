/**
 * FolderPath ancestor breadcrumbs as real links (#545, parent #240): `ItemLink` forwards `data-move-to`, root stays a
 * button, visible ancestors use `ItemLink` without `onSelect`, and `a.oa-crumb-link` matches button styling.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FolderCrumb, type FolderCrumbProps } from '../src/folder-crumb.ts';
import { PAGE_MOVE_TYPE, dragOffersLink } from '../src/import-link.ts';
import { ItemLink, type ItemLinkProps } from '../src/item-link.ts';
import { PAGE_CSS } from '../src/styles.ts';

const mouse = (over: Record<string, unknown> = {}) => {
  const event = {
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
    ...over,
  };
  return event;
};

type Handlers = {
  onClick?(event: unknown): void;
  onKeyDown?(event: unknown): void;
  onDragStart?(event: unknown): void;
};

type CrumbElement = {
  type: unknown;
  props: ItemLinkProps & Handlers;
};

type DomElement = {
  type: string;
  props: Handlers;
};

describe('ItemLink data-move-to forwarding', () => {
  const noop = () => {};

  it('forwards data-move-to on the <a> branch', () => {
    const html = renderToStaticMarkup(
      createElement(ItemLink, {
        href: '/#folder/fld_1',
        className: 'oa-crumb-link',
        'data-move-to': 'fld_1',
        disabled: false,
        onOpen: noop,
      }, 'Design'),
    );
    assert.match(html, /^<a /);
    assert.match(html, /href="\/#folder\/fld_1"/);
    assert.match(html, /data-move-to="fld_1"/);
  });

  it('forwards data-move-to on the <button> branch, including empty string', () => {
    const folderHtml = renderToStaticMarkup(
      createElement(ItemLink, {
        href: null,
        className: 'oa-crumb-link',
        'data-move-to': 'fld_1',
        disabled: false,
        onOpen: noop,
      }, 'Design'),
    );
    assert.match(folderHtml, /^<button /);
    assert.match(folderHtml, /data-move-to="fld_1"/);

    const rootHtml = renderToStaticMarkup(
      createElement(ItemLink, {
        href: null,
        className: 'oa-crumb-link',
        'data-move-to': '',
        disabled: false,
        onOpen: noop,
      }, 'Artifacts'),
    );
    assert.match(rootHtml, /^<button /);
    assert.match(rootHtml, /data-move-to=""/);
  });

  it('omits data-move-to when not supplied', () => {
    const linkHtml = renderToStaticMarkup(
      createElement(ItemLink, { href: '/a/art_1', className: 'oa-card', disabled: false, onOpen: noop }, 'Deck'),
    );
    const buttonHtml = renderToStaticMarkup(
      createElement(ItemLink, { href: null, className: 'oa-card', disabled: false, onOpen: noop }, 'Deck'),
    );
    assert.doesNotMatch(linkHtml, /data-move-to/);
    assert.doesNotMatch(buttonHtml, /data-move-to/);
  });
});

describe('FolderCrumb', () => {
  const renderCrumb = (over: Partial<FolderCrumbProps> = {}) => {
    const went: Array<string | null> = [];
    const props: FolderCrumbProps = {
      id: 'fld_parent',
      label: 'Design',
      href: '/#folder/fld_parent',
      onGo: (id) => went.push(id),
      ...over,
    };
    const element = FolderCrumb(props) as CrumbElement;
    return { went, element, html: renderToStaticMarkup(createElement(FolderCrumb, props)) };
  };

  it('keeps the root crumb as a button even if an href is passed', () => {
    const { went, element, html } = renderCrumb({ id: null, label: 'Artifacts', href: '/#library' });
    assert.equal(element.type, 'button');
    assert.match(html, /^<button /);
    assert.match(html, /type="button"/);
    assert.match(html, /class="oa-crumb-link"/);
    assert.match(html, /data-move-to=""/);
    assert.doesNotMatch(html, /href=/);
    element.props.onClick!(mouse());
    assert.deepEqual(went, [null]);
  });

  it('renders a visible ancestor through ItemLink without onSelect and with a canonical href', () => {
    const { went, element, html } = renderCrumb();
    assert.equal(element.type, ItemLink);
    assert.equal(element.props.href, '/#folder/fld_parent');
    assert.equal(element.props.className, 'oa-crumb-link');
    assert.equal(element.props['data-move-to'], 'fld_parent');
    assert.equal(element.props.disabled, false);
    assert.equal(element.props.onSelect, undefined);

    assert.match(html, /^<a /);
    assert.match(html, /class="oa-crumb-link"/);
    assert.match(html, /data-move-to="fld_parent"/);
    assert.match(html, /href="\/#folder\/fld_parent"/);
    assert.doesNotMatch(html, /target=/);
    assert.doesNotMatch(html, /aria-disabled/);

    const linkEl = ItemLink(element.props) as DomElement;
    const plain = mouse();
    linkEl.props.onClick!(plain);
    assert.deepEqual(went, ['fld_parent']);
    assert.equal(plain.prevented, true);

    for (const key of ['ctrlKey', 'metaKey', 'shiftKey'] as const) {
      const mod = mouse({ [key]: true });
      linkEl.props.onClick!(mod);
      assert.equal(mod.prevented, false, `${key} click must stay native`);
    }
    const middle = mouse({ button: 1 });
    linkEl.props.onClick!(middle);
    assert.equal(middle.prevented, false, 'middle click must stay native');
    assert.deepEqual(went, ['fld_parent']);

    const space = { key: ' ', ctrlKey: false, metaKey: false, altKey: false, repeat: false, prevented: false, preventDefault() { space.prevented = true; } };
    linkEl.props.onKeyDown!(space);
    assert.equal(space.prevented, true);
    assert.deepEqual(went, ['fld_parent', 'fld_parent']);

    const repeat = { key: ' ', ctrlKey: false, metaKey: false, altKey: false, repeat: true, prevented: false, preventDefault() { repeat.prevented = true; } };
    linkEl.props.onKeyDown!(repeat);
    assert.equal(repeat.prevented, true);
    assert.deepEqual(went, ['fld_parent', 'fld_parent']);

    const enter = { key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, prevented: false, preventDefault() { enter.prevented = true; } };
    linkEl.props.onKeyDown!(enter);
    assert.equal(enter.prevented, false);

    const types = ['text/uri-list', 'text/plain'];
    const dataTransfer = { setData(type: string) { if (!types.includes(type)) types.push(type); } };
    assert.equal(dragOffersLink(types), true);
    linkEl.props.onDragStart!({ dataTransfer });
    assert.ok(types.includes(PAGE_MOVE_TYPE));
    assert.equal(dragOffersLink(types), false);
  });

  it('keeps an ancestor as a button when href is null or omitted', () => {
    for (const href of [null, undefined]) {
      const { went, element, html } = renderCrumb({ href });
      assert.equal(element.type, ItemLink);
      assert.equal(element.props.href, null);
      assert.match(html, /^<button /);
      assert.match(html, /class="oa-crumb-link"/);
      assert.match(html, /data-move-to="fld_parent"/);
      assert.doesNotMatch(html, /href=/);

      const btnEl = ItemLink(element.props) as DomElement;
      const plain = mouse();
      btnEl.props.onClick!(plain);
      assert.equal(plain.prevented, true);
      const ctrl = mouse({ ctrlKey: true });
      btnEl.props.onClick!(ctrl);
      assert.equal(ctrl.prevented, true);
      assert.deepEqual(went, ['fld_parent', 'fld_parent']);
    }
  });
});

describe('oa-crumb-link anchor CSS', () => {
  it('matches button box-sizing and removes anchor underline', () => {
    assert.match(PAGE_CSS, /a\.oa-crumb-link\{[^}]*box-sizing:border-box/);
    assert.match(PAGE_CSS, /a\.oa-crumb-link\{[^}]*text-decoration:none/);
  });
});
