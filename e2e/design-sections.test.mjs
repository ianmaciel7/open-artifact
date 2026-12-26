import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { createTypeServer } from '../packages/type-server/src/server.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { buttonNamed, clickOn, middleOf } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { copyFixture, repoRoot, tmpDir } from './lib/target.mjs';

it('Design sections render on their own page without intercepting artboards', { timeout: 90000, skip: !findChrome() }, async () => {
  const root = tmpDir('design-sections');
  copyFixture('design', root);
  const file = path.join(root, 'project/canvas.json');
  const canvas = JSON.parse(fs.readFileSync(file, 'utf8'));
  canvas.pages = [{ id: 'first', name: 'First page' }, { id: 'second', name: 'Second page' }];
  canvas.sections = { v: 1, items: {
    'section-one': { title: 'First section', x: -40, y: -40, w: 960, h: 650, page: 'first' },
    'section-two': { title: 'Second section', x: 0, y: 0, w: 260, h: 180, page: 'second' },
  } };
  canvas.boards['Main.dc.html'].section = 'section-one';
  fs.writeFileSync(file, JSON.stringify(canvas));
  const server = createTypeServer({ assetsDir: path.join(repoRoot, 'dist/server'), idleMs: 0, secret: 'sections-test', lanAddresses: () => [] });
  await server.listen();
  const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const opened = await server.open({ root, type: 'design' });
    const first = '[data-design-section="section-one"]';
    for (const dom of [false, true]) {
      const url = new URL(opened.url);
      if (dom) url.searchParams.set('open_artifacts_engine', 'off');
      url.hash = 'page=first';
      const page = await browser.load(String(url), { ready: '!!document.querySelector("[data-canvas-surface]")' });
      try {
        assert.ok(await page.waitFor(`!!document.querySelector('${first}')?.querySelector('path[d]')`), 'First section frame is rendered');
        assert.ok(await page.waitFor(`document.querySelector('${first}')?.textContent === "First section"`));
        const look = async () => (await page.evaluateAll(`(() => {
          const frame = document.querySelector('${first}');
          if (!frame) return null;
          const paint = getComputedStyle(frame.querySelector('path'));
          return { pointer: getComputedStyle(frame).pointerEvents, stroke: paint.strokeWidth, fill: paint.fill,
            other: !!document.querySelector('[data-design-section="section-two"]'),
            engine: !!document.querySelector('[data-canvas-engine]') };
        })()`)).find(Boolean);
        await page.evaluateAll(`if (document.querySelector('${first}')) document.documentElement.dataset.theme = 'light'`);
        const light = await look();
        assert.equal(light.pointer, 'none');
        assert.equal(light.stroke, '1.25px');
        assert.equal(light.other, false);
        if (dom) assert.equal(light.engine, false);
        await page.evaluateAll(`if (document.querySelector('${first}')) document.documentElement.dataset.theme = 'dark'`);
        assert.notEqual((await look()).fill, light.fill);
        assert.deepEqual(page.problems, []);
      } finally { await page.close(); }
      url.hash = 'page=second';
      const other = await browser.load(String(url), { ready: '!!document.querySelector("[data-canvas-surface]")' });
      try {
        assert.ok(await other.waitFor(`document.querySelector('[data-design-section="section-two"]')?.textContent === 'Second section'`, 8000));
        assert.ok(!(await other.evaluateAll(`!!document.querySelector('${first}')`)).includes(true));
        assert.deepEqual(other.problems, []);
        if (dom) {
          const menu = '[role="menuitem"]';
          const name = 'Create section';
          const item = `[...document.querySelectorAll('${menu}')].find(n => n.textContent.trim() === "${name}")`;
          await other.evaluateAll(`(() => {
            const canvas = document.querySelector('[data-canvas-surface]');
            if (!canvas) return;
            const r = canvas.getBoundingClientRect();
            canvas.focus();
            canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
              button: 2, clientX: r.left + 25, clientY: r.top + 120 }));
          })()`);
          assert.ok(await other.waitFor(`!!(${item})`, 5000));
          await other.evaluateAll(`(${item})?.click()`);
          const added = '[data-design-section^="section-"]:not([data-design-section="section-two"])';
          assert.ok(await other.waitFor(`document.querySelector('${added}')?.textContent === "Section 1"`, 5000));
          await other.evaluateAll(`document.querySelector('[data-canvas-surface]')?.focus()`);
          await other.press('z', { ctrl: true });
          assert.ok(await other.waitFor(`!!document.querySelector('[data-design-section="section-two"]') && !document.querySelector('${added}')`, 5000));
        }
      } finally { await other.close(); }
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sections, canvas.sections, 'Viewing does not rewrite saved sections');
    const index = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const url = new URL('index.html', opened.url);
    url.searchParams.set('open_artifacts_engine', 'off');
    const pages = `document.querySelector('button[aria-label^="Pages:"]')`;
    const edit = await browser.load(String(url), { ready: pages });
    try {
      await clickOn(edit, pages);
      await clickOn(edit, buttonNamed('Actions for First page'));
      await clickOn(edit, buttonNamed('Delete'));
      const dialog = `[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Delete')`;
      assert.ok(await edit.waitFor(`!!(${dialog}) && document.querySelector('[role=dialog]')?.textContent.includes('sections')`));
      await edit.evaluate(`(${dialog}).click()`);
      assert.ok(await until(() => !index().pages.some(item => item.id === 'first') &&
        !index().sections.items['section-one'] && !index().boards['Main.dc.html'], 10000));
      assert.ok(index().sections.items['section-two']);
      await edit.evaluate(`document.querySelector('[data-canvas-surface]')?.focus()`);
      await edit.press('z', { ctrl: true });
      assert.ok(await until(() => index().pages.some(item => item.id === 'first') &&
        Boolean(index().sections.items['section-one']) && index().boards['Main.dc.html']?.section === 'section-one', 10000));
      await clickOn(edit, pages);
      await clickOn(edit, buttonNamed('First page'));
      assert.ok(await edit.waitFor(`!!document.querySelector('${first}')`));
      const openSections = async () => {
        await edit.evaluate(`(() => {
          const canvas = document.querySelector('[data-canvas-surface]');
          const r = canvas.getBoundingClientRect();
          canvas.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
            button: 2, clientX: r.left + 25, clientY: r.top + 120 }));
        })()`);
        const manage = `[...document.querySelectorAll('[role="menuitem"]')].find(n => n.textContent.trim() === 'Manage sections…')`;
        await clickOn(edit, manage);
        assert.ok(await edit.waitFor(`!!document.querySelector('[role=dialog] select')`));
        assert.deepEqual(await edit.evaluate(`[...document.querySelectorAll('[role=dialog] option')].map(x => x.value)`), ['section-one']);
      };
      const boardBefore = index().boards['Main.dc.html'];
      await openSections();
      const change = async (selector, value) => edit.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify('[role=dialog] ' + selector)});
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await change('input[maxlength]', 'Renamed section');
      await change('input[type=number]:nth-of-type(1)', '42');
      await change('label:nth-child(3) input[type=number]', '10');
      await clickOn(edit, buttonNamed('Save'));
      assert.ok(await edit.waitFor(`!!document.querySelector('[role=dialog] [role=alert]')`));
      assert.equal(index().sections.items['section-one'].title, 'First section');
      await change('label:nth-child(3) input[type=number]', '700');
      await clickOn(edit, buttonNamed('Save'));
      assert.ok(await until(() => index().sections.items['section-one'].title === 'Renamed section' &&
        index().sections.items['section-one'].w === 700 && index().boards['Main.dc.html'].x === boardBefore.x + 82, 10000));
      const undo = async () => {
        await edit.evaluate(`document.querySelector('[data-canvas-surface]')?.focus()`);
        await edit.press('z', { ctrl: true });
      };
      await undo();
      assert.ok(await until(() => index().sections.items['section-one'].title === 'First section' &&
        index().boards['Main.dc.html'].x === boardBefore.x, 10000));
      await openSections();
      await clickOn(edit, buttonNamed('Delete section…'));
      await clickOn(edit, buttonNamed('Delete section'));
      assert.ok(await until(() => !index().sections.items['section-one'] &&
        index().boards['Main.dc.html'] && !index().boards['Main.dc.html'].section, 10000));
      await undo();
      assert.ok(await until(() => index().boards['Main.dc.html']?.section === 'section-one', 10000));
      const handle = `document.querySelector('[data-section-handle="section-one"]')`;
      const center = await middleOf(edit, handle);
      assert.ok(center, 'Section title has a pointer handle');
      await edit.dragMouse([center.x, center.y], [center.x + 40, center.y + 24]);
      assert.ok(await until(() => index().sections.items['section-one'].x > -40 && index().boards['Main.dc.html'].x > boardBefore.x, 10000));
      assert.notEqual(index().sections.items['section-one'].y, -40);
      assert.equal(index().sections.items['section-one'].x + 40, index().boards['Main.dc.html'].x - boardBefore.x);
      assert.ok(!(await edit.evaluate(`!!document.querySelector('[role=dialog]')`)), 'Dragging does not open the dialog');
      await undo();
      assert.ok(await until(() => index().sections.items['section-one'].x === -40 &&
        index().boards['Main.dc.html'].x === boardBefore.x, 10000));
      const titleInput = '[data-section-title-input="section-one"]';
      await clickOn(edit, handle);
      assert.ok(await edit.evaluate(`(${handle}).getAttribute('aria-pressed') === 'true' && !document.querySelector('[role=dialog]')`));
      const selectedFrame = '[data-selected-section-frame="section-one"]';
      assert.ok(await edit.waitFor(`!!document.querySelector('${selectedFrame}')`));
      assert.deepEqual(await edit.evaluate(`(() => {
        const outline = document.querySelector('${selectedFrame}');
        const frame = document.querySelector('${first}');
        const a = outline.getBoundingClientRect(), b = frame.getBoundingClientRect();
        const style = getComputedStyle(outline);
        return [style.pointerEvents, style.backgroundColor, style.borderRadius, style.boxShadow.endsWith('0px 0px 0px 1.5px'),
          Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1];
      })()`), ['none', 'rgba(0, 0, 0, 0)', '2px', true, true]);
      assert.deepEqual(index().boards['Main.dc.html'], boardBefore);
      await edit.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
      assert.ok(await edit.waitFor(`!document.querySelector('${selectedFrame}')`));
      await clickOn(edit, handle);
      await edit.press('Enter');
      assert.ok(await edit.waitFor(`document.activeElement === document.querySelector('${titleInput}')`));
      await edit.evaluate(`document.querySelector('${titleInput}').value = 'Canceled title'`);
      await edit.press('Escape');
      assert.ok(await edit.waitFor(`!document.querySelector('${titleInput}')`));
      assert.equal(index().sections.items['section-one'].title, 'First section');
      await edit.evaluate(`(${handle}).focus()`);
      await edit.press('Enter');
      assert.ok(await edit.waitFor(`document.activeElement === document.querySelector('${titleInput}')`));
      await edit.evaluate(`document.querySelector('${titleInput}').value = 'Inline title'`);
      await edit.press('Enter');
      assert.ok(await until(() => index().sections.items['section-one'].title === 'Inline title', 10000));
      assert.deepEqual(index().boards['Main.dc.html'], boardBefore);
      await undo();
      assert.ok(await until(() => index().sections.items['section-one'].title === 'First section', 10000));
      const corner = `document.querySelector('[data-section-handle="section-one"][data-section-resize]')`;
      const cornerCenter = await middleOf(edit, corner);
      assert.ok(cornerCenter, 'A free corner exposes a resize handle');
      await edit.dragMouse([cornerCenter.x, cornerCenter.y], [cornerCenter.x - 25, cornerCenter.y - 20]);
      assert.ok(await until(() => index().sections.items['section-one'].w < 960 && index().sections.items['section-one'].h < 650, 10000));
      assert.equal(index().sections.items['section-one'].x, -40);
      assert.deepEqual(index().boards['Main.dc.html'], boardBefore, 'Resize does not move or scale members');
      await undo();
      assert.ok(await until(() => index().sections.items['section-one'].w === 960 && index().sections.items['section-one'].h === 650, 10000));
      const artboardTitle = `document.querySelector('[data-board-title="Main.dc.html"]')`;
      const boardMenu = async () => {
        const center = await middleOf(edit, artboardTitle);
        assert.ok(center, 'Artboard title can open its native context menu');
        await edit.rightClick(center.x, center.y);
      };
      await boardMenu();
      await clickOn(edit, buttonNamed('Remove from section'));
      assert.ok(await until(() => !index().boards['Main.dc.html'].section, 10000));
      const detached = index().boards['Main.dc.html'];
      await boardMenu();
      await clickOn(edit, buttonNamed('Add to section…'));
      const sectionSelect = `document.querySelector('[role=dialog] select')`;
      assert.ok(await edit.waitFor(`!!(${sectionSelect})`));
      assert.deepEqual(await edit.evaluate(`[...(${sectionSelect}).options].map(o => o.value)`), ['', 'section-one']);
      await edit.evaluate(`(${sectionSelect}).focus()`);
      await edit.press('ArrowDown');
      await clickOn(edit, buttonNamed('Add'));
      assert.ok(await until(() => index().boards['Main.dc.html']?.section === 'section-one', 10000));
      assert.deepEqual(index().boards['Main.dc.html'], { ...detached, section: 'section-one' });
      await undo();
      assert.ok(await until(() => !index().boards['Main.dc.html'].section, 10000));
      await undo();
      assert.ok(await until(() => index().boards['Main.dc.html']?.section === 'section-one', 10000));

      await edit.evaluate(`document.querySelector('[data-canvas-surface]')?.focus()`);
      await edit.press('z', { ctrl: true, shift: true });
      assert.ok(await until(() => !index().boards['Main.dc.html'].section, 10000), 'Redo reapplies detachment');
      await undo();
      assert.ok(await until(() => index().boards['Main.dc.html']?.section === 'section-one', 10000));
      const saved = index();
      const reopened = await browser.load(String(url), { ready: pages });
      try {
        assert.ok(await reopened.waitFor(`document.querySelector('${first}')?.textContent === "First section"`));
        assert.deepEqual(index().sections, saved.sections, 'Reopening preserves section geometry and title');
        assert.equal(index().boards['Main.dc.html'].section, 'section-one', 'Reopening preserves membership');
        assert.deepEqual(reopened.problems, []);
      } finally { await reopened.close(); }

      assert.deepEqual(edit.problems, []);
    } finally { await edit.close(); }

  } finally {
    await browser.close();
    await server.stop();
  }
});

it('Design inline section rename leaves the adjacent artboard clickable', { timeout: 60000, skip: !findChrome() }, async () => {
  const root = tmpDir('section-clearance');
  copyFixture('design', root);
  const file = path.join(root, 'project/canvas.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const canvas = read();
  // The short title fits in the gutter at both scales, but a 160px input would reach the board.
  canvas.boards['Main.dc.html'] = { x: 0, y: 0, w: 400, h: 360 };
  canvas.sections = { v: 1, items: {
    near: { title: 'A', x: -120, y: 160, w: 400, h: 160 },
    far: { title: 'B', x: -120, y: -40, w: 400, h: 120 },
  } };
  fs.writeFileSync(file, JSON.stringify(canvas));
  const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  const server = createTypeServer({ assetsDir: path.join(repoRoot, 'dist/server'), idleMs: 0, secret: 'section-clearance', lanAddresses: () => [] });
  try {
    await server.listen();
    const opened = await server.open({ root, type: 'design' });
    const url = new URL('index.html', opened.url);
    url.searchParams.set('open_artifacts_engine', 'off');
    const board = `document.querySelector('div[data-board="Main.dc.html"]')`;
    const page = await browser.load(String(url), { ready: board });
    try {
      const start = async id => {
        const handle = `document.querySelector('[data-section-handle="${id}"]:not([data-section-resize])')`;
        const input = `document.querySelector('[data-section-title-input="${id}"]')`;
        await clickOn(page, handle);
        await page.press('Enter');
        assert.ok(await page.waitFor(`document.activeElement === ${input}`));
        return input;
      };
      for (const zoom of [1, 0.5]) {
        await clickOn(page, `document.querySelector('button[aria-label^="Zoom "]')`);
        await clickOn(page, `[...document.querySelectorAll('[role^="menuitem"]')].find(el => el.textContent.trim().startsWith('${zoom * 100}%'))`);
        assert.ok(await page.waitFor(`Math.abs(${board}.getBoundingClientRect().width - ${400 * zoom}) < 1`));
        const far = await start('far');
        assert.equal(await page.evaluate(`${far}.getBoundingClientRect().width`), 160);
        await page.type('Discard');
        await page.press('Escape');
        assert.ok(await page.waitFor(`!${far}`));

        const near = await start('near');
        await page.type('New');
        const { y } = await middleOf(page, near);
        const x = await page.evaluate(`${board}.getBoundingClientRect().left + 12`);
        const hit = await page.evaluate(`document.elementFromPoint(${x}, ${y})?.closest('[data-board]')?.dataset.board`);
        await page.click(x, y);
        assert.equal(hit, 'Main.dc.html', `artboard hit during rename at zoom ${zoom}`);
        assert.ok(await page.waitFor(`!${near}`));
        assert.ok(await until(() => read().sections.items.near.title === 'New', 10000));
        assert.equal(read().sections.items.far.title, 'B', 'Escape discarded the distant edit');
        await page.evaluate(`document.querySelector('[data-canvas-surface]').focus()`);
        await page.press('z', { ctrl: true });
        assert.ok(await until(() => read().sections.items.near.title === 'A', 10000), 'one undo restores the title');
        assert.deepEqual(read().boards, canvas.boards);
      }
      assert.deepEqual(page.problems, []);
    } finally { await page.close(); }
  } finally {
    await browser.close();
    await server.stop();
  }
});
