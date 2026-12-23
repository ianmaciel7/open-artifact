// End-to-end tests of the installed Motion type: CLI validation and write rules, live playback in Chrome,
// the toolbar on top or at the bottom, compact Properties / Theme inspector, panel toggle announcements, layer retouching (Esc in Text styles back to the
// picked row, a line whose words set their own weight) and SVG group hide parts, the text styles bar over a pressed word
// in full screen (folding when narrow), standalone HTML export after an
// editor rebuild, the reload ask when a rebuild took away a part not loaded yet, Export dialog Escape, stray file-drop
// guard, Read as text from the More menu (saved text, focus back to More), the
// screen reader scene section, read-only inline iframe (#view-inline), a clip's own sound, captions and a counting
// figure, video scenes trimmed, split, added and removed by hand, and a film in the current format whose scenes come
// on over the one before (stills in an entrance, the whole film played, and its standalone HTML), a point
// comment's pin dragged to another spot of the frame, and titles a person writes on a scene with Theme's Colors.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { buttonNamed, clickOn, textIn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

const TYPE = 'motion';
const T = { timeout: 90_000 };
const browserSkip = browserOff || !findChrome();

function skip() {
  const dir = typePath(TYPE);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return `${TYPE} is not in ${dir}`;
  const missing = ['scripts/cli.mjs', 'scripts/editors/motion/index.html'].filter((f) => !fs.existsSync(path.join(dir, f)));
  return missing.length ? `${TYPE} is not built (npm run build): no ${missing.join(', ')}` : false;
}

const docPath = (root, doc) => path.join(root, 'db', `${doc}.json`);
const readDoc = (root, doc) => JSON.parse(fs.readFileSync(docPath(root, doc), 'utf8'));

function introSceneCode(extraShape = '') {
  return `kit.scene('intro', {
  init(kit) {
    const wrap = kit.h(
      '<div class="wrap">' +
      '<h1 class="headline">Hello motion</h1>' +
      '<svg class="art" viewBox="0 0 240 160" width="240" height="160">' +
      '<rect x="0" y="0" width="240" height="160" fill="none" stroke="#6b7280" stroke-width="2"/>' +
      '<g class="badge">' +
      '<rect x="10" y="10" width="100" height="60" rx="8" fill="#d98a3d"/>' +
      '<circle cx="160" cy="40" r="24" fill="#2b5f8c"/>' +
      '<polygon points="40,100 90,100 65,145" fill="#4f8a5b"/>' +
      '<line x1="120" y1="110" x2="220" y2="110" stroke="#1c2430" stroke-width="6"/>' +
      ${JSON.stringify(extraShape)} +
      '</g></svg>' +
      // Every word sets its own weight: the line's Weight and Bold are not offered.
      '<p class="tagline"><b>Bold</b> <b>words</b></p>' +
      '</div>'
    );
    kit.stage.append(wrap);
  },
  render() {},
});`;
}

// A line on only in the middle of a scene that starts seconds in: Read as text must look between its ends.
const OUTRO_SCENE = `kit.scene('outro', {
  init(kit) {
    kit.stage.append(kit.h('<div class="wrap"><h1 class="headline">See you soon</h1><p class="aside">Back next week</p></div>'));
    this.aside = kit.stage.querySelector('.aside');
  },
  render(t) {
    this.aside.style.opacity = t > 0.6 && t < 1.4 ? '1' : '0';
  },
});`;

const SCENES_JSON = {
  v: 1,
  stage: 'final',
  width: 1280,
  height: 720,
  fps: 30,
  background: '#f5efe6',
  fonts: { display: 'space-grotesk', sans: 'manrope' },
  palettes: [
    { name: 'Warm', colors: { bg: '#f5efe6', ink: '#1c2430', accent: '#d98a3d', muted: '#6b7280' } },
    { name: 'Cool', colors: { bg: '#eef3f8', ink: '#102033', accent: '#2b5f8c', muted: '#5a6b7c' } },
  ],
  scenes: [
    { id: 'intro', name: 'Intro', dur: 3, desc: 'Opening card with headline and badge.' },
    { id: 'outro', name: 'Outro', dur: 2, desc: 'Closing headline.' },
  ],
};

const BASE_CSS = `:root { --bg: #f5efe6; --ink: #1c2430; --accent: #d98a3d; --muted: #6b7280; }
.wrap { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; background: var(--bg); }
.headline { font-family: var(--font-display, sans-serif); font-size: 72px; color: var(--ink); margin: 0; align-self: stretch; text-align: center; }`;

describe(TYPE, { skip: skip() }, () => {
  let run, root, url, publicUrl, browser, page, editorAssets, downloads;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-home');
    editorAssets = path.join(dir, 'scripts', 'editors', TYPE, 'assets');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-film'), 'film');
    ({ url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Smoke film', '--json']));
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Smoke film', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(SCENES_JSON) } },
      { op: 'set', path: 'modules/base.css', data: { kind: 'css', text: BASE_CSS } },
      { op: 'set', path: 'modules/scene-intro.js', data: { kind: 'js', text: introSceneCode() } },
      { op: 'set', path: 'modules/scene-outro.js', data: { kind: 'js', text: OUTRO_SCENE } },
      { op: 'set', path: 'modules/score.js', data: { kind: 'js', text: `kit.score((S) => {
        S.program('keys', 'marimba');
        S.note('keys', 'C5', { t: 0, dur: 0.5, vel: 65 });
      });` } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    url = new URL('index.html', publicUrl).href;
    if (!browserSkip) {
      browser = await launch();
      page = await browser.load(url, { ready: `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')` });
    }
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('checks a valid film and refuses writing page-owned edit records', T, async () => {
    const checked = await run.run(['check', root, '--json']);
    assert.equal(checked.code, 0, checked.stdout + checked.stderr);
    assert.equal(checked.json.findings.filter((f) => f.level === 'error').length, 0);

    const refused = await run.run([
      'write-db',
      root,
      JSON.stringify([{ op: 'set', path: 'modules/retouched.json', data: { kind: 'json', text: '{"v":1,"layers":[]}' } }]),
    ]);
    assert.equal(refused.code, 1, refused.stdout);
    assert.ok(!fs.existsSync(docPath(root, 'modules/retouched.json')));
  });

  // 2026-11-26: the toolbar floats as two bars on top while they fit, and goes back to one bottom bar when not.
  // 2026-12-02: in film mode (the floating tools on) playback is the play row over the timeline; the actions stay on top.
  it('floats the action bar on top with the play row over the timeline, and joins them at the bottom when the page is narrow', { ...T, skip: browserSkip }, async () => {
    const bars = `JSON.stringify([...document.querySelectorAll('[data-video-transport]')].map((bar) => ({
      label: bar.getAttribute('aria-label'),
      top: Math.round(bar.getBoundingClientRect().top),
      panel: !!bar.querySelector('button[aria-label="Properties"]'),
      row: bar.hasAttribute('data-play-row'),
      font: getComputedStyle(bar).fontFamily,
      size: getComputedStyle(bar).fontSize,
    })))`;
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-video-transport]').length === 2`, 10_000), await page.evaluate(bars));
      const top = JSON.parse(await page.evaluate(bars));
      assert.deepEqual(top.map((bar) => bar.label), ['Actions', 'Playback']);
      for (const bar of top) assert.match(bar.font, /Inter.*Roboto/);
      assert.equal(top[0].size, top[1].size, 'both floating bars use the same chrome text size');
      assert.ok(top[0].top < 40, JSON.stringify(top));
      const timeline = await page.evaluate(`Math.round(document.querySelector('[data-video-timeline]').getBoundingClientRect().top)`);
      assert.ok(top[1].row && top[1].top > 300 && top[1].top < timeline, JSON.stringify({ top, timeline }));
      assert.deepEqual(top.map((bar) => bar.panel), [true, false]);
      assert.equal(await page.evaluate(`document.querySelectorAll('button[aria-label="Theme"]').length`), 0);

      // 2026-11-28: the bars hold what the original's do. Export, full screen, More and the panel toggle on top, no
      // shape menu and no Comments (the Shell's header has it). The play row: previous cut, play, next cut, then the
      // time; loop and zoom on the right.
      const controls = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[data-video-transport]')].map((bar) =>
        [...bar.querySelectorAll('button[aria-label], div[aria-hidden="true"].w-px')].map((el) => el.tagName === 'BUTTON' ? el.getAttribute('aria-label') : '|')))`));
      const [actions, playback] = controls;
      assert.deepEqual(playback.slice(0, 3).map((label) => (label === 'Pause' ? 'Play' : label)), ['Previous cut', 'Play', 'Next cut'], JSON.stringify(playback));
      assert.deepEqual(playback.slice(3).filter((label) => label !== 'Mute' && label !== 'Unmute'), ['Loop', 'Zoom out', 'Zoom in'], JSON.stringify(playback));
      assert.deepEqual(actions.slice(-4).map((label) => label.startsWith('Full screen') ? 'Full screen' : label), ['Export', 'Full screen', 'More', 'Properties'], JSON.stringify(actions));
      assert.ok(!actions.includes('Comments') && !actions.includes('Make it in another shape'), JSON.stringify(actions));
      assert.ok(await page.evaluate(`Boolean(document.querySelector('[data-edit-tools][role="toolbar"][aria-label="Editing tools"]'))`), 'the editing tools float under the stage');

      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 340, height: 800, deviceScaleFactor: 1, mobile: false });
      assert.ok(await page.waitFor(`document.querySelectorAll('[data-video-transport]').length === 1`, 10_000), await page.evaluate(bars));
      const [bottom] = JSON.parse(await page.evaluate(bars));
      assert.match(bottom.font, /Inter.*Roboto/);
      assert.equal(bottom.size, top[0].size, 'joining the bars keeps the text size');
      assert.ok(bottom.top > 400 && bottom.panel, JSON.stringify(bottom));
    } finally {
      await page.cdp('Emulation.clearDeviceMetricsOverride', {});
    }
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-video-transport]').length === 2`, 10_000), await page.evaluate(bars));
  });

  it('opens in compact inspector mode, announces Properties toggle, and switches palette under Theme', { ...T, skip: browserSkip }, async () => {
    assert.equal(await page.evaluate(`document.documentElement.hasAttribute('data-inspector-v1')`), true);

    await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel]')`, 10_000));
    assert.ok(
      await page.waitFor(
        `[...document.querySelectorAll('[role="status"][aria-live]')].some((el) => /Properties(?: and Theme)? opened/.test(el.textContent || ''))`,
        10_000,
      ),
    );

    // Wait for Theme tab to appear once palettes are probed, then pick an alternate palette radio.
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-video-panel] [role="tab"]')].some((t) => t.textContent?.trim() === 'Theme')`, 20_000));
    await page.evaluate(`[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((t) => t.textContent?.trim() === 'Theme').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] [role="radiogroup"] button[role="radio"][aria-checked="false"]')`, 20_000));
    await page.evaluate(`document.querySelector('[data-video-panel] [role="radiogroup"] button[role="radio"][aria-checked="false"]').click()`);

    assert.ok(await until(() => fs.existsSync(docPath(root, 'modules/recolored.json')), 15_000), 'recolored.json should be written');
    const recolored = JSON.parse(readDoc(root, 'modules/recolored.json').text);
    assert.ok(Array.isArray(recolored.colors) && recolored.colors.length >= 2, JSON.stringify(recolored));

    await page.evaluate(`document.querySelector('button[aria-label="Close panel"]').click()`);
    assert.ok(await page.waitFor(`!document.querySelector('[data-video-panel]')`, 10_000));
    assert.ok(
      await page.waitFor(
        `[...document.querySelectorAll('[role="status"][aria-live]')].some((el) => /Properties(?: and Theme)? closed/.test(el.textContent || ''))`,
        10_000,
      ),
    );
  });

  it('edits a text layer color and keeps a hidden SVG group hidden via parts across an in-place edit', { ...T, skip: browserSkip }, async () => {
    // Pause at scene 1 and open Properties.
    await page.evaluate(`(() => {
      const pause = document.querySelector('[data-video-transport] button[aria-label="Pause"]');
      if (pause) pause.click();
      const home = document.querySelector('[data-video-transport] button[aria-label="Back to start"]');
      if (home) home.click();
      if (!document.querySelector('[data-video-panel]')) document.querySelector('button[aria-label="Properties"]').click();
    })()`);
    // The panel toggle opens the tab used last (Theme, after the case above).
    const PROPERTIES_TAB = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((t) => t.textContent?.trim() === 'Properties')`;
    assert.ok(await page.waitFor(PROPERTIES_TAB, 10_000));
    await page.evaluate(`${PROPERTIES_TAB}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-layers-tree] [role="treeitem"]')`, 20_000));

    // Pick the Text layer and verify Text styles, Appearance and Animate sections appear.
    await page.evaluate(`[...document.querySelectorAll('[data-layers-tree] [role="treeitem"]')].find((r) => (r.getAttribute('aria-label') || '').includes('Hello motion')).click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] button[aria-label^="Text color:"]')`, 15_000));
    const headings = await page.evaluate(`[...document.querySelectorAll('[data-video-panel] [data-ui-section-head] button')].map((b) => b.textContent?.trim())`);
    assert.ok(headings.includes('Text styles'), JSON.stringify(headings));
    assert.ok(headings.includes('Animate'), JSON.stringify(headings));

    // Esc in a Text styles field puts the focus back on the picked layer's row and keeps the pick.
    const fontSizeField = `[data-video-panel] [data-ui-field] input[aria-label="Font size"]:not([type="range"])`;
    assert.ok(await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(fontSizeField)}))`, 10_000), 'Font size field');
    await page.evaluate(`document.querySelector(${JSON.stringify(fontSizeField)}).focus()`);
    assert.equal(await page.evaluate(`document.activeElement?.matches(${JSON.stringify(fontSizeField)}) === true`), true);
    await page.press('Escape');
    assert.ok(
      await page.waitFor(`document.activeElement?.matches('[data-layers-tree] [role="treeitem"][aria-selected="true"]') === true`, 5_000),
      'Esc in Text styles should focus the picked layer row',
    );
    assert.ok(await page.evaluate(`Boolean(document.querySelector('[data-video-panel] button[aria-label^="Text color:"]'))`), 'the pick should be kept');

    // A line whose words all set their own weight: Weight and Bold are a disabled stand-in that says why, its Reset is off.
    const pickRow = (words) => page.evaluate(`[...document.querySelectorAll('[data-layers-tree] [role="treeitem"]')].find((r) => (r.getAttribute('aria-label') || '').includes(${JSON.stringify(words)})).click()`);
    await pickRow('Bold words');
    const ownWeight = `[data-video-panel] [data-own-style][role="group"]`;
    assert.ok(await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(ownWeight)}))`, 15_000), 'own weight stand-in');
    const own = await page.evaluate(`(() => {
      const group = document.querySelector(${JSON.stringify(ownWeight)});
      const text = (id) => document.getElementById(id)?.textContent ?? '';
      return {
        name: text(group.getAttribute('aria-labelledby')),
        why: text(group.getAttribute('aria-describedby')),
        hidden: group.querySelector('[aria-hidden="true"]') !== null,
        bold: document.querySelector('[data-video-panel] button[aria-label="Bold"]') !== null,
        fontSize: document.querySelector('[data-video-panel] [data-ui-field] input[aria-label="Font size"]') !== null,
        resetWeight: document.querySelector('[data-video-panel] button[aria-label="Reset weight"]')?.disabled ?? null,
      };
    })()`);
    assert.equal(own.name, 'Weight, Bold', JSON.stringify(own));
    assert.match(own.why, /set this style themselves/, JSON.stringify(own));
    assert.equal(own.hidden, true, JSON.stringify(own));
    assert.equal(own.bold, false, JSON.stringify(own));
    // What the words do not set stays: the size is the line's.
    assert.equal(own.fontSize, true, JSON.stringify(own));
    assert.equal(own.resetWeight, true, JSON.stringify(own));
    await pickRow('Hello motion');
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] button[aria-label^="Text color:"]') && !document.querySelector(${JSON.stringify(ownWeight)})`, 15_000));

    // Change Text color via the ColorPicker hex field.
    await page.evaluate(`document.querySelector('[data-video-panel] button[aria-label^="Text color:"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] input[aria-label="Color value"]')`, 10_000));
    await page.evaluate(`(() => {
      const input = document.querySelector('[role="dialog"] input[aria-label="Color value"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '#2244aa');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    await page.press('Escape');

    assert.ok(
      await until(() => {
        if (!fs.existsSync(docPath(root, 'modules/retouched.json'))) return false;
        const rec = JSON.parse(readDoc(root, 'modules/retouched.json').text);
        return rec.layers.some((layer) => layer.ink?.v === '#2244aa');
      }, 15_000),
      'retouched.json should store ink #2244aa',
    );

    // Hide the SVG group (.badge) and confirm `parts` is saved.
    const hideSelector = `[data-layers-tree] [data-layer$="/g"] button[aria-label^="Hide "]`;
    assert.ok(
      await page.waitFor(`(() => {
        if (document.querySelector(${JSON.stringify(hideSelector)})) return true;
        for (const btn of document.querySelectorAll('[data-layers-tree] button[aria-label^="Expand "]')) btn.click();
        return Boolean(document.querySelector(${JSON.stringify(hideSelector)}));
      })()`, 10_000),
      'should find Hide button on SVG <g> layer',
    );
    await page.evaluate(`document.querySelector(${JSON.stringify(hideSelector)}).click()`);

    assert.ok(
      await until(() => {
        if (!fs.existsSync(docPath(root, 'modules/retouched.json'))) return false;
        const rec = JSON.parse(readDoc(root, 'modules/retouched.json').text);
        return rec.layers.some((layer) => layer.id.endsWith('/g') && layer.hidden?.v === 1 && typeof layer.parts === 'string');
      }, 15_000),
      'retouched.json should store hidden SVG group with parts',
    );

    // Edit the hidden <g> in place by adding a small shape: it must stay hidden via `parts`.
    const updated = await run.run([
      'write-db',
      root,
      JSON.stringify([{ op: 'set', path: 'modules/scene-intro.js', data: { kind: 'js', text: introSceneCode('<circle cx="200" cy="135" r="8" fill="#d98a3d"/>') } }]),
    ]);
    assert.equal(updated.code, 0, updated.stdout + updated.stderr);
    assert.ok(
      await page.waitFor(`(() => {
        for (const btn of document.querySelectorAll('[data-layers-tree] button[aria-label^="Expand "]')) btn.click();
        return document.querySelectorAll('[data-layers-tree] [data-layer$="/g"] button[aria-label^="Show "]').length > 0;
      })()`, 20_000),
    );
  });

  it('in full screen, a pressed word opens its line’s text styles on a bar over the words that folds when narrow', { ...T, skip: browserSkip }, async () => {
    const BAR = `document.querySelector('[data-video-text-bar]')`;
    const inBar = (label) => `${BAR}?.querySelector('[aria-label=${JSON.stringify(label)}]')`;
    const centre = async (expression) => page.evaluate(`(() => { const e = ${expression}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    // Where an element rests once the page has settled (full screen moves the picture as the page grows).
    const settled = async (expression) => {
      let last = null;
      for (let still = 0, tries = 0; still < 3 && tries < 50; tries++) {
        const now = await centre(expression);
        still = now !== null && last !== null && now[0] === last[0] && now[1] === last[1] ? still + 1 : 0;
        last = now;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return last;
    };
    // Paused at the start, with Properties open.
    await page.evaluate(`(() => {
      document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click();
      document.querySelector('[data-video-transport] button[aria-label="Back to start"]')?.click();
      if (!document.querySelector('[data-video-panel]')) document.querySelector('button[aria-label="Properties"]').click();
    })()`);
    const PROPERTIES_TAB = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((t) => t.textContent?.trim() === 'Properties')`;
    assert.ok(await page.waitFor(PROPERTIES_TAB, 10_000));
    await page.evaluate(`${PROPERTIES_TAB}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-layers-tree] [role="treeitem"]')`, 20_000));
    const full = await centre(`document.querySelector('button[aria-label="Full screen"]')`);
    await page.click(...full);
    try {
      assert.ok(await page.waitFor(`document.fullscreenElement === document.documentElement`, 5000), 'the whole page goes full screen');
      // The panel stays beside the player; its Layers section does not, and no bar shows before a word is pressed.
      assert.ok(await page.waitFor(`Boolean(document.querySelector('[data-video-tweaks]')) && !document.querySelector('[data-layers-tree]')`, 5000), 'Layers leaves the panel in full screen');
      assert.equal(await page.evaluate(`Boolean(${BAR})`), false);
      const word = `document.querySelector('button[aria-label="Hello motion, change"]')`;
      assert.ok(await page.waitFor(`Boolean(${word})`, 10_000), 'the words can be pressed');
      await page.click(...(await settled(word)));
      assert.ok(await page.waitFor(`Boolean(${inBar('Bold')}) && ${BAR}.getAttribute('role') === 'toolbar' && ${BAR}.getAttribute('aria-label') === 'Text styles'`, 15_000), 'the bar shows for the pressed word');
      // Its field under Text has the focus, as out of full screen.
      assert.equal(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`), 'Text 1');
      const layout = await page.evaluate(`(() => {
        const bar = ${BAR}.getBoundingClientRect();
        const picture = document.querySelector('[data-video-stage]').getBoundingClientRect();
        const word = ${word}.getBoundingClientRect();
        const tail = [...${BAR}.querySelectorAll('[data-fold-tail] [aria-label]')].map((b) => b.getAttribute('aria-label'));
        return { inside: bar.left >= picture.left && bar.right <= picture.right + 0.5 && bar.top >= picture.top && bar.bottom <= picture.bottom + 0.5, above: bar.bottom <= word.top, tail };
      })()`);
      assert.deepEqual(layout, { inside: true, above: true, tail: ['Reset', 'Close'] }, JSON.stringify(layout));
      // The color set by hand in the case above: Reset puts the line back, and is then off.
      if ((await page.evaluate(`${inBar('Reset')}.disabled`)) === false) await page.click(...(await settled(inBar('Reset'))));
      assert.ok(await page.waitFor(`${inBar('Reset')}?.disabled === true`, 15_000), 'Reset puts the line back');
      // Bold from the bar sets the line's weight by hand: Reset is offered again.
      const pressed = await page.evaluate(`${inBar('Bold')}.getAttribute('aria-pressed')`);
      await page.click(...(await settled(inBar('Bold'))));
      assert.ok(await page.waitFor(`${inBar('Bold')}?.getAttribute('aria-pressed') !== ${JSON.stringify(pressed)} && ${inBar('Reset')}?.disabled === false`, 15_000), 'Bold changes the line');
      // Cmd+B (Ctrl elsewhere) toggles it back.
      await page.press('b', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
      assert.ok(await page.waitFor(`${inBar('Bold')}?.getAttribute('aria-pressed') === ${JSON.stringify(pressed)}`, 15_000), 'Cmd+B toggles Bold');
      // The style chip opens its fields, and Alignment its menu, over the full-screen page.
      await page.click(...(await settled(`[...${BAR}.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label').startsWith('Text style: '))`)));
      assert.ok(await page.waitFor(`Boolean(document.querySelector('[data-video-text-bar-fields] [aria-label="Font size"]'))`, 5000), 'the style chip opens its fields');
      assert.deepEqual(await page.evaluate(`['Weight', 'Font size', 'Line height', 'Letter spacing'].filter((label) => document.querySelector('[data-video-text-bar-fields] [aria-label="' + label + '"]'))`), ['Weight', 'Font size', 'Line height', 'Letter spacing']);
      await page.press('Escape');
      assert.ok(await page.waitFor(`!document.querySelector('[data-video-text-bar-fields]')`, 5000), 'Escape closes the fields');
      await page.click(...(await settled(`[...${BAR}.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label').startsWith('Alignment: '))`)));
      assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]')].map((m) => m.textContent.trim()).join() === 'Left,Center,Right,Justify'`, 5000), `Alignment opens its menu: ${await page.evaluate(`[...document.querySelectorAll('[role^="menuitem"]')].map((m) => m.textContent.trim()).join()`)}`);
      await page.press('Escape');
      assert.ok(await page.waitFor(`!document.querySelector('[role^="menuitem"]')`, 5000), 'Escape closes the menu');
      // Narrow: what does not fit folds into More tools; Reset and Close stay on the bar. (Not while the focus is on
      // a control that would move: it goes back to the word's field first.)
      await page.evaluate(`document.querySelector('[aria-label="Text 1"]').focus()`);
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 600, deviceScaleFactor: 1, mobile: false });
      assert.ok(await page.waitFor('innerWidth === 560'));
      assert.ok(await page.waitFor(`${BAR}?.hasAttribute('data-folded')`, 10_000), 'the bar folds when narrow');
      const card = `${BAR}.querySelector('[data-fold-card]')`;
      await page.click(...(await settled(`${BAR}.querySelector('[data-fold-toggle]')`)));
      assert.ok(await page.waitFor(`${card}?.hidden === false`, 5000), 'More tools opens');
      const folded = await page.evaluate(`(() => {
        const stage = document.querySelector('[data-video-stage]').getBoundingClientRect();
        const bar = ${BAR}.getBoundingClientRect();
        return {
          inCard: [...${card}.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')),
          tail: [...${BAR}.querySelectorAll('[data-fold-tail] [aria-label]')].filter((b) => !${card}.contains(b)).map((b) => b.getAttribute('aria-label')),
          fits: bar.left >= stage.left - 0.5 && bar.right <= stage.right + 0.5,
        };
      })()`);
      assert.ok(folded.inCard.length > 0 && !folded.inCard.includes('Reset') && !folded.inCard.includes('Close'), JSON.stringify(folded));
      assert.deepEqual(folded.tail, ['Reset', 'Close'], JSON.stringify(folded));
      assert.equal(folded.fits, true, JSON.stringify(folded));
      await page.press('Escape');
      assert.ok(await page.waitFor(`${card}?.hidden !== false`, 5000), 'Escape closes More tools');
      assert.ok(await page.evaluate(`Boolean(${BAR})`), 'Escape from the card keeps the bar');
      await page.cdp('Emulation.clearDeviceMetricsOverride');
      // Close lets the bar go.
      assert.ok(await page.waitFor(`Boolean(${inBar('Close')})`, 5000));
      await page.click(...(await settled(inBar('Close'))));
      assert.ok(await page.waitFor(`!${BAR}`, 5000), 'Close lets the bar go');
      // The word's field taking the focus again does not bring it back; pressing the word again does.
      await page.evaluate(`document.querySelector('[aria-label="Text 1"]').blur(); document.querySelector('[aria-label="Text 1"]').focus()`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(await page.evaluate(`Boolean(${BAR})`), false, 'the field’s focus brought the bar back');
      await page.click(...(await settled(word)));
      assert.ok(await page.waitFor(`Boolean(${inBar('Close')})`, 10_000), 'pressing the word again brings the bar back');
    } finally {
      await page.cdp('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await page.evaluate(`document.fullscreenElement ? document.exitFullscreen() : null`);
    }
    // Out of full screen the bar does not come back, the layers are listed again and nothing is picked.
    assert.ok(await page.waitFor(`!document.fullscreenElement && Boolean(document.querySelector('[data-layers-tree] [role="treeitem"]'))`, 15_000));
    assert.equal(await page.evaluate(`Boolean(${BAR}) || Boolean(document.querySelector('[data-layers-tree] [role="treeitem"][aria-selected="true"]'))`), false);
    // Out of comment mode the comment layer lets presses through: with the panel closed (open, a press picks a
    // layer), a press on the picture away from the words plays.
    await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    assert.ok(await page.waitFor(`!document.querySelector('[data-video-panel]')`, 5000));
    const corner = await page.evaluate(`(() => { const r = document.querySelector('[data-video-stage]').getBoundingClientRect(); return [r.left + 12, r.bottom - 12]; })()`);
    await page.click(...corner);
    assert.ok(await page.waitFor(`Boolean(document.querySelector('[data-video-transport] button[aria-label="Pause"]'))`, 5000), 'a press on the picture plays');
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click()`);
    assert.ok(await page.waitFor(`Boolean(document.querySelector('[data-video-transport] button[aria-label="Play"]'))`, 5000));
    await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    assert.ok(await page.waitFor(`Boolean(document.querySelector('[data-video-panel]'))`, 5000));
  });

  it('closes Export with Escape and blocks stray external file drops', { ...T, skip: browserSkip }, async () => {
    // 2026-12-02: waitFor holds when any frame says yes, and the stage's frame never has a dialog: the checks name the
    // page's own frame (it has the toolbar), and Escape waits for the dialog to hold the focus. About one full run in
    // three a text field in the side panel takes the focus back after the dialog has it, and Escape then misses it.
    const topFrame = `document.querySelector('[data-video-transport]')`;
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"]')?.contains(document.activeElement)`, 10_000));
    await page.press('Escape');
    assert.ok(await page.waitFor(`${topFrame} && !document.querySelector('[role="dialog"]') && !document.querySelector('[data-base-ui-portal] > [role="presentation"][data-open]')`, 10_000));

    const dropResult = await page.evaluate(`(() => {
      const dt = { types: ['Files'], dropEffect: 'copy' };
      const event = new Event('dragover', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: dt });
      window.dispatchEvent(event);
      return { prevented: event.defaultPrevented, effect: dt.dropEffect };
    })()`);
    assert.deepEqual(dropResult, { prevented: true, effect: 'none' });
  });

  it('reads the film as text from the More menu, saves it, and gives focus back to More when the panel closes', { ...T, skip: browserSkip }, async () => {
    const more = `document.querySelector('[data-video-more]')`;
    const menuItem = (name) => `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((item) => item.textContent.trim() === ${JSON.stringify(name)})`;
    await page.evaluate(`(() => {
      document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click();
      document.querySelector('button[aria-label="Close panel"]')?.click();
    })()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-transport]') && !document.querySelector('[data-video-panel]') && !document.querySelector('[role="dialog"]')`, 10_000));
    await page.evaluate(`document.activeElement?.blur()`);
    await page.press('Home');
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-video-transport]')].some((bar) => bar.innerText.includes('0:00 /'))`, 10_000));

    // The words for screen readers sit under the picture, the scene playing marked current.
    assert.ok(await page.waitFor(`document.querySelector('[data-video-scene-words] li[aria-current="true"]')?.textContent.includes('Intro')`, 10_000));
    assert.match(await page.evaluate(`document.querySelector('[data-video-scene-words]').textContent`), /Outro.*Closing headline/);

    // More opens a menu; Escape closes it and gives focus back to its button.
    await clickOn(page, more, 'More');
    assert.ok(await page.waitFor(menuItem('Read as text'), 10_000));
    assert.equal(await page.evaluate(`${menuItem('Single-key shortcuts')}?.getAttribute('role')`), 'menuitemcheckbox');
    assert.equal(await page.evaluate(`${menuItem('Single-key shortcuts')}?.getAttribute('aria-checked')`), 'true');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[role="menu"]') && document.activeElement?.hasAttribute('data-video-more')`, 10_000));

    await clickOn(page, more, 'More');
    assert.ok(await page.waitFor(menuItem('Read as text'), 10_000));
    await page.evaluate(`${menuItem('Read as text')}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] [data-video-read]')`, 10_000));
    // While paused the words on screen are read, one scene at a time.
    assert.ok(
      await page.waitFor(`(() => {
        const text = document.querySelector('[data-video-read]')?.textContent ?? '';
        return text.includes('Hello motion') && text.includes('See you soon') && text.includes('Back next week');
      })()`, 30_000),
      await page.evaluate(`document.querySelector('[data-video-read]')?.innerText ?? 'no panel'`),
    );
    assert.equal(await page.evaluate(`document.querySelectorAll('[data-video-read-scene]').length`), 2);
    // Reading a scene draws it on the stage; the playhead's moment is shown again after.
    assert.ok(await page.waitFor(`document.querySelector('.headline')?.textContent === 'Hello motion'`, 10_000));
    // The panel takes the screen reader section's place, and its header has the touch Undo menu (hidden for a mouse).
    assert.equal(await page.evaluate(`document.querySelector('[data-video-scene-words]')`), null);
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('[data-video-panel] [data-video-undo-menu]')).display`), 'none');

    const saveText = `[...document.querySelectorAll('[data-video-read] button')].find((button) => button.textContent.trim() === 'Save text')`;
    assert.ok(await page.waitFor(`${saveText} && !${saveText}.disabled`, 10_000));
    await page.evaluate(`${saveText}.click()`);
    const file = path.join(downloads, 'smoke-film.txt');
    assert.ok(await until(() => fs.existsSync(file), 10_000), 'smoke-film.txt should be saved');
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^Smoke film\n\nIntro \(from 0:0+\)\nOpening card with headline and badge\.\nOn screen:\n- Hello motion\n/, text);
    assert.match(text, /Outro \(from 0:0?3\)\nClosing headline\.\nOn screen:\n- See you soon\n- Back next week\n/, text);

    await clickOn(page, `document.querySelector('[data-video-panel] button[aria-label="Close panel"]')`, 'Close panel');
    assert.ok(await page.waitFor(`!document.querySelector('[data-video-panel]') && document.activeElement?.hasAttribute('data-video-more')`, 10_000));
    assert.ok(await page.waitFor(`document.querySelector('[data-video-scene-words]')`, 10_000));
  });

  it('runs a framed #view-inline page as live and read-only while the top-level page stays editable', { ...T, skip: browserSkip }, async () => {
    assert.equal(await page.evaluate(`document.documentElement.hasAttribute('data-display-inline')`), false);
    const inlineResult = await page.evaluate(`(async () => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:400px;z-index:9999';
      frame.src = ${JSON.stringify(url + '#view-inline')};
      document.body.appendChild(frame);
      try {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          const doc = frame.contentDocument;
          if (doc && doc.querySelector('[data-video-transport]')) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        const win = frame.contentWindow;
        const doc = frame.contentDocument;
        const user = await (await win.openartifacts.use('user')).me();
        const db = await win.openartifacts.use('db');
        let writeError = null;
        try {
          await db.write([{ op: 'update', path: 'film/meta', patch: { title: 'Blocked' } }]);
        } catch (err) {
          writeError = err?.code || String(err);
        }
        return {
          hasAttr: doc.documentElement.hasAttribute('data-display-inline'),
          role: user.role,
          writeError,
          commentsCap: await win.openartifacts.use('comments'),
          agentCap: await win.openartifacts.use('agent'),
          downloadsCap: await win.openartifacts.use('downloads'),
          hasCommentsButton: !!doc.querySelector('button[aria-label="Comments"]'),
        };
      } finally {
        frame.remove();
      }
    })()`);
    assert.deepEqual(inlineResult, {
      hasAttr: true,
      role: 'viewer',
      writeError: 'not_granted',
      commentsCap: null,
      agentCap: null,
      downloadsCap: null,
      hasCommentsButton: false,
    });
    assert.equal(readDoc(root, 'film/meta').title, 'Smoke film');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });

  it('exports a playable HTML file with sound after the open editor loses its JavaScript files', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    // Let the dialog finish its MP4 capability check, which uses a separate renderer.
    assert.ok(await page.waitFor(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog && !dialog.textContent.includes('Checking this browser');
    })()`, 10_000));
    await page.evaluate(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"][aria-pressed="true"]')`, 10_000));

    // A rebuild can replace the JavaScript files while this tab is still running the old editor.
    const scripts = fs.readdirSync(editorAssets).filter((name) => name.endsWith('.js'));
    const held = tmpDir('motion-editor-scripts');
    const moved = [];
    // Built files are kept for good: without this the browser could answer for the files a rebuild took away.
    await page.cdp('Network.setCacheDisabled', { cacheDisabled: true });
    try {
      for (const name of scripts) {
        fs.renameSync(path.join(editorAssets, name), path.join(held, name));
        moved.push(name);
      }
      // Toasts leave after a few seconds: keep what they said.
      await page.evaluate(`(() => {
        window.toastsSeen = [];
        new MutationObserver(() => {
          for (const card of document.querySelectorAll('[data-toast]')) if (!window.toastsSeen.includes(card.textContent)) window.toastsSeen.push(card.textContent);
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      })()`);
      await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);
      // A saved export closes the dialog and says so in a toast; a failed one stays open.
      assert.ok(await page.waitFor(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const said = window.toastsSeen.some((text) => /^Exported (to .*\\/)?Smoke film\\.html/.test(text.trim()));
        return (said && !dialog) || dialog?.textContent.includes('Try again') || dialog?.textContent.includes('isn’t saved yet');
      })()`, 10_000), await page.evaluate(`JSON.stringify({
        dialog: document.querySelector('[role="dialog"]')?.innerText ?? null,
        toasts: window.toastsSeen,
      })`));
      const status = await page.evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? 'closed'`);
      assert.equal(status, 'closed', status);

      const file = path.join(downloads, 'Smoke film.html');
      const player = await browser.load(pathToFileURL(file).href, {
        ready: `typeof window.filmAudio === 'function' && !!document.querySelector('iframe')`,
      });
      try {
        assert.ok(await player.waitFor(`document.querySelector('.headline')?.textContent === 'Hello motion'`, 10_000));
        assert.deepEqual(player.problems, []);
      } finally {
        await player.close();
      }
    } finally {
      for (const name of moved) fs.renameSync(path.join(held, name), path.join(editorAssets, name));
      await page.cdp('Network.setCacheDisabled', { cacheDisabled: false });
    }
  });

  it('asks for a reload when a rebuild took away a part the open editor had not loaded yet', { ...T, skip: browserSkip }, async () => {
    // The GIF and video exports load the frame painter on demand; a rebuild that ran first has deleted it.
    const painters = fs.readdirSync(editorAssets).filter((name) => /^_virtual_motion-raster-frame-.*\.js$/.test(name));
    assert.ok(painters.length > 0, 'the build has no frame painter chunk');
    const held = tmpDir('motion-editor-painter');
    const moved = [];
    let fresh = null;
    try {
      for (const name of painters) {
        fs.renameSync(path.join(editorAssets, name), path.join(held, name));
        moved.push(name);
      }
      // A page that never loaded the painter: not one whose browser holds it from an earlier tab (built files are kept for good).
      fresh = await browser.load(url, {
        cache: false,
        ready: `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`,
        ignore: [/raster-frame/, /dynamically imported module/i],
      });
      await fresh.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
      assert.ok(await fresh.waitFor(`document.querySelector('[role="dialog"]')`, 10_000));
      await fresh.evaluate(`document.querySelector('[role="dialog"] button[aria-label="A GIF: no sound, plays in a loop"]').click()`);
      assert.ok(await fresh.waitFor(`document.querySelector('[role="dialog"] button[aria-label="A GIF: no sound, plays in a loop"][aria-pressed="true"]')`, 10_000));
      await fresh.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);

      assert.ok(
        await fresh.waitFor(`document.querySelector('[role="dialog"]')?.textContent.includes('Reload the page, then export again')`, 10_000),
        await fresh.evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? 'no dialog'`),
      );
      const buttons = await fresh.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].map((button) => button.textContent.trim())`);
      assert.ok(buttons.includes('Reload'), JSON.stringify(buttons));
      assert.ok(!buttons.includes('Try again'), JSON.stringify(buttons));
      assert.equal(
        await fresh.evaluate(`[...document.querySelectorAll('[data-tone="warning"]')].some((notice) => notice.textContent.includes('The editor was updated') && [...notice.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Reload'))`),
        true,
      );
    } finally {
      await fresh?.close();
      for (const name of moved) fs.renameSync(path.join(held, name), path.join(editorAssets, name));
    }
  });
});

// A clip of theirs: its own sound played under the film, its captions over it, and a figure that counts.
describe(`${TYPE} clips`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page;

  const PLAYING = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const CLIP_SCENE = `kit.scene('clip', {
  init(kit) {
    this.v = kit.video('clip.webm', { from: 0.2, sound: true, captions: [{ at: 0.2, dur: 1.5, text: 'Said in the clip' }] });
    kit.stage.append(this.v);
    this.n = kit.h('<b class="fans-n">1,200</b>');
    kit.stage.append(this.n);
  },
  render(t) { kit.count(this.n, t, 0, 1); },
});`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-clips-home');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-clips-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-clips-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Clip film', '--json']);
    url = new URL('index.html', publicUrl).href;
    // Sound starts without a click here, so the page's audio graph runs as it would after one.
    browser = await launch({ args: ['--autoplay-policy=no-user-gesture-required'] });

    // A short WebM with a tone, recorded in the browser: the suite needs no ffmpeg.
    const maker = await browser.load('about:blank');
    const base64 = await maker.evaluate(`(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
      const g = canvas.getContext('2d');
      const audio = new AudioContext();
      const tone = new OscillatorNode(audio, { frequency: 440 });
      const out = audio.createMediaStreamDestination();
      tone.connect(new GainNode(audio, { gain: 0.3 })).connect(out);
      tone.start();
      const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...out.stream.getAudioTracks()]);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
      const parts = [];
      recorder.ondataavailable = (e) => parts.push(e.data);
      let frame = 0;
      const draw = setInterval(() => { g.fillStyle = 'hsl(' + (frame++ * 7) % 360 + ' 60% 50%)'; g.fillRect(0, 0, 160, 90); }, 33);
      recorder.start();
      await new Promise((done) => setTimeout(done, 3000));
      const stopped = new Promise((done) => { recorder.onstop = done; });
      recorder.stop();
      await stopped;
      clearInterval(draw);
      await audio.close();
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    })()`, { timeout: 20_000 });
    await maker.close();
    const file = path.join(tmpDir('motion-clips-media'), 'clip.webm');
    fs.writeFileSync(file, Buffer.from(base64, 'base64'));
    const uploaded = await run.run(['upload', root, file]);
    assert.equal(uploaded.code, 0, uploaded.stdout + uploaded.stderr);
    const [ref, mime] = uploaded.stdout.trim().split('\n')[0].split('\t');
    assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.match(uploaded.stderr, /"note"/, 'the upload hint asks for the clip’s note');

    const scenes = { ...SCENES_JSON, fonts: {}, palettes: [], scenes: [{ id: 'clip', name: 'Clip', dur: 2, desc: 'A coloured clip with a tone.' }] };
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Clip film', updatedAt: Date.now() } },
      { op: 'set', path: 'assets/clip.webm', data: { ref, mime: mime.split(';')[0], note: 'a test tone, 0–3 s' } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/base.css', data: { kind: 'css', text: '.fans-n { position:absolute; left:40px; top:40px; font-size:64px }' } },
      { op: 'set', path: 'modules/scene-clip.js', data: { kind: 'js', text: CLIP_SCENE } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    page = await browser.load(url, { ready: PLAYING });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('plays the clip’s own sound once unmuted, with its captions over the film', { ...T, skip: browserSkip }, async () => {
    // Note every sound the page starts from a decoded buffer: this film has no score, so only the clip's sound is one.
    await page.evaluate(`(() => {
      window.__started = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        window.__started.push(this.buffer ? this.buffer.duration : 0);
        return start.apply(this, args);
      };
    })()`);
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Unmute"]')?.click()`);
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]')?.click()`);
    // From second 0.2 of a 3 s file to the end of a 2 s scene: one piece of about 2 s.
    assert.ok(
      await page.waitFor(`window.__started?.some((seconds) => seconds > 1.5 && seconds < 2.1)`, 20_000),
      JSON.stringify(await page.evaluate(`window.__started`)),
    );
    assert.ok(await page.waitFor(`document.body.innerText.includes('Said in the clip')`, 20_000), 'the clip’s caption is shown');
  });

  it('counts a figure up from half to the words in the markup', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`(() => {
      document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click();
      document.querySelector('[data-video-transport] button[aria-label="Back to start"]')?.click();
    })()`);
    assert.ok(await page.waitFor(`document.querySelector('.fans-n')?.textContent === '600'`, 10_000));
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]')?.click()`);
    assert.ok(await page.waitFor(`document.querySelector('.fans-n')?.textContent === '1,200'`, 10_000));
  });
});

// Video scenes by hand: trimming a scene's ends from the keyboard, splitting it at the playhead, removing a video
// added on the page, undoing each, and adding a video from a file to an empty film. The clip is made with ffmpeg; without it these are skipped.
const ffmpegSkip = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 ? false : 'no ffmpeg';

describe(`${TYPE} video scenes`, { skip: skip() || (browserSkip && 'no Chrome') || ffmpegSkip }, () => {
  let run, root, url, browser, page, clipFile;

  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const clipScene = (id, from) => `const FROM = ${from};
kit.scene('${id}', {
  init(kit) {
    kit.stage.append(kit.video('clip.mp4', { sound: true, from: FROM, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain' }));
  },
  render() {},
});
`;
  const moduleText = (id) => readDoc(root, `modules/scene-${id}.js`).text;
  const sceneList = () => JSON.parse(readDoc(root, 'modules/scenes.json').text).scenes.map(({ id, name, dur }) => ({ id, name, dur }));
  const blur = () => page.evaluate(`document.activeElement?.blur?.()`);
  const pressLetter = async (key) => {
    const code = `Key${key.toUpperCase()}`;
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), text: key });
    await page.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-cut-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-cut-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    clipFile = path.join(tmpDir('motion-cut-media'), 'clip.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', clipFile], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);

    root = path.join(tmpDir('motion-cut-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Cut film', '--json']);
    url = new URL('index.html', publicUrl).href;
    const uploaded = await run.run(['upload', root, clipFile]);
    assert.equal(uploaded.code, 0, uploaded.stdout + uploaded.stderr);
    const [ref] = uploaded.stdout.trim().split('\n')[0].split('\t');
    const scenes = { ...SCENES_JSON, fonts: {}, palettes: [], scenes: [
      { id: 'a', name: 'First', dur: 2, desc: 'The clip from second 1.' },
      { id: 'b', name: 'Second', dur: 2, desc: 'The clip from second 3.' },
    ] };
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Cut film', updatedAt: Date.now() } },
      { op: 'set', path: 'assets/clip.mp4', data: { ref, mime: 'video/mp4', w: 320, h: 180, note: 'a test pattern, 0–6 s' } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/scene-a.js', data: { kind: 'js', text: clipScene('a', 1) } },
      { op: 'set', path: 'modules/scene-b.js', data: { kind: 'js', text: clipScene('b', 3) } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    browser = await launch();
    page = await browser.load(url, { ready: READY });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('trims a video scene’s start from the keyboard, changing only FROM and the length, and undoes it byte for byte', { ...T, skip: browserSkip }, async () => {
    const was = moduleText('a');
    const scenesWas = readDoc(root, 'modules/scenes.json').text;
    const START = `[data-trim="start"][aria-label^="Start of First"]`;
    assert.ok(await page.waitFor(`document.querySelector('${START}')`, 20_000), 'the first scene has trim handles');
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-trim]').length === 4`, 10_000), 'both video scenes have two ends');
    await page.evaluate(`document.querySelector('${START}').focus()`);
    await page.press('ArrowRight');
    assert.ok(await until(() => moduleText('a') !== was, 10_000));
    assert.equal(moduleText('a'), was.replace('const FROM = 1;', 'const FROM = 1.1;'));
    assert.deepEqual(sceneList()[0], { id: 'a', name: 'First', dur: 1.9 });
    assert.equal(moduleText('b'), clipScene('b', 3), 'the other scene is left alone');

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => moduleText('a') === was, 10_000));
    assert.equal(readDoc(root, 'modules/scenes.json').text, scenesWas);
  });

  it('splits a video scene at the playhead into two of the same name, and undoes the split', { ...T, skip: browserSkip }, async () => {
    const scenesWas = readDoc(root, 'modules/scenes.json').text;
    // The playhead a second in: a quarter of the way along the 4 s film.
    const bar = await page.evaluate(`(() => { const r = document.querySelector('[role="slider"][aria-label="Playhead"]').getBoundingClientRect(); return { x: r.x + r.width / 4, y: r.y + r.height / 2 }; })()`);
    await page.click(bar.x, bar.y);
    assert.ok(await page.waitFor(`document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow') > 0.8 && document.querySelector('[role="slider"][aria-label="Playhead"]').getAttribute('aria-valuenow') < 1.2`, 5_000), 'the playhead is a second in');
    await page.evaluate(`document.querySelector('[data-trim="end"][aria-label^="End of First"]').focus()`);
    await pressLetter('s');
    const split = await until(() => fs.existsSync(docPath(root, 'modules/scene-a-2.js')), 10_000);
    assert.ok(split, await page.evaluate(`JSON.stringify({ focus: document.activeElement?.getAttribute('aria-label'), said: [...document.querySelectorAll('[aria-live], [role=status], [data-sonner-toast], li')].map((e) => e.textContent).filter(Boolean).slice(-6), time: document.querySelector('[data-video-transport]')?.textContent })`));
    assert.deepEqual(sceneList(), [
      { id: 'a', name: 'First', dur: 1 },
      { id: 'a-2', name: 'First', dur: 1 },
      { id: 'b', name: 'Second', dur: 2 },
    ]);
    assert.match(moduleText('a-2'), /^const FROM = 2;\n/);
    assert.match(moduleText('a-2'), /kit\.scene\('a-2'/);
    assert.equal(moduleText('a'), clipScene('a', 1));

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => !fs.existsSync(docPath(root, 'modules/scene-a-2.js')), 10_000));
    assert.equal(readDoc(root, 'modules/scenes.json').text, scenesWas);
  });

  it('removes a video added on the page from its scene’s menu, and undo puts it back', { ...T, skip: browserSkip }, async () => {
    // A scene as the page writes it when a video is added, with its own file.
    const ID = 'video-aaaaaa';
    const added = `const FROM = 0;
kit.scene("${ID}", {
  init(kit) {
    kit.stage.append(kit.video("${ID}.mp4", { sound: true, from: FROM, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain' }));
  },
  render() {},
});
`;
    const scenes = JSON.parse(readDoc(root, 'modules/scenes.json').text);
    scenes.scenes.splice(1, 0, { id: ID, name: 'Video', dur: 2 });
    const asset = { ...readDoc(root, 'assets/clip.mp4') };
    delete asset.note;
    const wrote = await run.run(['write-db', root, JSON.stringify([
      { op: 'set', path: `assets/${ID}.mp4`, data: asset },
      { op: 'set', path: `modules/scene-${ID}.js`, data: { kind: 'js', text: added } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
    ])]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    const scenesWas = readDoc(root, 'modules/scenes.json').text;
    const assetWas = readDoc(root, `assets/${ID}.mp4`);

    const OPTIONS = `document.querySelector('button[aria-label="Video, scene 2, scene options"]')`;
    assert.ok(await page.waitFor(OPTIONS, 20_000), 'the added scene is on the timeline');
    // Its module can land a moment after scenes.json: the trim handles show the page has read it.
    assert.ok(await page.waitFor(`document.querySelector('[data-trim="start"][aria-label^="Start of Video"]')`, 10_000), 'the page has read the scene’s module');
    const center = (expression) => page.evaluate(`(() => { const r = ${expression}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const ITEM = (label) => `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === '${label}')`;
    const optionsOf = async (expression) => {
      const at = await center(expression);
      await page.click(at.x, at.y);
      assert.ok(await page.waitFor(ITEM('Add video after this scene'), 10_000), 'the scene’s menu is open');
    };
    // A scene made by hand has no Remove video.
    await optionsOf(`document.querySelector('button[aria-label="First, scene 1, scene options"]')`);
    assert.equal(await page.evaluate(`Boolean(${ITEM('Remove video')})`), false);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[role="menu"]')`, 5_000));

    await optionsOf(OPTIONS);
    const offered = await page.waitFor(ITEM('Remove video'), 10_000);
    assert.ok(offered, await page.evaluate(`JSON.stringify([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim()))`));
    const remove = await center(ITEM('Remove video'));
    await page.click(remove.x, remove.y);
    assert.ok(await until(() => !fs.existsSync(docPath(root, `modules/scene-${ID}.js`)), 10_000), 'its module is gone');
    assert.ok(await until(() => !fs.existsSync(docPath(root, `assets/${ID}.mp4`)), 10_000), 'its file is gone: nothing else plays it');
    assert.deepEqual(sceneList().map(({ id }) => id), ['a', 'b']);
    assert.ok(fs.existsSync(docPath(root, 'assets/clip.mp4')), 'the other scenes’ file stays');

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => fs.existsSync(docPath(root, `modules/scene-${ID}.js`)), 10_000), 'undo puts it back');
    assert.ok(await until(() => fs.existsSync(docPath(root, `assets/${ID}.mp4`)), 10_000));
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === scenesWas, 10_000), 'back in its place');
    assert.equal(moduleText(ID), added);
    assert.deepEqual(readDoc(root, `assets/${ID}.mp4`), assetWas);
  });

  it('adds a chosen part of a video file to an empty film as a scene of its own', { ...T, timeout: 180_000, skip: browserSkip }, async (t) => {
    const blank = path.join(tmpDir('motion-cut-blank'), 'film');
    const { url: blankUrl } = await run.json(['open', blank, '--type', TYPE, '--title', 'Blank film', '--json']);
    const other = await browser.load(new URL('index.html', blankUrl).href, { ready: READY });
    try {
      const ADD = `document.querySelector('[data-video-transport] button[aria-label="Add video"]')`;
      assert.ok(await other.waitFor(ADD, 20_000), 'an empty film offers Add video on the toolbar');
      await other.evaluate(`${ADD}.click()`);
      assert.ok(await other.waitFor(`document.querySelector('[role="dialog"] input[type="file"]')`, 10_000));
      const { root: doc } = await other.cdp('DOM.getDocument', { depth: 0 });
      const { nodeId } = await other.cdp('DOM.querySelector', { nodeId: doc.nodeId, selector: '[role="dialog"] input[type="file"]' });
      await other.cdp('DOM.setFileInputFiles', { nodeId, files: [clipFile] });
      const ADD_BUTTON = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Add')`;
      assert.ok(await other.waitFor(`${ADD_BUTTON} && !${ADD_BUTTON}.disabled`, 20_000), 'the file is read and its part can be chosen');
      assert.equal(await other.evaluate(`document.querySelectorAll('[role="dialog"] [role="slider"]').length`), 2);
      await other.evaluate(`${ADD_BUTTON}.click()`);
      const OUTCOME = `(() => { const text = document.querySelector('[role="dialog"]')?.textContent ?? ''; return text.includes('Your video is in') ? 'added' : text.includes('can’t prepare videos') ? 'no-encoder' : text.includes('Try again') ? text : ''; })()`;
      await other.waitFor(OUTCOME, 120_000);
      const outcome = await other.evaluate(OUTCOME);
      if (outcome === 'no-encoder') return t.skip('this Chrome has no H.264 encoder');
      assert.equal(outcome, 'added');
      assert.ok(await until(() => fs.existsSync(docPath(blank, 'modules/scenes.json')), 10_000), 'the scene is saved');
      const scenes = JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes;
      assert.equal(scenes.length, 1);
      assert.match(scenes[0].id, /^video-[a-z0-9]{6}$/);
      assert.ok(Math.abs(scenes[0].dur - 6) < 0.05, `the whole six seconds fit: ${scenes[0].dur}`);
      const asset = readDoc(blank, `assets/${scenes[0].id}.mp4`);
      assert.equal(asset.mime, 'video/mp4');
      assert.match(asset.ref, /^\/_blob\/[0-9a-f]{32}$/);
      assert.match(readDoc(blank, `modules/scene-${scenes[0].id}.js`).text, /^const FROM = 0;\n/);
      assert.equal(readDoc(blank, 'film/script').code, 'window.CUT = kit.scenes();');
      const checked = await run.run(['check', blank, '--json']);
      assert.equal(checked.json.findings.filter((f) => f.level === 'error').length, 0, JSON.stringify(checked.json.findings));
    } finally {
      await other.close();
    }
  });
});

// A film in the current format (test-artifacts/motion/entrances): shared parts run in order, each scene comes on over a
// picture of the one before it, and the band's score plays. Live play, a still and the standalone HTML draw the same.
describe(`${TYPE} current format`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page, downloads;
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'entrances', 'db');
  const PLAYING = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  // The title of the scene on the stage now: scenes not playing are kept but not shown.
  const TITLE = `[...document.querySelectorAll('.sky h1')].filter((h) => h.getClientRects().length > 0 && getComputedStyle(h).visibility !== 'hidden').map((h) => h.textContent).pop()`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-entrances-home');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-entrances-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-entrances-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: PLAYING });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('checks clean, and upgrade finds it current', T, async () => {
    const checked = await run.run(['check', root, '--json']);
    assert.equal(checked.code, 0, checked.stdout + checked.stderr);
    assert.deepEqual(checked.json.findings, []);
    const upgraded = await run.run(['upgrade', root, '--json']);
    assert.equal(upgraded.code, 0, upgraded.stdout + upgraded.stderr);
    assert.equal(upgraded.json.already, true);
    assert.deepEqual(upgraded.json.wrote, []);
  });

  it('draws two scenes at once in the middle of an entrance, in a still', { ...T, timeout: 180_000 }, async () => {
    const out = tmpDir('motion-entrances-stills');
    // 2.8 s: a third into Noon's 0.6 s fade over Dawn. 7.9 s: half way through Night's 0.8 s wipe over Dusk.
    const stills = await run.run(['stills', root, '--at', '2.8,7.9', '--out', out], { timeout: 150_000 });
    assert.equal(stills.code, 0, stills.stdout + stills.stderr);
    const pixels = async (file, points) => {
      const data = fs.readFileSync(path.join(out, file)).toString('base64');
      const probe = await browser.load('about:blank');
      try {
        return await probe.evaluate(`(async () => {
          const image = new Image();
          image.src = 'data:image/png;base64,${data}';
          await image.decode();
          const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
          const g = canvas.getContext('2d');
          g.drawImage(image, 0, 0);
          return ${JSON.stringify(points)}.map(([x, y]) => [...g.getImageData(x * image.width, y * image.height, 1, 1).data.slice(0, 3)]);
        })()`);
      } finally {
        await probe.close();
      }
    };
    const near = (rgb, hex) => [1, 3, 5].every((at, i) => Math.abs(rgb[i] - parseInt(hex.slice(at, at + 2), 16)) <= 6);
    // The fade: the sky is neither Dawn's nor Noon's, but between the two.
    const [[r, g, b]] = await pixels('t_2.800.png', [[0.95, 0.05]]);
    assert.ok(!near([r, g, b], '#2d3a4e') && !near([r, g, b], '#6fa3c7'), `fade sky ${r},${g},${b}`);
    assert.ok(r > 0x2d && r < 0x6f && b > 0x4e && b < 0xc7, `fade sky ${r},${g},${b}`);
    // The wipe: Night has reached the left of the stage, the right is still Dusk.
    const [left, right] = await pixels('t_7.900.png', [[0.05, 0.05], [0.95, 0.05]]);
    assert.ok(near(left, '#0d1520'), `wipe left ${left}`);
    assert.ok(near(right, '#c2674a'), `wipe right ${right}`);
  });

  it('draws the scene a scene comes on over at the still’s own scale', { ...T, timeout: 240_000 }, async () => {
    // 10.02 s: The end has only begun its iris, so the title on show is Night's, from the picture of Night's end.
    const sharpest = async (scale) => {
      const out = tmpDir(`motion-entrances-scale-${scale}`);
      const stills = await run.run(['stills', root, '--at', '10.02', '--scale', String(scale), '--out', out], { timeout: 150_000 });
      assert.equal(stills.code, 0, stills.stdout + stills.stderr);
      assert.doesNotMatch(stills.stdout + stills.stderr, /cuts in|smaller picture/);
      const data = fs.readFileSync(path.join(out, 't_10.020.png')).toString('base64');
      const probe = await browser.load('about:blank');
      try {
        // The largest step in brightness from one pixel to the next across the title: a picture drawn smaller and
        // stretched to the still spreads each edge over more pixels.
        return await probe.evaluate(`(async () => {
          const image = new Image();
          image.src = 'data:image/png;base64,${data}';
          await image.decode();
          const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
          const g = canvas.getContext('2d');
          g.drawImage(image, 0, 0);
          const [x0, y0] = [Math.round(image.width * 0.36), Math.round(image.height * 0.12)];
          const box = g.getImageData(x0, y0, Math.round(image.width * 0.28), Math.round(image.height * 0.18));
          const light = (i) => 0.299 * box.data[i] + 0.587 * box.data[i + 1] + 0.114 * box.data[i + 2];
          let most = 0;
          for (let y = 0; y < box.height; y++) for (let x = 0; x + 1 < box.width; x++) {
            const i = (y * box.width + x) * 4;
            most = Math.max(most, Math.abs(light(i + 4) - light(i)));
          }
          return { most, width: image.width };
        })()`);
      } finally {
        await probe.close();
      }
    };
    const one = await sharpest(1);
    const two = await sharpest(2);
    assert.equal(one.width, 640);
    assert.equal(two.width, 1280);
    assert.ok(one.most > 150, `the title's edge at scale 1: ${one.most}`);
    assert.ok(two.most > one.most * 0.8, `the title's edge at scale 2 (${two.most}) is as sharp as at scale 1 (${one.most})`);
  });

  it('plays from the first scene to the last', { ...T, timeout: 60_000 }, async () => {
    assert.ok(await page.waitFor(`${TITLE} === 'Dawn'`, 10_000), String(await page.evaluate(TITLE)));
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]')?.click()`);
    const seen = new Set();
    for (const title of ['Noon', 'Dusk', 'Night', 'The end']) {
      assert.ok(await page.waitFor(`${TITLE} === ${JSON.stringify(title)}`, 15_000), `${title}: ${await page.evaluate(TITLE)}`);
      seen.add(title);
    }
    assert.equal(seen.size, 4);
    assert.ok(!page.problems.some((problem) => /cuts in|not run/.test(problem)), page.problems.join('\n'));
  });

  it('exports a standalone HTML file that plays the film offline', { ...T, timeout: 60_000 }, async () => {
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click()`);
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    assert.ok(await page.waitFor(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog && !dialog.textContent.includes('Checking this browser');
    })()`, 10_000));
    await page.evaluate(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"][aria-pressed="true"]')`, 10_000));
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);
    assert.ok(await until(() => fs.existsSync(downloads) && fs.readdirSync(downloads).some((file) => file.endsWith('.html')), 20_000), 'an HTML file is saved');
    const file = path.join(downloads, fs.readdirSync(downloads).find((one) => one.endsWith('.html')));
    const html = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)[^"'\s)]+\.(js|css)\b/, 'no script or style is fetched from the network');
    const player = await browser.load(pathToFileURL(file).href, { ready: `typeof window.filmAudio === 'function' && !!document.querySelector('iframe')` });
    try {
      assert.ok(await player.waitFor(`${TITLE} === 'Dawn'`, 10_000));
      // The player's own button beside the frame.
      await player.evaluate(`[...document.querySelectorAll('button')].find((button) => button.textContent === 'Play')?.click()`);
      assert.ok(await player.waitFor(`${TITLE} === 'Noon'`, 15_000), String(await player.evaluate(TITLE)));
      assert.deepEqual(player.problems, []);
    } finally {
      await player.close();
    }
  });

  // The video is drawn frame by frame as stills are, each entrance over its picture at the video's own size.
  it('exports an MP4 whose frames show each entrance', { ...T, timeout: 300_000, skip: spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 ? false : 'no ffmpeg' }, async (t) => {
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    assert.ok(await page.waitFor(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog && !dialog.textContent.includes('Checking this browser');
    })()`, 10_000));
    const MP4 = `document.querySelector('[role="dialog"] button[aria-label="An MP4 video with its sound"]')`;
    if (!(await page.evaluate(`!!${MP4}`))) {
      await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      t.skip('this browser cannot make an MP4');
      return;
    }
    await page.evaluate(`${MP4}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] button[aria-label="An MP4 video with its sound"][aria-pressed="true"]')`, 10_000));
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);
    assert.ok(await until(() => fs.existsSync(downloads) && fs.readdirSync(downloads).some((file) => file.endsWith('.mp4')), 240_000, 500), 'an MP4 file is saved');
    const file = path.join(downloads, fs.readdirSync(downloads).find((one) => one.endsWith('.mp4')));
    // A file still being written grows; wait until its size holds.
    let size = -1;
    await until(() => {
      const now = fs.statSync(file).size;
      const still = now > 0 && now === size;
      size = now;
      return still;
    }, 20_000, 1000);
    const SIDE = [64, 36];
    const frameAt = (seconds) => {
      const made = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(seconds), '-i', file, '-frames:v', '1', '-vf', `scale=${SIDE[0]}:${SIDE[1]}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
      assert.equal(made.status, 0, String(made.stderr));
      return ([x, y]) => {
        const i = (Math.min(SIDE[1] - 1, Math.floor(y * SIDE[1])) * SIDE[0] + Math.min(SIDE[0] - 1, Math.floor(x * SIDE[0]))) * 3;
        return [made.stdout[i], made.stdout[i + 1], made.stdout[i + 2]];
      };
    };
    const near = (rgb, hex) => [1, 3, 5].every((at, i) => Math.abs(rgb[i] - parseInt(hex.slice(at, at + 2), 16)) <= 16);
    // The fade: Noon's sky over Dawn's, neither yet.
    const fade = frameAt(2.8)([0.95, 0.05]);
    assert.ok(!near(fade, '#2d3a4e') && !near(fade, '#6fa3c7') && fade[2] > 0x4e && fade[2] < 0xc7, `fade ${fade}`);
    // The push: Dusk comes in from the right, Noon goes out to the left.
    const push = frameAt(5.3);
    assert.ok(near(push([0.05, 0.05]), '#6fa3c7') && near(push([0.95, 0.05]), '#c2674a'), `push ${push([0.05, 0.05])} ${push([0.95, 0.05])}`);
    // The wipe: Night from the left over Dusk.
    const wipe = frameAt(7.9);
    assert.ok(near(wipe([0.05, 0.05]), '#0d1520') && near(wipe([0.95, 0.05]), '#c2674a'), `wipe ${wipe([0.05, 0.05])} ${wipe([0.95, 0.05])}`);
    // The iris: The end's sky in a circle in the middle, Night's round it.
    const iris = frameAt(10.5);
    assert.ok(near(iris([0.5, 0.45]), '#4a3b6b') && near(iris([0.02, 0.05]), '#0d1520'), `iris ${iris([0.5, 0.45])} ${iris([0.02, 0.05])}`);
  });
});

// Painted scenes: the FX backdrops of test-artifacts/motion/painted (a valley at sunrise, and a sea of cloud drawn by a
// fragment shader), live and playing, the same still twice, the flat stand-ins where WebGL is off, and an HTML export.
describe(`${TYPE} painted backdrops`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page, downloads;
  const shots = screenshots();
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const source = path.join(import.meta.dirname, '..', 'test-artifacts', 'motion', 'painted-src');
  const painted = (label) => `(() => { const c = document.querySelector('[data-film-backdrop][data-label="${label}"]'); return !!c && c.isConnected && c.width > 100 && c.height > 50; })()`;
  const playheadAt = async (on, seconds, length) => {
    const bar = await on.evaluate(`(() => { const r = document.querySelector('[role="slider"][aria-label="Playhead"]').getBoundingClientRect(); return { x: r.x + r.width * ${seconds / length}, y: r.y + r.height / 2 }; })()`);
    await on.click(bar.x, bar.y);
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-painted-home');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-painted-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-painted-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Painted balloon', '--json']);
    url = new URL('index.html', publicUrl).href;
    const scenes = { v: 1, prompt: '2', stage: 'final', width: 1920, height: 1080, fps: 30, background: '#f6e7d2', scenes: [
      { id: 'field', name: 'Field', dur: 6, desc: 'A balloon lifts off a valley field at sunrise.' },
      { id: 'clouds', name: 'Clouds', dur: 5, desc: 'The balloon drifts over a sea of cloud drawn by a shader.' },
    ] };
    const css = '#stage { --ground: #f6e7d2; --main: #22303c; --second: #3d5566; --accent: #e2763f; --grass: #6f8f55; --cloth: #c8553d; --cloud: #fbf6ef; --flame: #ffb347; }\n' +
      '.ground { position: absolute; inset: 0; overflow: hidden; }\n.copy { position: absolute; color: var(--main); }\n.caption { margin: 0; font: 600 76px/1.05 Georgia, serif; }';
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Painted balloon', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/base.css', data: { kind: 'css', text: css } },
      ...fs.readdirSync(source).filter((name) => name.endsWith('.js')).sort()
        .map((name) => ({ op: 'set', path: 'modules/' + name, data: { kind: 'js', text: fs.readFileSync(path.join(source, name), 'utf8') } })),
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    browser = await launch();
    page = await browser.load(url, { ready: READY });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('paints the valley and its things on the backdrop, and keeps painting while it plays', T, async () => {
    assert.ok(await page.waitFor(painted('Valley at sunrise'), 20_000), 'the valley backdrop is painted');
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-film-thing]:not([style*="display: none"])').length === 2`, 5_000), 'the windmill and the balloon each stand in for a row');
    await shots(page, 'painted-field.png');
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]').click()`);
    assert.ok(await page.waitFor(`Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow')) > 1`, 10_000), 'it plays');
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click()`);
    assert.ok(await page.waitFor(painted('Valley at sunrise'), 5_000));
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });

  it('runs the cloud sea’s shader step among its paints', T, async () => {
    await playheadAt(page, 8.25, 11);
    assert.ok(await page.waitFor(painted('Cloud sea'), 10_000), 'the cloud backdrop is painted');
    assert.ok(await page.waitFor(`typeof FX === 'object' && FX.flat === false && document.querySelector('.caption')?.textContent === 'Above the weather'`, 5_000));
    await shots(page, 'painted-clouds.png');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });

  it('draws the same still twice, byte for byte', { ...T, timeout: 180_000 }, async () => {
    const bytes = [];
    for (const n of [1, 2]) {
      const out = tmpDir('motion-painted-stills-' + n);
      const made = await run.run(['stills', root, '--at', '2.5,8.25', '--scale', '0.5', '--out', out]);
      assert.equal(made.code, 0, made.stdout + made.stderr);
      bytes.push(['t_2.500.png', 't_8.250.png'].map((name) => fs.readFileSync(path.join(out, name))));
    }
    assert.ok(bytes[0][0].equals(bytes[1][0]), 'the valley still is the same');
    assert.ok(bytes[0][1].equals(bytes[1][1]), 'the cloud still is the same');
  });

  it('paints the flat stand-ins without WebGL, and shows no name card', T, async () => {
    const flat = await launch({ args: ['--disable-gpu', '--disable-software-rasterizer'] });
    try {
      const plain = await flat.load(url, { ready: READY });
      assert.ok(await plain.waitFor(`typeof FX === 'object' && FX.flat === true`, 20_000), 'FX says it is flat');
      assert.ok(await plain.waitFor(painted('Valley at sunrise'), 20_000));
      await playheadAt(plain, 8.25, 11);
      assert.ok(await plain.waitFor(painted('Cloud sea'), 10_000), 'the cloud sea is painted without its shader');
      assert.ok(await plain.waitFor(`document.querySelector('.caption')?.textContent === 'Above the weather'`, 5_000), 'the scene, not its name card');
      await shots(plain, 'painted-clouds-flat.png');
      assert.deepEqual(plain.problems.filter((p) => !p.includes('/favicon.ico')), []);
    } finally {
      await flat.close();
    }
  });

  it('exports one HTML file that paints the backdrops offline', T, async () => {
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    assert.ok(await page.waitFor(`(() => { const d = document.querySelector('[role="dialog"]'); return d && !d.textContent.includes('Checking this browser'); })()`, 10_000));
    await page.evaluate(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] button[aria-label="One HTML file that plays the animation offline"][aria-pressed="true"]')`, 10_000));
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);
    const file = path.join(downloads, 'Painted balloon.html');
    assert.ok(await until(() => fs.existsSync(file), 30_000), 'the HTML file is saved');
    const player = await browser.load(pathToFileURL(file).href, { ready: `!!document.querySelector('iframe')` });
    try {
      assert.ok(await player.waitFor(painted('Valley at sunrise'), 20_000), 'the exported player paints the backdrop');
      await shots(player, 'painted-export.png');
      assert.deepEqual(player.problems, []);
    } finally {
      await player.close();
    }
  });
});

// The band: a current-format film's tracks play their own instruments in the editor, and the band's chains do what the
// score asks of them (a tape stop halts a track and the next note comes back, a filter move darkens it, the kick pumps
// the others), the same every render. The chains are rendered offline from the audio package itself.
describe(`${TYPE} band`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, browser, page, lab;
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'entrances', 'db');
  const PLAYING = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const RENDER = `async (data, seconds) => {
    const { playScore, identityTimeline, createMasterBus, setNormalization, createScoreSession, scheduleSound } = window.audio;
    const rate = 48000;
    const context = new OfflineAudioContext(2, Math.round(rate * seconds), rate);
    const played = playScore(data, identityTimeline(seconds));
    const master = createMasterBus(context);
    setNormalization(master, 1);
    const session = createScoreSession(master, { master: played.master, speech: null, duration: played.duration, origin: 0, rate: 1, band: played.band ?? null });
    for (const heard of played.sounds) scheduleSound(session.bus, heard.patch, heard.sound, session.contextTime(heard.at));
    const buffer = await context.startRendering();
    return [buffer.getChannelData(0), buffer.getChannelData(1)];
  }`;
  // Measures over a stretch of a render: its level, how bright it is (the level of its slope over its level), and its
  // level after another render is taken from it.
  const MEASURE = `(channels, from, to, other) => {
    const [a, b] = [Math.round(from * 48000), Math.round(to * 48000)];
    let sum = 0, slope = 0;
    for (const channel of channels) {
      for (let i = a; i < b; i++) {
        const value = other ? channel[i] - other[channels.indexOf(channel)][i] : channel[i];
        sum += value * value;
        if (i > a) { const before = other ? channel[i - 1] - other[channels.indexOf(channel)][i - 1] : channel[i - 1]; slope += (value - before) ** 2; }
      }
    }
    const n = (b - a) * channels.length;
    return { rms: Math.sqrt(sum / n), bright: Math.sqrt(slope / Math.max(sum, 1e-20)) };
  }`;
  const note = (t, track, patch, more = {}) => ({ t, dur: 0.5, kind: 'note', patch, track, midi: 60, vel: 100, ...more });
  const score = (events, master = {}) => ({ events, master: { gain: -6, fadeOut: 0, ...master }, tempo: { bpm: 120, t0: 0 } });

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-band-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-band-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-band-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    browser = await launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    page = await browser.load(new URL('index.html', publicUrl).href, { ready: PLAYING });
    const { build } = await import('esbuild');
    const bundled = await build({
      stdin: { contents: `export * from './packages/motion-audio/src/index.ts';`, resolveDir: repoRoot, loader: 'ts' },
      bundle: true,
      format: 'iife',
      globalName: 'audio',
      // A page from about:blank has no module URL of its own to resolve files against; nothing here fetches one.
      define: { 'import.meta.url': '"file:///audio/"' },
      write: false,
      logLevel: 'error',
    });
    lab = await browser.load('about:blank');
    await lab.evaluate(bundled.outputFiles[0].text + `; window.render = ${RENDER}; window.measure = ${MEASURE}; true`);
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('plays each track’s notes from samples of their own instruments', { ...T, timeout: 60_000 }, async () => {
    await page.evaluate(`(() => {
      window.__band = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const buffer = this.buffer;
        let peak = 0;
        if (buffer) for (let c = 0; c < buffer.numberOfChannels; c++) for (const v of buffer.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
        window.__band.push({ seconds: buffer ? buffer.duration : 0, peak });
        return start.apply(this, args);
      };
    })()`);
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Unmute"]')?.click()`);
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]')?.click()`);
    // Dawn: three strings on the pad, then the rhodes; Noon: two flute notes, a punch and a smack.
    assert.ok(
      await page.waitFor(`window.__band.filter((one) => one.peak > 0.05 && one.seconds > 0.2).length >= 7`, 20_000),
      JSON.stringify(await page.evaluate(`window.__band`)),
    );
    assert.ok(!page.problems.some((problem) => /error|NaN/i.test(problem)), page.problems.join('\n'));
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click()`);
  });

  it('halts a track at a tape stop and plays its next note whole', T, async () => {
    const level = await lab.evaluate(`(async () => {
      const out = await render(${JSON.stringify(score([note(0, 'bass', 'synbass', { dur: 3, midi: 45 }), note(1, 'bass', 'stop', { dur: 0.4 }), note(2, 'bass', 'synbass', { dur: 1, midi: 45 })]))}, 3.5);
      return [measure(out, 0.4, 0.9).rms, measure(out, 1.5, 1.95).rms, measure(out, 2.2, 2.7).rms];
    })()`);
    const [before, stopped, next] = level;
    assert.ok(before > 0.01, `before the stop: ${level}`);
    assert.ok(stopped < before / 300, `after the stop: ${level}`);
    assert.ok(next > before / 3, `the next note: ${level}`);
  });

  it('darkens a track under a filter move', T, async () => {
    const [open, shut] = await lab.evaluate(`(async () => {
      const chord = [48, 55, 60, 64].map((midi) => (${JSON.stringify(note(0, 'keys', 'saw', { dur: 4 }))} && { ...${JSON.stringify(note(0, 'keys', 'saw', { dur: 4 }))}, midi }));
      const open = await render({ ...${JSON.stringify(score([]))}, events: chord }, 4);
      const shut = await render({ ...${JSON.stringify(score([]))}, events: [...chord, ${JSON.stringify(note(1, 'keys', 'filter', { vel: 10, dur: 0.2 }))}] }, 4);
      return [measure(open, 2.5, 3.5), measure(shut, 2.5, 3.5)];
    })()`);
    assert.ok(shut.bright < open.bright / 3, `brightness ${open.bright} → ${shut.bright}`);
    assert.ok(shut.rms > 0.0005, `still heard: ${shut.rms}`);
  });

  it('pumps the other tracks at each kick when the master asks', T, async () => {
    const events = [note(0, 'pad', 'strings', { dur: 4, midi: 57 }), note(0, 'pad', 'strings', { dur: 4, midi: 64 }), ...[1, 2, 3].map((t) => note(t, 'drums', 'kick', { midi: 0, vel: 120 }))];
    const [still, after] = await lab.evaluate(`(async () => {
      const off = await render(${JSON.stringify(score(events))}, 4);
      const on = await render(${JSON.stringify(score(events, { pump: 9 }))}, 4);
      return [measure(on, 0.3, 0.95, off).rms, measure(on, 1, 1.25, off).rms];
    })()`);
    assert.ok(after > 0.002, `the pump: ${after}`);
    assert.ok(still < after / 20, `before the first kick: ${still} vs ${after}`);
  });

  it('renders the same band twice to the same sound', T, async () => {
    const events = [note(0, 'keys', 'piano', { dur: 1 }), note(0.5, 'drums', 'snare', { midi: 0 }), note(0, 'fx', 'whoosh', { midi: 0, dur: 1 }), note(0, 'air', 'rain', { midi: 0, dur: 3 }), note(0.2, 'lead', 'brass', { params: { bend: -200 } })];
    const difference = await lab.evaluate(`(async () => {
      const data = ${JSON.stringify(score(events, { pump: 4 }))};
      const [first, second] = [await render(data, 3), await render(data, 3)];
      let most = 0, peak = 0;
      for (let c = 0; c < 2; c++) for (let i = 0; i < first[c].length; i++) { most = Math.max(most, Math.abs(first[c][i] - second[c][i])); peak = Math.max(peak, Math.abs(first[c][i])); }
      return { most, peak };
    })()`);
    assert.ok(difference.peak > 0.05, JSON.stringify(difference));
    // Within a step of 16-bit sound: the browser's own compressor is all that may differ.
    assert.ok(difference.most <= 1 / 32768, JSON.stringify(difference));
  });

  it('prints the band\'s levels for each scene in stills, as lines and in --json', { ...T, timeout: 180_000 }, async () => {
    const out = tmpDir('motion-band-stills');
    const stills = await run.run(['stills', root, '--at', '1', '--out', out], { timeout: 150_000 });
    assert.equal(stills.code, 0, stills.stdout + stills.stderr);
    const lines = stills.stdout.split('\n').filter((line) => line.startsWith('levels '));
    assert.deepEqual(lines.map((line) => line.split(' ')[1]), ['dawn', 'noon', 'dusk', 'night', 'end'], stills.stdout);
    for (const line of lines) assert.match(line, /^levels \w+ [\d.]+-[\d.]+s: all [+-]?\d+ dB; \w+ [+-]?\d+ \(loudest [+-]?\d+\)/, line);
    // Noon is where the drums play: they are heard there and nowhere else.
    assert.match(lines[1], / drums -?\d+ \(loudest/);
    for (const line of [lines[0], lines[2], lines[3], lines[4]]) assert.doesNotMatch(line, /drums/);
    const json = await run.run(['stills', root, '--at', '1', '--out', out, '--json'], { timeout: 150_000 });
    assert.equal(json.code, 0, json.stdout + json.stderr);
    assert.deepEqual(json.json.levels.map((scene) => [scene.scene, scene.at, scene.dur]), [['dawn', 0, 2.5], ['noon', 2.5, 2.5], ['dusk', 5, 2.5], ['night', 7.5, 2.5], ['end', 10, 2.5]]);
    assert.equal(json.json.levels[1].tracks.drums.length, 2);
    assert.equal(json.json.stills[0].file, path.join(out, 't_1.000.png'));
  });
});

// The timeline in film mode: the ruler and filmstrip, zoom, the transition row writing what the entrance was and is
// to recut.json, hiding a scene and bringing it back, and (with ffmpeg) moving and deleting video scenes, each one
// undo step.
describe(`${TYPE} timeline`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page;
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'entrances', 'db');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const recut = () => (fs.existsSync(docPath(root, 'modules/recut.json')) ? JSON.parse(readDoc(root, 'modules/recut.json').text) : null);
  const recutScenes = () => recut()?.scenes ?? [];
  const blur = () => page.evaluate(`document.activeElement?.blur?.()`);
  const shot = screenshots();

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-rows-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-rows-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-rows-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-transition]').length === 4`, 20_000), 'the transition row has the four entrances');
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('shows the film mode: tools under the stage, the play row, the ruler and the filmstrip', { ...T, skip: browserSkip }, async () => {
    const layout = JSON.parse(await page.evaluate(`JSON.stringify({
      tools: [...document.querySelectorAll('[data-edit-tools] button[aria-label]')].map((b) => b.getAttribute('aria-label')),
      row: [...document.querySelectorAll('[data-play-row] button[aria-label]')].map((b) => b.getAttribute('aria-label')),
      ruler: Boolean(document.querySelector('[data-timeline-ruler]')),
      strips: document.querySelectorAll('[data-filmstrip]').length,
      bars: [...document.querySelectorAll('[data-video-transport]')].map((bar) => bar.getAttribute('aria-label')),
    })`));
    assert.deepEqual(layout.tools, ['Add video or photo', 'Add title', 'Add shape', 'Split at playhead', 'Delete scene', 'Comment']);
    assert.deepEqual(layout.row.slice(0, 3), ['Previous cut', 'Play', 'Next cut']);
    assert.ok(layout.row.includes('Zoom in') && layout.row.includes('Zoom out'), JSON.stringify(layout.row));
    assert.ok(layout.ruler, 'the ruler is drawn');
    assert.equal(layout.strips, 5);
    assert.deepEqual(layout.bars, ['Actions', 'Playback']);

    // The timeline's top edge: the arrow keys make the filmstrip taller, a step at a time.
    const HANDLE = `document.querySelector('[role="separator"][aria-label="Timeline height"]')`;
    const height = Number(await page.evaluate(`${HANDLE}.getAttribute('aria-valuenow')`));
    await page.evaluate(`${HANDLE}.focus()`);
    await page.press('ArrowUp');
    assert.ok(await page.waitFor(`Number(${HANDLE}.getAttribute('aria-valuenow')) === ${height + 8}`, 5_000));
    await page.press('ArrowDown');
    assert.ok(await page.waitFor(`Number(${HANDLE}.getAttribute('aria-valuenow')) === ${height}`, 5_000));
    await blur();
  });

  it('zooms the timeline in to half again its width and back to the whole film', { ...T, skip: browserSkip }, async () => {
    const ROWS = `document.querySelector('[data-timeline-rows]')`;
    const ratio = `${ROWS}.getBoundingClientRect().width / document.querySelector('[data-timeline-window]').getBoundingClientRect().width`;
    assert.equal(await page.evaluate(`${ROWS}.style.width`), '100%');
    await page.evaluate(`document.querySelector('button[aria-label="Zoom in"]').click()`);
    assert.ok(await page.waitFor(`${ROWS}.style.width === '150%'`, 5_000));
    assert.ok(Math.abs((await page.evaluate(ratio)) - 1.5) < 0.01);
    await page.evaluate(`document.querySelector('button[aria-label="Zoom out"]').click()`);
    assert.ok(await page.waitFor(`${ROWS}.style.width === '100%'`, 5_000));
    assert.equal(await page.evaluate(`document.querySelector('button[aria-label="Zoom out"]').getAttribute('aria-disabled')`), 'true');
  });

  // 2026-12-02: zoomed in, a bar over the timeline shows the whole film with the part in view; its keys move that part.
  it('shows the whole film over the zoomed timeline, and moves the part in view from it', { ...T, skip: browserSkip }, async () => {
    const BAR = `document.querySelector('[data-timeline-overview]')`;
    const WINDOW = `document.querySelector('[data-overview-window]')`;
    const ROWS = `document.querySelector('[data-timeline-rows]')`;
    const WIN = `document.querySelector('[data-timeline-window]')`;
    assert.equal(await page.evaluate(`Boolean(${BAR})`), false, 'not while the whole film shows');
    await page.evaluate(`document.querySelector('button[aria-label="Zoom in"]').click()`);
    await page.evaluate(`document.querySelector('button[aria-label="Zoom in"]').click()`);
    assert.ok(await page.waitFor(`${BAR} && ${WINDOW}?.getAttribute('aria-label') === 'Part in view'`, 5_000), 'the bar shows once zoomed in');
    const before = JSON.parse(await page.evaluate(`JSON.stringify({ now: Number(${WINDOW}.getAttribute('aria-valuenow')), max: Number(${WINDOW}.getAttribute('aria-valuemax')), share: ${WINDOW}.getBoundingClientRect().width / ${BAR}.getBoundingClientRect().width, zoom: ${ROWS}.getBoundingClientRect().width / ${WIN}.getBoundingClientRect().width })`));
    assert.equal(before.now, 0);
    assert.ok(before.max > 0);
    assert.ok(Math.abs(before.share - 1 / before.zoom) < 0.02, JSON.stringify(before));
    await page.evaluate(`${WINDOW}.focus()`);
    await page.press('End');
    assert.ok(await page.waitFor(`Number(${WINDOW}?.getAttribute('aria-valuenow')) === ${before.max}`, 5_000), 'End shows the end of the film');
    const scrolled = await page.evaluate(`Math.round(${ROWS}.getBoundingClientRect().right - ${WIN}.getBoundingClientRect().right)`);
    assert.ok(Math.abs(scrolled) <= 1, `the rows end at the window's edge (${scrolled})`);
    await shot(page, 'timeline-overview.png');
    await page.press('Home');
    assert.ok(await page.waitFor(`Number(${WINDOW}?.getAttribute('aria-valuenow')) === 0`, 5_000), 'Home goes back to the start');
    await blur();
    for (let i = 0; i < 6 && (await page.evaluate(`document.querySelector('button[aria-label="Zoom out"]').getAttribute('aria-disabled')`)) !== 'true'; i++) {
      await page.evaluate(`document.querySelector('button[aria-label="Zoom out"]').click()`);
    }
    assert.ok(await until(async () => !(await page.evaluate(`Boolean(${BAR})`)), 5_000), 'the bar goes once the whole film shows again');
  });

  it('changes an entrance from the transition row, keeping what it was, and undoes it', { ...T, skip: browserSkip }, async () => {
    const NOON = `document.querySelector('[data-transition][aria-label^="Noon "]')`;
    assert.equal(await page.evaluate(`${NOON}.getAttribute('aria-label')`), 'Noon fades in over 0.6 seconds');
    await page.evaluate(`${NOON}.click()`);
    const WIPE = `[...document.querySelectorAll('[role="menuitemcheckbox"]')].find((item) => item.textContent.startsWith('Wipe'))`;
    assert.ok(await page.waitFor(WIPE, 5_000), 'the row offers the kinds');
    await page.evaluate(`${WIPE}.click()`);
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json is written');
    assert.deepEqual(recutScenes(), [{ id: 'noon', enter: { was: 'fade', v: 'wipe' } }]);
    assert.ok(await page.waitFor(`${NOON}?.getAttribute('aria-label') === 'Noon wipes in over 0.6 seconds'`, 20_000), 'the stage plays the pick');

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'undo takes the pick away');
    assert.ok(await page.waitFor(`${NOON}?.getAttribute('aria-label') === 'Noon fades in over 0.6 seconds'`, 20_000));
  });

  it('hides a scene from the properties panel, and the note’s Undo brings it back', { ...T, skip: browserSkip }, async () => {
    const NEXT = `document.querySelector('[data-play-row] button[aria-label="Next cut"]')`;
    await page.evaluate(`${NEXT}.click()`);
    await page.evaluate(`${NEXT}.click()`);
    assert.ok(await page.waitFor(`Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow')) === 5`, 5_000), 'Next cut goes to the third scene');
    if (!(await page.evaluate(`Boolean(document.querySelector('[data-video-panel]'))`))) await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    const HIDE = `[...document.querySelectorAll('[data-video-panel] button')].find((b) => b.textContent.trim() === 'Hide scene')`;
    assert.ok(await page.waitFor(HIDE, 10_000), 'the scene can be hidden');
    await page.evaluate(`${HIDE}.click()`);
    assert.ok(await until(() => recutScenes().some((entry) => entry.gone !== undefined), 10_000), 'recut.json hides the scene');
    assert.deepEqual(recutScenes(), [{ id: 'dusk', gone: { was: 2.5 } }]);
    assert.ok(await page.waitFor(`document.querySelectorAll('[aria-label="Scenes"] > [role="listitem"]').length === 4`, 20_000), 'four scenes play');
    assert.ok(await page.waitFor(`document.querySelector('[data-toolbar-note]')?.textContent.startsWith('Dusk hidden')`, 5_000));
    assert.ok(await page.evaluate(`Boolean(document.querySelector('[data-hidden-mark="dusk"][aria-label="Show Dusk"]'))`), 'the timeline marks where it was');
    assert.ok(await page.evaluate(`Boolean(document.querySelector('[data-hidden-scenes] button[aria-label="Show Dusk"]'))`), 'the panel lists it');

    await page.evaluate(`[...document.querySelectorAll('[data-toolbar-note] button')].find((b) => b.textContent === 'Undo').click()`);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'undo shows it again');
    assert.ok(await page.waitFor(`document.querySelectorAll('[aria-label="Scenes"] > [role="listitem"]').length === 5`, 20_000));
  });

  // The playhead `seconds` into the 12.5 s film, by a click on its bar; the panel open on the scene there.
  const playheadAt = async (seconds) => {
    const PLAYHEAD = `document.querySelector('[role="slider"][aria-label="Playhead"]')`;
    const bar = await page.evaluate(`(() => { const r = ${PLAYHEAD}.getBoundingClientRect(); return { x: r.x + r.width * ${seconds / 12.5}, y: r.y + r.height / 2 }; })()`);
    await page.click(bar.x, bar.y);
    // The slider gives whole seconds.
    assert.ok(await page.waitFor(`Number(${PLAYHEAD}?.getAttribute('aria-valuenow')) === ${Math.floor(seconds)}`, 5_000), 'the playhead is where it was put');
    if (!(await page.evaluate(`Boolean(document.querySelector('[data-video-panel]'))`))) await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
  };
  const typeInto = async (field, text) => {
    assert.ok(await page.waitFor(`document.querySelector('${field}')`, 10_000), `${field} is there`);
    await page.evaluate(`(() => { const f = document.querySelector('${field}'); f.focus(); f.select(); })()`);
    await page.cdp('Input.insertText', { text });
    await page.press('Enter');
  };
  const SCENES = `document.querySelectorAll('[aria-label="Scenes"] > [role="listitem"]').length`;

  // 2026-12-02: a set length comes off again with Reset, and the record is gone.
  it('resets a length set in the properties panel', { ...T, skip: browserSkip }, async () => {
    await playheadAt(6.25);
    await typeInto('[data-video-panel] input[aria-label="Length"]', '3');
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json is written');
    assert.deepEqual(recutScenes(), [{ id: 'dusk', dur: { was: 2.5, v: 3 } }]);
    const RESET = `document.querySelector('[data-video-panel] button[aria-label="Reset length"]')`;
    assert.ok(await page.waitFor(RESET, 20_000), 'the length has a Reset');
    await page.evaluate(`${RESET}.click()`);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'Reset takes it back');
    assert.ok(await page.waitFor(`!${RESET}`, 20_000));
    await blur();
  });

  // 2026-12-02: drawn scenes trim and split through recut.json; parts cut from one scene join again from its menu.
  it('trims a drawn scene from the properties panel, splits it at the playhead, joins the parts, and undoes each', { ...T, skip: browserSkip }, async () => {
    await playheadAt(6.25);
    await typeInto('[data-video-panel] input[aria-label="Start"]', '0.5');
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json trims the scene');
    assert.deepEqual(recutScenes(), [{ id: 'dusk', trim: { was: 2.5, from: 0.5, to: 2.5 } }]);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] input[aria-label="Length"]')?.value === '2'`, 20_000), 'the scene plays 2 seconds');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'undo takes the trim back');
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] input[aria-label="Length"]')?.value === '2.5'`, 20_000));

    await playheadAt(6.25);
    const SPLIT = `document.querySelector('[data-edit-tools] button[aria-label="Split at playhead"]')`;
    assert.ok(await page.waitFor(`${SPLIT}?.getAttribute('aria-disabled') !== 'true'`, 10_000), 'a drawn scene can be split');
    await page.evaluate(`${SPLIT}.click()`);
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json splits the scene');
    const [part] = recutScenes();
    assert.equal(part.id, 'dusk-part2');
    assert.equal(part.split.of, 'dusk');
    assert.equal(part.split.was, 2.5);
    assert.ok(Math.abs(part.split.at - 1.25) < 0.15, JSON.stringify(part));
    assert.ok(await page.waitFor(`${SCENES} === 6`, 20_000), 'six scenes play');

    const MENU = `document.querySelector('[data-scene-menu="3"]')`;
    assert.ok(await page.waitFor(MENU, 10_000));
    const at = await page.evaluate(`(() => { const r = ${MENU}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.click(at.x, at.y);
    const JOIN = `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Join with previous part')`;
    assert.ok(await page.waitFor(JOIN, 10_000), 'the second part joins the first');
    assert.equal(await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.trim() === 'Join with next part')`), false);
    await page.evaluate(`${JOIN}.click()`);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'joined: nothing left to record');
    assert.ok(await page.waitFor(`${SCENES} === 5`, 20_000));

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'undo cuts it again');
    assert.ok(await page.waitFor(`${SCENES} === 6`, 20_000));
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'undo takes the split back');
    assert.ok(await page.waitFor(`${SCENES} === 5`, 20_000));
  });

  // 2026-12-02: a trimmed Start or End has a Reset that puts back what was cut from that end.
  it('puts back what a trim cut from either end with its Reset', { ...T, skip: browserSkip }, async () => {
    await playheadAt(6.25);
    const START = `document.querySelector('[data-video-panel] button[aria-label="Reset Start"]')`;
    const END = `document.querySelector('[data-video-panel] button[aria-label="Reset End"]')`;
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] input[aria-label="Start"]')`, 10_000));
    assert.equal(await page.evaluate(`!!${START} || !!${END}`), false, 'nothing is cut, so no Reset');
    await typeInto('[data-video-panel] input[aria-label="Start"]', '0.5');
    assert.ok(await until(() => recutScenes().length === 1, 10_000));
    assert.ok(await page.waitFor(START, 20_000), 'the trimmed start has a Reset');
    assert.equal(await page.evaluate(`!!${END}`), false);
    await typeInto('[data-video-panel] input[aria-label="End"]', '2');
    assert.ok(await until(() => recutScenes()[0]?.trim?.to === 2, 10_000), JSON.stringify(recutScenes()));
    assert.ok(await page.waitFor(END, 20_000), 'the trimmed end has a Reset');
    await shot(page, 'trim-resets.png');
    await page.evaluate(`${START}.click()`);
    assert.ok(await until(() => recutScenes()[0]?.trim?.from === 0, 10_000), JSON.stringify(recutScenes()));
    assert.ok(await page.waitFor(`!${START} && ${END}`, 20_000));
    await page.evaluate(`${END}.click()`);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'both ends back: nothing to record');
    assert.ok(await page.waitFor(`!${START} && !${END}`, 20_000));
    await blur();
  });

  // 2026-12-02: a speed typed in the panel sets the scene's length to match, and Reset length takes it off.
  it('plays a scene at a speed typed in the properties panel', { ...T, skip: browserSkip }, async () => {
    await playheadAt(6.25);
    await typeInto('[data-video-panel] input[aria-label="Speed"]', '1.25');
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json is written');
    assert.deepEqual(recutScenes(), [{ id: 'dusk', dur: { was: 2.5, v: 2 } }]);
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] input[aria-label="Length"]')?.value === '2'`, 20_000), 'the length follows');
    await shot(page, 'speed-typed.png');
    const RESET = `document.querySelector('[data-video-panel] button[aria-label="Reset length"]')`;
    assert.ok(await page.waitFor(RESET, 20_000));
    await page.evaluate(`${RESET}.click()`);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'Reset takes the speed off with the length');
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] input[aria-label="Speed"]')?.value.startsWith('1')`, 20_000));
    await blur();
  });

  // 2026-12-02: a later part of a split scene comes on with a cut of its own; a pick in the panel brings it on another way.
  it('brings the second part of a split scene on with a transition picked for it, and undoes the pick', { ...T, skip: browserSkip }, async () => {
    await playheadAt(6.25);
    const SPLIT = `document.querySelector('[data-edit-tools] button[aria-label="Split at playhead"]')`;
    assert.ok(await page.waitFor(`${SPLIT}?.getAttribute('aria-disabled') !== 'true'`, 10_000));
    await page.evaluate(`${SPLIT}.click()`);
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json splits the scene');
    assert.ok(await page.waitFor(`${SCENES} === 6`, 20_000));

    await playheadAt(7);
    const PICK = `document.querySelector('[data-video-panel] [aria-label="Transition"]')`;
    assert.ok(await page.waitFor(`${PICK}?.textContent.includes('Cut')`, 20_000), 'the second part has a transition, a cut of its own');
    const box = await page.evaluate(`(() => { const r = ${PICK}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await page.click(box.x, box.y);
    const FADE = `[...document.querySelectorAll('[role="option"]')].find((option) => option.textContent.trim().startsWith('Fade'))`;
    assert.ok(await page.waitFor(FADE, 5_000), 'the kinds are offered');
    await page.evaluate(`${FADE}.click()`);
    assert.ok(await until(() => recutScenes()[0]?.enter?.v === 'fade', 10_000), JSON.stringify(recutScenes()));
    assert.deepEqual(recutScenes()[0].enter, { was: 'cut', v: 'fade' });
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-transition]').length === 5`, 20_000), 'the stage plays the part’s entrance');
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-transition]')].some((b) => /^Dusk fades in over /.test(b.getAttribute('aria-label')))`, 5_000));
    await shot(page, 'piece-entrance.png');

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 1 && recutScenes()[0].enter === undefined, 10_000), 'undo takes the pick away');
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-transition]').length === 4`, 20_000));
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000), 'undo takes the split back');
    assert.ok(await page.waitFor(`${SCENES} === 5`, 20_000));
  });

  // 2026-12-02: a scene's edge dragged near the length of a plain speed stops there; with Cmd or Ctrl held it does not.
  it('draws a dragged scene edge to the length of half speed, unless Cmd or Ctrl is held', { ...T, skip: browserSkip }, async () => {
    const EDGE = `document.querySelector('[role="slider"][aria-label="Length of scene 3"]')`;
    assert.ok(await page.waitFor(EDGE, 20_000), 'Dusk has an edge');
    const modifiers = process.platform === 'darwin' ? 4 : 2;
    const dragEdge = async (to, held, name) => {
      const edge = await page.evaluate(`(() => { const r = ${EDGE}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      const pps = await page.evaluate(`(() => { const r = document.querySelector('[aria-label="Scenes"]').getBoundingClientRect(); return r.width / 12.5; })()`);
      const toX = edge.x - (2.5 - to) * pps;
      const mods = held ? modifiers : 0;
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x, y: edge.y });
      await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: edge.x, y: edge.y, button: 'left', buttons: 1, clickCount: 1, modifiers: mods });
      for (let n = 1; n <= 12; n++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.x + ((toX - edge.x) * n) / 12, y: edge.y, button: 'left', buttons: 1, modifiers: mods });
      const shown = Number(await page.evaluate(`${EDGE}.getAttribute('aria-valuenow')`));
      await shot(page, name);
      await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: edge.y, button: 'left', buttons: 0, clickCount: 1, modifiers: mods });
      return shown;
    };
    // 4.94 s is a few pixels short of 5 s, Dusk's length at half speed (double speed, 1.25 s, is under its shortest).
    assert.equal(await dragEdge(4.94, false, 'edge-snaps.png'), 5, 'the edge sits on 5 s');
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json is written');
    assert.deepEqual(recutScenes(), [{ id: 'dusk', dur: { was: 2.5, v: 5 } }]);
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000));
    assert.ok(await page.waitFor(`${EDGE}?.getAttribute('aria-valuenow') === '2.5'`, 20_000));

    await dragEdge(4.94, true, 'edge-free.png');
    assert.ok(await until(() => recutScenes().length === 1, 10_000), 'recut.json is written');
    const v = recutScenes()[0].dur.v;
    assert.ok(v !== 5 && Math.abs(v - 4.94) < 0.06, JSON.stringify(recutScenes()));
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => recutScenes().length === 0, 10_000));
  });
});

// Video scenes on the timeline: moving one a place later from its menu and back with undo, and deleting one from the
// tools under the stage with the note's Undo. The clip is made with ffmpeg; without it these are skipped.
describe(`${TYPE} timeline video scenes`, { skip: skip() || (browserSkip && 'no Chrome') || ffmpegSkip }, () => {
  let run, root, url, browser, page;
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const A = 'video-aaaaaa';
  const B = 'video-bbbbbb';
  const added = (id) => `const FROM = 0;
kit.scene("${id}", {
  init(kit) {
    kit.stage.append(kit.video("${id}.mp4", { sound: true, from: FROM, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain' }));
  },
  render() {},
});
`;
  const sceneIds = () => JSON.parse(readDoc(root, 'modules/scenes.json').text).scenes.map(({ id }) => id);
  const blur = () => page.evaluate(`document.activeElement?.blur?.()`);
  const shot = screenshots();
  // The stage has loaded the film as written now: the play row's Play can be pressed.
  const settled = () => page.waitFor(`document.querySelector('[data-play-row] button[aria-label="Play"]:not([disabled]), [data-play-row] button[aria-label="Pause"]:not([disabled])')`, 20_000);

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-moves-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-moves-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const clip = path.join(tmpDir('motion-moves-media'), 'clip.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', clip], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    root = path.join(tmpDir('motion-moves-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Moves', '--json']);
    url = new URL('index.html', publicUrl).href;
    const uploaded = await run.run(['upload', root, clip]);
    assert.equal(uploaded.code, 0, uploaded.stdout + uploaded.stderr);
    const [ref] = uploaded.stdout.trim().split('\n')[0].split('\t');
    const scenes = { ...SCENES_JSON, fonts: {}, palettes: [], scenes: [
      { id: A, name: 'Alpha', dur: 2 },
      { id: B, name: 'Beta', dur: 2 },
      { id: 'outro', name: 'Outro', dur: 2 },
    ] };
    const asset = { ref, mime: 'video/mp4', w: 320, h: 180 };
    const wrote = await run.run(['write-db', root, JSON.stringify([
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Moves', updatedAt: Date.now() } },
      { op: 'set', path: `assets/${A}.mp4`, data: asset },
      { op: 'set', path: `assets/${B}.mp4`, data: asset },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/base.css', data: { kind: 'css', text: BASE_CSS } },
      { op: 'set', path: `modules/scene-${A}.js`, data: { kind: 'js', text: added(A) } },
      { op: 'set', path: `modules/scene-${B}.js`, data: { kind: 'js', text: added(B) } },
      { op: 'set', path: 'modules/scene-outro.js', data: { kind: 'js', text: OUTRO_SCENE } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ])]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelector('[data-trim="start"][aria-label^="Start of Beta"]')`, 20_000), 'the page has read the video scenes');
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('moves a video scene a place later from its menu, and undoes the move', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    const center = (expression) => page.evaluate(`(() => { const r = ${expression}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    const ITEM = (label) => `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim().startsWith('${label}'))`;
    // A scene made by hand stays where it is.
    const outro = await center(`document.querySelector('button[aria-label="Outro, scene 3, scene options"]')`);
    await page.click(outro.x, outro.y);
    assert.ok(await page.waitFor(`document.querySelector('[role="menu"]')`, 10_000));
    assert.equal(await page.evaluate(`Boolean(${ITEM('Move earlier')})`), false);
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[role="menu"]')`, 5_000));
    const at = await center(`document.querySelector('button[aria-label="Alpha, scene 1, scene options"]')`);
    await page.click(at.x, at.y);
    assert.ok(await page.waitFor(ITEM('Move later'), 10_000), 'a video scene can move');
    assert.equal(await page.evaluate(`Boolean(${ITEM('Move earlier')})`), false, 'the first scene cannot go earlier');
    const later = await center(ITEM('Move later'));
    await page.click(later.x, later.y);
    assert.ok(await until(() => sceneIds()[0] === B, 10_000), 'scenes.json has the new order');
    assert.deepEqual(sceneIds(), [B, A, 'outro']);
    assert.ok(await page.waitFor(`document.querySelector('[data-toolbar-note]')?.textContent === 'Alpha moved before Outro'`, 5_000));

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'undo puts it back byte for byte');
    assert.ok(await page.waitFor(`document.querySelector('button[aria-label="Alpha, scene 1, scene options"]')`, 20_000), 'the timeline has the old order again');
    assert.ok(await settled());
  });

  // 2026-12-02: Alt+Shift+Left / Right move the scene at the playhead, and undo takes each move back. It runs while the
  // last test's undo toast still shows: a toast does not hold the page's keys.
  it('moves the video scene at the playhead later and back with Alt+Shift and the arrow keys', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    await blur();
    const PLAYHEAD = `Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'))`;
    let home = false;
    for (let i = 0; i < 10 && !home; i++) {
      await page.press('Home');
      home = await page.waitFor(`${PLAYHEAD} === 0`, 1_000);
    }
    assert.ok(home, 'the playhead is in Alpha');
    await page.press('ArrowRight', { alt: true, shift: true });
    assert.ok(await until(() => sceneIds()[1] === A, 10_000), 'Alpha moved a place later');
    assert.deepEqual(sceneIds(), [B, A, 'outro']);
    assert.ok(await settled());
    assert.ok(await page.waitFor(`${PLAYHEAD} >= 2 && ${PLAYHEAD} < 4`, 5_000), 'the playhead went with it');
    await page.press('ArrowLeft', { alt: true, shift: true });
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'and back');
    assert.ok(await settled());
    await page.press('z', UNDO);
    assert.ok(await until(() => sceneIds()[1] === A, 10_000), 'undo takes the second move back');
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'and the first');
    assert.ok(await settled());
  });

  // 2026-12-02: a card dragged along the strip moves its scene where the line shows, as one undo step.
  it('drags a video scene’s card past the next one, showing where it lands, and undoes the move', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    const CARD = (id) => `document.querySelector('[data-scene-drag="${id}"]')`;
    assert.ok(await page.waitFor(CARD(A), 20_000), 'a video scene’s card can be dragged');
    assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-scene-drag="outro"]'))`), false, 'a scene made by hand cannot');
    const box = await page.evaluate(`(() => { const r = ${CARD(A)}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 - 8, w: r.width }; })()`);
    const mouse = (type, x) => page.cdp('Input.dispatchMouseEvent', { type, x, y: box.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', box.x);
    for (let step = 1; step <= 8; step++) await mouse('mouseMoved', box.x + (box.w * 1.2 * step) / 8);
    assert.ok(await page.waitFor(`document.querySelector('[data-move-line]') && document.querySelector('[data-lifted]')`, 5_000), 'the card is lifted and a line shows where it lands');
    await shot(page, 'scene-drag-mid.png');
    await mouse('mouseReleased', box.x + box.w * 1.2);
    assert.ok(await until(() => sceneIds()[1] === A, 10_000), 'scenes.json has the new order');
    assert.deepEqual(sceneIds(), [B, A, 'outro']);
    assert.ok(await page.waitFor(`document.querySelector('[data-toolbar-note]')?.textContent === 'Alpha moved before Outro'`, 5_000));
    assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-move-line]'))`), false);
    assert.ok(await settled());
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'one undo puts it back');
    assert.ok(await settled());
  });

  it('deletes the scene at the playhead from the tools under the stage, and the note’s Undo puts it back', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    await page.waitFor(`!document.querySelector('[role="menu"]')`, 5_000);
    await blur();
    assert.ok(await settled());
    const PLAYHEAD = `Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'))`;
    // The stage may still be taking the film back after the last test's undo: press Home until it lands.
    let home = false;
    for (let i = 0; i < 10 && !home; i++) {
      await page.press('Home');
      home = await page.waitFor(`${PLAYHEAD} === 0`, 1_000);
    }
    assert.ok(home, await page.evaluate(`JSON.stringify({ now: ${PLAYHEAD}, focus: document.activeElement?.outerHTML.slice(0, 120) })`));
    await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Next cut"]').click()`);
    assert.ok(await page.waitFor(`(() => { const t = Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow')); return t >= 2 && t < 4; })()`, 5_000), await page.evaluate(`JSON.stringify({ now: document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'), row: document.querySelector('[data-play-row]')?.innerText, focus: document.activeElement?.outerHTML.slice(0, 120) })`));
    const DELETE = `document.querySelector('[data-edit-tools] button[aria-label="Delete scene"]')`;
    assert.ok(await page.waitFor(`${DELETE} && ${DELETE}.getAttribute('aria-disabled') !== 'true'`, 10_000), 'Beta can be deleted');
    await page.evaluate(`${DELETE}.click()`);
    assert.ok(await until(() => !fs.existsSync(docPath(root, `modules/scene-${B}.js`)), 10_000), 'its module is gone');
    assert.deepEqual(sceneIds(), [A, 'outro']);
    assert.ok(await page.waitFor(`document.querySelector('[data-toolbar-note]')?.textContent.startsWith('Scene deleted')`, 5_000));
    await page.evaluate(`[...document.querySelectorAll('[data-toolbar-note] button')].find((b) => b.textContent === 'Undo').click()`);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'the scene is back in its place');
    assert.ok(fs.existsSync(docPath(root, `modules/scene-${B}.js`)));
  });

  const laidItems = () => (fs.existsSync(docPath(root, 'modules/laid.json')) ? JSON.parse(readDoc(root, 'modules/laid.json').text).items : []);
  const centerOf = (expression) => page.evaluate(`(() => { const r = ${expression}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);

  // 2026-12-02: Move to its own row lays the scene's video at the start of the scene after it; undo puts it back.
  it('moves a video scene to its own row from its menu, and undo puts it back in the row of scenes', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    assert.ok(await settled());
    await blur();
    const ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Move to its own row')`;
    const at = await centerOf(`document.querySelector('button[aria-label="Alpha, scene 1, scene options"]')`);
    await page.click(at.x, at.y);
    assert.ok(await page.waitFor(ITEM, 10_000), 'a video scene with a scene after it can go');
    await page.evaluate(`${ITEM}.click()`);
    assert.ok(await until(() => sceneIds().length === 2, 10_000), 'scenes.json no longer has it');
    assert.deepEqual(sceneIds(), [B, 'outro']);
    assert.ok(!fs.existsSync(docPath(root, `modules/scene-${A}.js`)), 'its module is gone');
    const [item] = laidItems();
    assert.deepEqual({ kind: item.kind, asset: item.asset, scene: item.scene, at: item.at, dur: item.dur, fit: item.fit, name: item.name }, { kind: 'video', asset: `${A}.mp4`, scene: B, at: 0, dur: 2, fit: 'contain', name: 'Alpha' });
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-id="${item.id}"]')`, 20_000), 'its bar shows in a row of its own');
    assert.ok(await page.waitFor(`document.activeElement?.getAttribute('data-laid-id') === '${item.id}'`, 10_000), 'focus goes to its bar');
    await shot(page, 'own-row.png');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'undo puts it back byte for byte');
    assert.ok(await until(() => laidItems().length === 0, 10_000), 'and takes the laid video away');
    assert.ok(fs.existsSync(docPath(root, `modules/scene-${A}.js`)));
    assert.ok(await settled());
  });

  // 2026-12-02: a card dragged down off the strip goes to a row of its own when let go.
  it('drags a video scene’s card below the strip to its own row', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    assert.ok(await settled());
    const CARD = `document.querySelector('[data-scene-drag="${A}"]')`;
    assert.ok(await page.waitFor(CARD, 20_000));
    const box = await page.evaluate(`(() => { const r = ${CARD}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 - 8, bottom: r.bottom }; })()`);
    const mouse = (type, y) => page.cdp('Input.dispatchMouseEvent', { type, x: box.x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', box.y);
    for (let step = 1; step <= 6; step++) await mouse('mouseMoved', box.y + ((box.bottom + 30 - box.y) * step) / 6);
    assert.ok(await page.waitFor(`document.querySelector('[data-own-row-tip]')?.textContent === 'Own row'`, 5_000), 'the card says where it goes');
    assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-move-line]'))`), false, 'no place among the scenes is marked');
    await shot(page, 'own-row-drag.png');
    await mouse('mouseReleased', box.bottom + 30);
    assert.ok(await until(() => sceneIds().length === 2, 10_000), 'scenes.json no longer has it');
    assert.equal(laidItems().length, 1);
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'one undo puts it back');
    assert.ok(await settled());
  });

  // 2026-12-02: footage a clip leaves out shows as a fold on the strip, whose card puts it back as one undo step.
  it('shows what a clip leaves out at its end as a fold, and puts it back from the fold', { ...T, skip: browserSkip }, async () => {
    const length = () => JSON.parse(readDoc(root, 'modules/scenes.json').text).scenes.find(({ id }) => id === A)?.dur;
    const was = readDoc(root, 'modules/scenes.json').text;
    assert.ok(await settled());
    assert.equal(length(), 2, 'Alpha plays 2 s of its 3 s clip');
    const FOLD = `document.querySelector('[data-fold="end"][data-fold-scene="${A}"]')`;
    assert.ok(await page.waitFor(`${FOLD}?.getAttribute('aria-label') === '1s cut from the end of Alpha'`, 20_000), 'the second left out shows as a fold');
    assert.equal(await page.evaluate(`Boolean(document.querySelector('[data-fold="start"]'))`), false, 'both scenes start the same video at its first frame: nothing left out there');
    const tab = await centerOf(FOLD);
    await page.click(tab.x, tab.y);
    assert.ok(await page.waitFor(`document.querySelector('[data-fold-card="end"]')?.checkVisibility({ opacityProperty: true })`, 5_000), 'its card opens');
    await shot(page, 'fold-card.png');
    await page.evaluate(`document.querySelector('[data-fold-back]').click()`);
    assert.ok(await until(() => length() === 3, 10_000), 'Put back plays the clip to its end');
    assert.ok(await page.waitFor(`!${FOLD}`, 20_000), 'the fold is gone');
    assert.ok(await settled());
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'undo cuts it again');
    assert.ok(await page.waitFor(FOLD, 20_000));
    assert.ok(await settled());
  });

  // 2026-12-02: the Scene deleted note stays while the person does something else; its Undo takes back the delete and
  // focus goes back to Delete scene. Anything done or undone since closes it.
  it('keeps the Scene deleted note while the playhead moves, and its Undo takes back the delete with focus back on Delete scene', { ...T, skip: browserSkip }, async () => {
    const was = readDoc(root, 'modules/scenes.json').text;
    const NOTE = `document.querySelector('[data-toolbar-note]')`;
    const DELETE = `document.querySelector('[data-edit-tools] button[aria-label="Delete scene"]')`;
    const PLAYHEAD = `Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'))`;
    const toBeta = async () => {
      assert.ok(await settled());
      await blur();
      await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Previous cut"]').click()`);
      await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Previous cut"]').click()`);
      await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Next cut"]').click()`);
      assert.ok(await page.waitFor(`${PLAYHEAD} >= 2 && ${PLAYHEAD} < 4`, 5_000), 'the playhead is in Beta');
      assert.ok(await page.waitFor(`${DELETE} && ${DELETE}.getAttribute('aria-disabled') !== 'true'`, 10_000));
      const at = await centerOf(DELETE);
      await page.click(at.x, at.y);
      assert.ok(await until(() => !sceneIds().includes(B), 10_000), 'Beta is deleted');
      assert.ok(await page.waitFor(`${NOTE}?.textContent.startsWith('Scene deleted')`, 5_000));
    };
    await toBeta();
    // Something else, not an edit: the playhead goes back to the start.
    await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Previous cut"]').click()`);
    assert.ok(await page.waitFor(`${PLAYHEAD} === 0`, 5_000));
    assert.ok(await page.evaluate(`${NOTE}?.textContent.startsWith('Scene deleted')`), 'the note stays');
    await shot(page, 'deleted-note-kept.png');
    const undo = await centerOf(`[...document.querySelectorAll('[data-toolbar-note] button')].find((b) => b.textContent === 'Undo')`);
    await page.click(undo.x, undo.y);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000), 'the delete is taken back');
    assert.ok(await page.waitFor(`!${NOTE}`, 5_000), 'the note goes');
    assert.ok(await page.waitFor(`document.activeElement === ${DELETE}`, 5_000), await page.evaluate(`document.activeElement?.outerHTML.slice(0, 160)`));
    await shot(page, 'deleted-note-undone.png');

    // A step undone since closes the note: its Undo would take back something else.
    await toBeta();
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => readDoc(root, 'modules/scenes.json').text === was, 10_000));
    assert.ok(await page.waitFor(`!${NOTE}`, 5_000), 'the note goes once anything is undone');
    assert.ok(await settled());
  });
});

describe(`${TYPE} comment pins`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, publicUrl, url, browser, page;
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'playback');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  // Pins and cards are drawn in the comment layers' shadow roots.
  const IN_LAYERS = (pick) => `[...document.querySelectorAll('[data-comment-layer]')].map((layer) => layer.shadowRoot ?? layer).flatMap((root) => [...root.querySelectorAll('*')]).${pick}`;
  const PIN = IN_LAYERS(`find((e) => e.matches('button[aria-label^="Comment: "]'))`);
  const centre = (on) => on.evaluate(`(() => { const r = ${PIN}?.getBoundingClientRect(); return r ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
  const thread = async () => (await (await fetch(new URL('_api/comments', publicUrl))).json()).threads.find((t) => t.messages.some((m) => m.text === 'Move me'));
  const point = (anchor) => {
    const match = /x(\d{4})-y(\d{4})/.exec(anchor);
    return match ? [Number(match[1]) / 1e4, Number(match[2]) / 1e4] : null;
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-pins-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-pins-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmpDir('motion-pins-film'), 'film');
    fs.cpSync(fixture, root, { recursive: true });
    ({ url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']));
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    const anchor = 'animation-v1:nth-of-type(1) > at-0ms:nth-of-type(1) > x3000-y4000:nth-of-type(1)';
    const status = await page.evaluate(
      `fetch(new URL('_api/comments/create', location.href), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input: { anchor: ${JSON.stringify(anchor)}, label: 'Intro', text: 'Move me' } }) }).then((r) => r.status)`,
    );
    assert.equal(status, 200);
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  // 2026-12-02: a point comment's pin is dragged to another spot of the frame; the place is kept and a click still opens it.
  it('moves a point comment by dragging its pin, keeps the place on reload, and still opens on a click', T, async () => {
    await page.close();
    page = await browser.load(url, { ready: READY });
    assert.ok(await page.waitFor(PIN, 15_000), 'the pin shows at its moment');
    const from = await centre(page);
    const stage = await page.evaluate(`(() => { const r = document.querySelector('[data-film-stage], [data-video-stage]')?.getBoundingClientRect(); return r ? r.width : null; })()`);
    await page.dragMouse(from, [from[0] + 45, from[1] + 30]);
    assert.ok(await until(async () => point((await thread()).anchor)?.[0] !== 0.3, 10_000), 'the comment moved');
    const [x, y] = point((await thread()).anchor);
    assert.ok(x > 0.3 && y > 0.4, `moved right and down: ${x}, ${y} (stage ${stage} px wide)`);
    assert.match((await thread()).anchor, /^animation-v1:nth-of-type\(1\) > at-0ms:nth-of-type\(1\) > x\d{4}-y\d{4}:nth-of-type\(1\)$/, 'the same moment');

    await page.close();
    page = await browser.load(url, { ready: READY });
    assert.ok(await page.waitFor(PIN, 15_000));
    const moved = await centre(page);
    assert.ok(Math.abs(moved[0] - from[0] - 45) <= 3 && Math.abs(moved[1] - from[1] - 30) <= 3, `the pin is where it was dropped: ${moved} from ${from}`);
    await page.click(...moved);
    assert.ok(await page.waitFor(IN_LAYERS(`some((e) => e.textContent === 'Move me')`), 5_000), 'a click opens the thread');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });

  // 2026-12-02: a drag the browser takes away (a cancelled touch) leaves the pin and the comment where they were; Enter still opens it.
  it('puts a pin back when its drag is cancelled, and Enter on the pin opens its thread', T, async () => {
    await page.close();
    page = await browser.load(url, { ready: READY });
    assert.ok(await page.waitFor(PIN, 15_000));
    const anchor = (await thread()).anchor;
    const from = await centre(page);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0], y: from[1] });
    await page.cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', buttons: 1, clickCount: 1 });
    for (let n = 1; n <= 6; n++) await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0] + n * 8, y: from[1] + n * 5, button: 'left', buttons: 1 });
    const dragged = await centre(page);
    assert.ok(dragged[0] - from[0] > 20, `the pin follows the drag: ${dragged} from ${from}`);
    await page.evaluate(`${PIN}.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse' }))`);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from[0] + 48, y: from[1] + 30, button: 'left', buttons: 0, clickCount: 1 });
    assert.ok(await page.waitFor(`(() => { const r = ${PIN}?.getBoundingClientRect(); return r && Math.abs(r.x + r.width / 2 - ${from[0]}) <= 2 && Math.abs(r.y + r.height / 2 - ${from[1]}) <= 2; })()`, 5_000), 'the pin is back');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal((await thread()).anchor, anchor, 'the comment did not move');
    assert.ok(!(await page.evaluate(IN_LAYERS(`some((e) => e.textContent === 'Move me')`))), 'the cancelled drag opened nothing');
    await page.evaluate(`${PIN}.focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(IN_LAYERS(`some((e) => e.textContent === 'Move me')`), 5_000), 'Enter opens the thread');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });
});

// 2026-12-23: in the Shell, with "All comments" open, a row whose moment the film no longer plays opened no card: it has no
// pin, and the loose card was held back while the list was open.
describe(`${TYPE} comments list`, { skip: skip() || (browserSkip && 'no Chrome') || (!fs.existsSync(path.join(repoRoot, 'dist/daemon/shell/index.html')) && 'the Shell is not built (npm run build)') }, () => {
  after(removeTmp);

  it('opens the card of a comment whose moment is not in the film, beside the open list', T, async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const root = path.join(tmpDir('motion-list-film'), 'film');
    fs.cpSync(path.join(repoRoot, 'test-artifacts', 'motion', 'playback'), root, { recursive: true });
    const at = new Date(0).toISOString();
    // The film is 5 s long.
    const threads = [['In the film', 1000], ['Past the end', 60000]].map(([text, ms], n) => ({
      id: `c_${n}`, anchor: `animation-v1:nth-of-type(1) > at-${ms}ms:nth-of-type(1) > x3000-y4000:nth-of-type(1)`, label: 'x', status: 'open', createdAt: at, updatedAt: at,
      messages: [{ id: `m_${n}`, author: { kind: 'person', name: 'Ana' }, text, at }],
    }));
    fs.writeFileSync(path.join(root, 'comments.json'), JSON.stringify({ version: 1, threads }));
    const home = tmpDir('motion-list-home');
    const env = {
      ...process.env, HOME: tmpDir('motion-list-user'), OPEN_ARTIFACTS_HOME: home, OPEN_ARTIFACTS_PORT: '0',
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(home, 'type-server'),
      OPEN_ARTIFACTS_BUILTIN_TYPES: path.dirname(dir),
      OPEN_ARTIFACTS_SHELL_DIR: path.join(repoRoot, 'dist/daemon/shell'),
    };
    const daemon = (...args) => promisify(execFile)(process.execPath, [path.join(repoRoot, 'packages/daemon/src/bin/open-artifacts.ts'), ...args], { cwd: repoRoot, env, timeout: 30_000 });
    let browser;
    try {
      const { stdout } = await daemon('artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/motion', folder: root, title: 'Motion list' }), '--workspace', path.dirname(root));
      browser = await launch();
      const shell = await browser.load(JSON.parse(stdout).view_url, { ready: `!!document.querySelector('[data-play-row]')` });
      assert.ok(await shell.waitFor(`!!document.querySelector('[data-comments-button]')`));
      await clickOn(shell, buttonNamed('Comment options'));
      await clickOn(shell, `[...document.querySelectorAll('[role=menuitem]')].find((el) => el.textContent.includes('Show all comments'))`);
      // In the editor's frame: the list and the cards, in their shadow roots.
      const panel = `document.querySelector('[data-comments-panel-layer]')?.shadowRoot?.querySelector('[data-comments-panel]')`;
      const cards = `[...document.querySelectorAll('[data-comment-layer]')].flatMap((layer) => [...(layer.shadowRoot?.querySelectorAll('[data-comment-card]') ?? [])])`;
      const row = (text) => `[...(${panel}?.querySelectorAll('span') ?? [])].find((el) => el.textContent === '${text}')`;
      for (const text of ['In the film', 'Past the end']) {
        assert.ok(await shell.waitFor(`!!${row(text)}`, 10_000), `${text} is in the list`);
        await shell.evaluateAll(`${row(text)}?.click()`);
        assert.ok(await shell.waitFor(`${cards}.some((card) => card.textContent.includes('${text}'))`, 5_000), `"${text}" opens its card`);
      }
      assert.ok(await shell.waitFor(`${cards}.some((card) => card.textContent.includes('not in the film as it plays now'))`, 5_000), 'the card says the moment is gone');
      const overlap = `(() => { const card = ${cards}[0]?.getBoundingClientRect(); const list = ${panel}?.getBoundingClientRect(); return card && list ? card.right <= list.left : null; })()`;
      assert.ok(await shell.waitFor(`${overlap} === true`, 5_000), 'the card stands beside the list');
    } finally {
      await browser?.close();
      await daemon('daemon', 'stop').catch(() => {});
    }
  });
});

// Titles a person writes on a scene (modules/hand-titles.json): added from the tools under the stage, moved on the
// picture and along the lane under the scenes, each change a step to undo; and Theme's Colors, a row for each color
// base.css names, whose change shows as an edited palette.
describe(`${TYPE} titles`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'titles', 'db');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const PLAYHEAD = `Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'))`;
  const titles = () => (fs.existsSync(docPath(root, 'modules/hand-titles.json')) ? JSON.parse(readDoc(root, 'modules/hand-titles.json').text).titles : []);
  const title = (id) => titles().find((each) => each.id === id);
  const recolored = () => (fs.existsSync(docPath(root, 'modules/recolored.json')) ? JSON.parse(readDoc(root, 'modules/recolored.json').text).colors : null);
  const blur = () => page.evaluate(`document.activeElement?.blur?.()`);
  const openProperties = async () => {
    if (!(await page.evaluate(`Boolean(document.querySelector('[data-video-panel]'))`))) await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    const TAB = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((t) => t.textContent?.trim() === 'Properties')`;
    if (await page.evaluate(`Boolean(${TAB}) && ${TAB}.getAttribute('aria-selected') !== 'true'`)) await page.evaluate(`${TAB}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-testid="animation-titles-section"]')`, 10_000), 'Properties has Titles');
  };
  const home = async () => {
    await blur();
    let there = false;
    for (let i = 0; i < 10 && !there; i++) {
      await page.press('Home');
      there = await page.waitFor(`${PLAYHEAD} === 0`, 1_000);
    }
    assert.ok(there, 'the playhead goes to the start');
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-titles-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-titles-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-titles-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelector('[data-title-handle="hello"]')`, 20_000), 'the first scene’s title has a handle');
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('adds a title from the tools at the playhead, takes its words, and undoes both', { ...T, skip: browserSkip }, async () => {
    await shots(page, 'motion-titles-handles.png');
    await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Next cut"]').click()`);
    await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Next cut"]').click()`);
    assert.ok(await page.waitFor(`${PLAYHEAD} >= 6`, 5_000), 'the playhead is on the closing scene');
    const ADD = `document.querySelector('[data-edit-tools] button[aria-label="Add title"]')`;
    assert.ok(await page.waitFor(`${ADD} && ${ADD}.getAttribute('aria-disabled') !== 'true'`, 10_000), 'Add title is offered');
    await page.evaluate(`${ADD}.click()`);
    assert.ok(await until(() => titles().length === 3, 10_000), 'hand-titles.json has the new title');
    const added = titles().find((each) => each.scene === 'close');
    assert.equal(added?.text, 'Title');
    assert.ok(await page.waitFor(`document.activeElement?.matches('[data-title-row] input')`, 10_000), 'its words are in focus');
    await page.press('a', UNDO);
    await page.type('Goodbye');
    await page.press('Enter');
    assert.ok(await until(() => title(added.id)?.text === 'Goodbye', 10_000), 'the words are written');
    assert.ok(await page.waitFor(`document.querySelector('[data-title-handle="${added.id}"]')`, 10_000), 'the new title has a handle');
    await shots(page, 'motion-titles-added.png');

    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => title(added.id)?.text === 'Title', 10_000), 'undo takes the words back');
    await page.press('z', UNDO);
    assert.ok(await until(() => titles().length === 2, 10_000), 'undo takes the title away');
  });

  it('moves a title on the picture with the arrow keys, as one step to undo', { ...T, skip: browserSkip }, async () => {
    await home();
    await openProperties();
    const HANDLE = `document.querySelector('[data-title-handle="hello"]')`;
    assert.ok(await page.waitFor(HANDLE, 10_000));
    await page.evaluate(`${HANDLE}.focus()`);
    await page.press('ArrowRight');
    await page.press('ArrowDown', { shift: true });
    assert.ok(await until(() => title('hello')?.x === 0.51 && title('hello')?.y === 0.27, 10_000), JSON.stringify(title('hello')));
    assert.ok(await page.waitFor(`document.querySelector('[data-title-row="hello"] input')?.value === 'Hello there'`, 5_000), 'Properties shows the picked title');
    await shots(page, 'motion-titles-moved.png');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => title('hello')?.x === 0.5 && title('hello')?.y === 0.22, 10_000), 'undo puts it back');
  });

  it('shows each title on the lane under the scenes, and Shift and an arrow move one later', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-title-lane] [data-title-chip]').length === 2`, 10_000), 'two chips on the lane');
    const CHIP = `document.querySelector('[data-title-chip="bars"] button')`;
    await page.evaluate(`${CHIP}.focus()`);
    await page.press('ArrowRight', { shift: true });
    assert.ok(await until(() => title('bars')?.from === 1.5 && title('bars')?.to === 3, 10_000), JSON.stringify(title('bars')));
    await shots(page, 'motion-titles-lane.png');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => title('bars')?.from === 0.5 && title('bars')?.to === 2, 10_000), 'undo puts it back');
  });

  it('lists the film’s colors under Theme, changes one as an edited palette, and resets it', { ...T, skip: browserSkip }, async () => {
    if (!(await page.evaluate(`Boolean(document.querySelector('[data-video-panel]'))`))) await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    const THEME = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((t) => t.textContent?.trim() === 'Theme')`;
    assert.ok(await page.waitFor(THEME, 20_000), 'the Theme tab is offered');
    await page.evaluate(`${THEME}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-animation-colors]')`, 10_000), 'Theme has Colors');
    const ROWS = `[...document.querySelectorAll('[data-animation-colors] [data-animation-color]')].map((row) => row.getAttribute('data-animation-color')).join()`;
    assert.equal(await page.evaluate(ROWS), 'ground,ink,main,second,accent', 'the colors with a part show');
    // The others are under More colors, closed while none of them is changed.
    await page.evaluate(`document.querySelector('[data-animation-more-colors] [data-ui-section-head] button').click()`);
    assert.ok(await page.waitFor(`${ROWS} === 'ground,ink,main,second,accent,brand-teal,brand-sand,shadow'`, 5_000), await page.evaluate(ROWS));
    await shots(page, 'motion-colors-section.png');

    await page.evaluate(`document.querySelector('[data-animation-color="main"] button').click()`);
    const VALUE = `document.querySelector('[aria-label="Main color"] input[aria-label="Color value"]')`;
    assert.ok(await page.waitFor(VALUE, 10_000), 'the picker opens');
    await page.evaluate(`${VALUE}.focus(); ${VALUE}.select()`);
    await page.type('#00aa55');
    await page.press('Enter');
    assert.ok(await until(() => recolored()?.some((pair) => pair.was === '#fca311' && pair.v === '#00aa55') === true, 10_000), JSON.stringify(recolored()));
    assert.ok(await page.waitFor(`document.querySelector('[data-video-panel] button[role="radio"][aria-label="Edited palette"]')?.getAttribute('aria-checked') === 'true'`, 20_000), 'the palette shows the edited card');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[aria-label="Main color"]')`, 5_000), 'the picker closes');
    await shots(page, 'motion-colors-edited.png');

    assert.ok(await page.waitFor(`document.querySelector('[data-animation-color="main"] [data-video-reset] button:not([disabled])')`, 10_000), 'the row can be reset');
    await page.evaluate(`document.querySelector('[data-animation-color="main"] [data-video-reset] button').click()`);
    assert.ok(await until(() => recolored() === null, 10_000), 'reset takes the change away');
  });
});

describe(`${TYPE} versions and aspect ratios`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'bakery', 'db');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const tile = (label) => `document.querySelector('[data-ratio-strip] [role="radio"][aria-label=${JSON.stringify(label)}]')`;
  const menuItem = (text) => `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === ${JSON.stringify(text)})`;
  // What the main stage's film says it plays, by the ratios module's W.aspect.
  const ASPECT = `document.querySelector('iframe[title="Animation"]')?.contentWindow?.W?.aspect`;
  const STAGE_SHAPE = `(() => { const r = document.querySelector('iframe[title="Animation"]').getBoundingClientRect(); return Math.round((r.width / r.height) * 100) / 100; })()`;
  const records = () => (fs.existsSync(path.join(root, 'db', 'versions')) ? fs.readdirSync(path.join(root, 'db', 'versions')).sort() : []);

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-versions-home');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-versions-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-versions-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('checks clean, each version through the film rules', T, async () => {
    const checked = await run.run(['check', root, '--json']);
    assert.equal(checked.code, 0, checked.stdout + checked.stderr);
    assert.deepEqual(checked.json.findings, []);
  });

  it('shows each version in each aspect ratio from the strip above the stage, the film laying out each frame', T, async () => {
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-ratio-strip] [data-version-group]').length === 2`, 10_000), 'a group per version');
    const labels = await page.evaluate(`[...document.querySelectorAll('[data-ratio-strip] [role="radio"]')].map((tile) => tile.getAttribute('aria-label'))`);
    assert.deepEqual(labels.slice(0, 4), ['Original, Wide, 16:9', 'Original, Tall, 9:16', 'Original, Square, 1:1', 'Original, Portrait, 4:5']);
    assert.equal(labels[4], 'Night bake, Wide, 16:9');
    // The strip is a row of its own between the toolbar and the stage.
    const rows = await page.evaluate(`(() => { const strip = document.querySelector('[data-ratio-strip]').getBoundingClientRect(); const stage = document.querySelector('iframe[title="Animation"]').getBoundingClientRect(); return { height: strip.height, above: strip.bottom <= stage.top + 1 }; })()`);
    assert.deepEqual(rows, { height: 48, above: true });
    assert.ok(await page.waitFor(`${ASPECT} === '16:9'`, 10_000), 'the own frame');
    for (const [label, aspect, shape, file] of [
      ['Original, Tall, 9:16', '9:16', 0.56, 'versions-tall.png'],
      ['Original, Square, 1:1', '1:1', 1, 'versions-square.png'],
      ['Original, Portrait, 4:5', '4:5', 0.8, 'versions-portrait.png'],
    ]) {
      await clickOn(page, tile(label));
      assert.ok(await page.waitFor(`${tile(label)}?.getAttribute('aria-checked') === 'true' && ${ASPECT} === ${JSON.stringify(aspect)}`, 15_000), `${label} plays as ${aspect}`);
      assert.equal(await page.evaluate(STAGE_SHAPE), shape, `${label}: the stage's shape`);
      await shots(page, file);
    }
    await clickOn(page, tile('Night bake, Wide, 16:9'));
    assert.ok(await page.waitFor(`${ASPECT} === '16:9' && getComputedStyle(document.querySelector('iframe[title="Animation"]').contentDocument.querySelector('.ground')).backgroundColor === 'rgb(29, 35, 51)'`, 15_000), 'the night version');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });

  it('duplicates the open version, renames it, deletes it, and Undo brings it back', T, async () => {
    await clickOn(page, `document.querySelector('[data-ratio-add] button')`);
    await clickOn(page, menuItem('Duplicate'));
    assert.ok(await until(() => records().length === 2, 10_000), 'a second record');
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-ratio-strip] [data-version-group]').length === 3`, 10_000));
    const copy = records().find((name) => name !== 'vnight1.json');
    assert.equal(readDoc(root, `versions/${copy.slice(0, -5)}`).name, 'Copy of Night bake');
    // The copy opens; its tile's own menu comes from a click on it, as from Enter.
    const open = `document.querySelector('[data-ratio-strip] [data-version-tile="${copy.slice(0, -5)}"][aria-checked="true"]')`;
    assert.ok(await page.waitFor(open, 10_000), 'the copy is open');
    await clickOn(page, open);
    await clickOn(page, menuItem('Rename'));
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] input[aria-label="Name"]')`, 5_000));
    await page.evaluate(`(() => { const input = document.querySelector('[role="dialog"] input[aria-label="Name"]'); input.focus(); input.select(); })()`);
    await page.type('Sunday loaf');
    await page.press('Enter');
    assert.ok(await until(() => readDoc(root, `versions/${copy.slice(0, -5)}`).name === 'Sunday loaf', 10_000), 'renamed');
    assert.ok(await page.waitFor(`!document.querySelector('[role="dialog"]') && document.activeElement === ${open}`, 5_000), 'the focus is back on the tile');
    await clickOn(page, open);
    await clickOn(page, menuItem('Delete'));
    assert.ok(await until(() => records().length === 1, 10_000), 'deleted');
    assert.ok(await page.waitFor(textIn('Sunday loaf deleted'), 5_000));
    await clickOn(page, buttonNamed('Undo'));
    assert.ok(await until(() => records().length === 2, 10_000), 'Undo put it back');
    assert.equal(readDoc(root, `versions/${copy.slice(0, -5)}`).name, 'Sunday loaf');
  });

  it('lays every version and aspect ratio side by side, each board on its own rail, and Escape goes back', T, async () => {
    await clickOn(page, buttonNamed('Side by side'));
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-film-grid] [data-grid-board]').length === 12`, 10_000), 'twelve boards');
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-film-grid] iframe').length >= 6`, 20_000), 'the open board and those nearest it play');
    await shots(page, 'versions-grid.png');
    const before = await page.evaluate(`document.querySelector('[data-film-grid] [role="group"][aria-label="Zoom"]')?.textContent`);
    await clickOn(page, buttonNamed('Zoom in'));
    assert.ok(await page.waitFor(`document.querySelector('[data-film-grid] [role="group"][aria-label="Zoom"]')?.textContent !== ${JSON.stringify(before)}`, 5_000), 'zoomed');
    await page.press('Escape');
    assert.ok(await page.waitFor(`!document.querySelector('[data-film-grid]')`, 5_000), 'back to one at a time');
  });

  it('draws stills of another version in another aspect ratio', { ...T, timeout: 180_000 }, async () => {
    const out = tmpDir('motion-versions-stills');
    const stills = await run.run(['stills', root, '--at', '2.5', '--version', 'vnight1', '--ratio', '9:16', '--scale', '0.25', '--out', out], { timeout: 150_000 });
    assert.equal(stills.code, 0, stills.stdout + stills.stderr);
    assert.match(stills.stdout, /"width":1080,"height":1920/);
    assert.ok(fs.existsSync(path.join(out, 't_2.500.png')));
    const unknown = await run.run(['stills', root, '--at', '1', '--version', 'vday']);
    assert.notEqual(unknown.code, 0);
    assert.match(unknown.stdout + unknown.stderr, /No version vday/);
  });

  it('asks for an aspect ratio the film lacks, copying the ask when no agent waits', T, async () => {
    const scenes = JSON.parse(readDoc(root, 'modules/scenes.json').text);
    const wrote = await run.run(['write-db', root, JSON.stringify([{ op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify({ ...scenes, ratios: ['9:16'] }) } }])]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    // A click on the tile already open opens its menu instead.
    if ((await page.evaluate(`${tile('Original, Wide, 16:9')}.getAttribute('aria-checked')`)) !== 'true') await clickOn(page, tile('Original, Wide, 16:9'));
    assert.ok(await page.waitFor(`!${tile('Original, Square, 1:1')}`, 10_000), 'square is no longer listed');
    await clickOn(page, `document.querySelector('[data-ratio-add] button')`);
    assert.ok(await page.waitFor(`document.querySelectorAll('[role="menuitem"]').length > 3`, 5_000), 'the menu opens');
    const rows = await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim())`);
    assert.ok(rows.some((row) => row.startsWith('Square')), `the menu offers Square: ${rows.join(' | ')}`);
    await clickOn(page, `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim().startsWith('Square'))`);
    assert.ok(await page.waitFor(textIn('Go back to the chat'), 5_000), 'the ask is copied for the chat');
    await shots(page, 'versions-ask-ratio.png');
  });
});

// The agent's change taken back from the page, and what the views do around it: on the bakery film, with a waiting agent
// (`wait`) whose writes (`write-db`) are the host's sign it is at work. A first write outside the film starts the turn,
// so the page has read the film before the agent changes it; the turn ends 8 s after the last write, and 2 s more.
// Then the strip over the stage in both layouts, the boards of another view held while an export runs, the grid
// panned by drag and wheel, and an MP4 of another version in another aspect ratio exported from its board.
describe(`${TYPE} the agent's undo, held views and the grid's export`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page, downloads, waiter;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'bakery', 'db');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const REDO = process.platform === 'darwin' ? { meta: true, shift: true } : { ctrl: true, shift: true };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const write = async (writes) => {
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
  };
  // The toast's own button: the one in the toast that says `text`.
  const toastButton = (text, name) =>
    `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(name)} && [1, 2, 3, 4].some((up) => { let at = b; for (let i = 0; i < up; i++) at = at?.parentElement; return at?.textContent.includes(${JSON.stringify(text)}); }))`;
  const GRID = `document.querySelector('[data-film-grid] [data-grid-pan]')`;
  const board = (label) => `document.querySelector('[data-film-grid] [data-grid-board][aria-label=${JSON.stringify(label)}]')`;
  const tile = (label) => `document.querySelector('[data-ratio-strip] [role="radio"][aria-label=${JSON.stringify(label)}]')`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-undo-home');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-undo-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-undo-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  });

  after(async () => {
    waiter?.child.kill();
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('offers to undo the agent’s change once its turn ends, and Undo puts the scene back exactly', { ...T, timeout: 120_000 }, async () => {
    waiter = await run.start(['wait', root, '--timeout', '110'], { firstLine: false });
    const was = readDoc(root, 'modules/scene-oven.js');
    // Idle a while first: a turn that starts right after another may have begun unseen.
    await sleep(4_000);
    await write([{ op: 'set', path: 'notes/turn', data: { v: 1, n: 1 } }]);
    await sleep(2_000);
    await write([{ op: 'set', path: 'modules/scene-oven.js', data: { ...was, text: `${was.text}\n// the agent was here` } }]);
    assert.ok(await page.waitFor(`${toastButton('The agent changed the animation', 'Undo')}`, 40_000), 'the toast offers Undo once the turn ends');
    await shots(page, 'agent-undo-toast.png');
    await clickOn(page, toastButton('The agent changed the animation', 'Undo'));
    assert.ok(await until(() => JSON.stringify(readDoc(root, 'modules/scene-oven.js')) === JSON.stringify(was), 15_000), 'the scene is back as it was');
    assert.deepEqual(readDoc(root, 'modules/scene-oven.js'), was);
    assert.ok(await page.waitFor(`!${toastButton('The agent changed the animation', 'Undo')}`, 10_000), 'the toast is gone');
    assert.ok(await page.waitFor(`document.activeElement?.matches('button[data-video-play]')`, 5_000), 'the focus is on Play');
  });

  it('won’t redo the change while the agent is at work again, and writes nothing', { ...T, timeout: 60_000 }, async () => {
    const was = readDoc(root, 'modules/scene-oven.js');
    await write([{ op: 'set', path: 'notes/turn', data: { v: 1, n: 2 } }]);
    await sleep(2_000);
    await page.evaluate(`document.activeElement?.blur?.()`);
    await page.press('z', REDO);
    assert.ok(await page.waitFor(textIn('The agent is working. Try again when it’s done.'), 10_000), 'says the agent is working');
    await sleep(1_000);
    assert.deepEqual(readDoc(root, 'modules/scene-oven.js'), was);
    waiter.child.kill();
    await waiter.exited;
    waiter = null;
  });

  it('keeps the strip over the stage in film mode and with the one bar at the bottom', T, async () => {
    const where = `JSON.stringify((() => { const strip = document.querySelector('[data-ratio-strip]').getBoundingClientRect(); const stage = document.querySelector('iframe[title="Animation"]').getBoundingClientRect(); return { film: Boolean(document.querySelector('[data-edit-tools]')), above: strip.bottom <= stage.top + 1, height: strip.height }; })())`;
    // The layout settles once the bars are measured at the new width.
    const settled = async (film) => {
      const want = JSON.stringify({ film, above: true, height: 48 });
      assert.ok(await until(async () => (await page.evaluate(where)) === want && (await sleep(400), (await page.evaluate(where)) === want), 10_000), `${want}: ${await page.evaluate(where)}`);
    };
    try {
      await settled(true);
      await shots(page, 'strip-film-mode.png');
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 860, deviceScaleFactor: 1, mobile: false });
      await settled(false);
      await shots(page, 'strip-one-bar.png');
    } finally {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    }
    await settled(true);
  });

  it('pans the grid by dragging the space between boards and by the wheel; the zoom’s own button fits it back', T, async () => {
    await clickOn(page, buttonNamed('Side by side'));
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-film-grid] [data-grid-board]').length > 4`, 10_000));
    for (let i = 0; i < 4; i++) await clickOn(page, buttonNamed('Zoom in'));
    assert.ok(await page.waitFor(`${GRID}.scrollWidth > ${GRID}.clientWidth + 200 && ${GRID}.scrollHeight > ${GRID}.clientHeight + 200`, 5_000), 'zoomed past the room');
    const scroll = async () => JSON.parse(await page.evaluate(`JSON.stringify([${GRID}.scrollLeft, ${GRID}.scrollTop])`));
    const box = JSON.parse(await page.evaluate(`JSON.stringify(${GRID}.getBoundingClientRect())`));
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 120 });
    assert.ok(await until(async () => (await scroll())[1] >= 100, 3_000), `the wheel moves it down: ${await scroll()}`);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 120, modifiers: 8 });
    assert.ok(await until(async () => (await scroll())[0] >= 100, 3_000), `Shift turns it sideways: ${await scroll()}`);
    // A point on the grid's own background (not a board) to drag from.
    const spot = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const grid = ${GRID}; const r = grid.getBoundingClientRect();
      for (let sy = r.top + 6; sy < r.bottom - 60; sy += 8) for (let sx = r.left + 6; sx < r.right - 6; sx += 8) {
        const hit = document.elementFromPoint(sx, sy);
        if (hit && grid.contains(hit) && !hit.closest('[data-grid-cell]')) return [sx, sy];
      }
      return null;
    })())`));
    assert.ok(spot, 'the grid has background to drag');
    const [left, top] = await scroll();
    await page.dragMouse(spot, [spot[0] - 60, spot[1] - 40]);
    const [afterLeft, afterTop] = await scroll();
    assert.ok(afterLeft - left >= 50 && afterTop - top >= 30, `the drag pans it: ${left},${top} → ${afterLeft},${afterTop}`);
    await clickOn(page, `[...document.querySelectorAll('[data-film-grid] [role="group"][aria-label="Zoom"] button')].find((b) => /fit all/.test(b.getAttribute('aria-label') ?? ''))`);
    assert.ok(await until(async () => (await scroll()).every((at) => at === 0), 3_000), 'fit puts it back');
  });

  it('exports another version in another aspect ratio from its board, holding the other boards while it runs', { ...T, timeout: 300_000, skip: ffmpegSkip }, async (t) => {
    const label = 'Night bake, Tall, 9:16';
    assert.ok(await page.waitFor(board(label), 10_000), JSON.stringify(await page.evaluate(`[...document.querySelectorAll('[data-grid-board]')].map((b) => b.getAttribute('aria-label'))`)));
    const more = `${board(label)}.parentElement.querySelector('button[aria-label^="Options for"]')`;
    await page.evaluate(`${board(label)}.scrollIntoView({ block: 'center', inline: 'center' })`);
    await clickOn(page, more);
    assert.ok(await page.waitFor(`document.querySelectorAll('[role="menuitem"]').length > 0`, 5_000), 'the board’s menu opens');
    const rows = await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent.trim())`);
    assert.deepEqual(rows, ['Export', 'Rename', 'Duplicate', 'Delete']);
    await clickOn(page, `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === 'Export')`);
    // The board is shown first; the export opens once the stage has it.
    assert.ok(await page.waitFor(`${board(label)}?.getAttribute('aria-current') === 'true' && document.querySelector('[role="dialog"]') && !document.querySelector('[role="dialog"]').textContent.includes('Checking this browser')`, 20_000), 'the export opens on the night version, tall');
    // The film is laid out in other ratios: the export makes it in this shape only, without asking for another.
    assert.equal(await page.evaluate(`document.querySelectorAll('[role="dialog"] [aria-label="Shape"]').length`), 0);
    const MP4 = `document.querySelector('[role="dialog"] button[aria-label="An MP4 video with its sound"]')`;
    if (!(await page.waitFor(`!!${MP4}`, 10_000))) {
      t.skip('this browser cannot make an MP4');
      return;
    }
    await page.evaluate(`${MP4}.click()`);
    await shots(page, 'grid-export-dialog.png');
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);
    // While it runs, the other boards can't be opened, and say why.
    assert.ok(await page.waitFor(`${board('Original, Wide, 16:9')}?.getAttribute('aria-disabled') === 'true' && ${board('Original, Wide, 16:9')}.title === 'Exporting. Playback returns when it’s done.'`, 20_000), 'the other boards are held');
    assert.ok(await until(() => fs.existsSync(downloads) && fs.readdirSync(downloads).some((file) => file.endsWith('.mp4')), 240_000, 500), 'an MP4 file is saved');
    const file = path.join(downloads, fs.readdirSync(downloads).find((one) => one.endsWith('.mp4')));
    let size = -1;
    await until(() => {
      const now = fs.statSync(file).size;
      const still = now > 0 && now === size;
      size = now;
      return still;
    }, 20_000, 1000);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
    const [width, height] = String(probe.stdout).trim().split(',').map(Number);
    assert.equal(Math.round((width / height) * 100), 56, `a tall video: ${width}×${height}`);
    // The night version's ground, in the corner.
    const made = spawnSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', file, '-frames:v', '1', '-vf', 'scale=9:16:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    assert.equal(made.status, 0, String(made.stderr));
    const corner = [...made.stdout.subarray(0, 3)];
    assert.ok([0x1d, 0x23, 0x33].every((v, i) => Math.abs(corner[i] - v) <= 16), `the night ground ${corner}`);
    t.diagnostic(`${path.basename(file)}: ${width}×${height}, corner ${corner}`);
    assert.ok(await page.waitFor(`${board('Original, Wide, 16:9')}?.getAttribute('aria-disabled') !== 'true'`, 30_000), 'the boards come back once it is done');
  });
});

// Captions of a video scene typed on the page (the scene's menu, What’s said, a caption's own field and its Start, an
// SRT or VTT file, the caption on the paused picture, the Captions row of the timeline), and photos and several files
// added at once. The clip, the picture and the caption files are made here; without ffmpeg these are skipped.
describe(`${TYPE} captions and photos`, { skip: skip() || (browserSkip && 'no Chrome') || ffmpegSkip }, () => {
  let run, root, url, browser, page, media, downloads;

  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const sceneCode = `const FROM = 0;
kit.scene('talk', {
  init(kit) {
    kit.stage.append(kit.video('talk.mp4', { sound: true, from: FROM, style: 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain' }));
  },
  render() {},
});
`;
  const endCode = `kit.scene('end', {
  init(kit) {
    kit.stage.append(kit.h('<div style="position:absolute;inset:0;display:grid;place-content:center;font:600 40px system-ui">The end</div>'));
  },
  render() {},
});
`;
  const moduleText = () => readDoc(root, 'modules/scene-talk.js').text;
  const said = () => {
    const line = /^const SAID = (.*);$/m.exec(moduleText());
    return line === null ? null : JSON.parse(line[1]);
  };
  const ITEM = (label) => `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === '${label}')`;
  const FIELD = (label) => `document.querySelector('textarea[aria-label="${label}"]')`;
  const center = (target, expression) => target.evaluate(`(() => { const r = ${expression}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const setFiles = async (target, selector, files) => {
    const { root: doc } = await target.cdp('DOM.getDocument', { depth: 0 });
    const { nodeId } = await target.cdp('DOM.querySelector', { nodeId: doc.nodeId, selector });
    await target.cdp('DOM.setFileInputFiles', { nodeId, files });
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-said-home');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-said-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    media = tmpDir('motion-said-media');
    const clip = path.join(media, 'talk.mp4');
    const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330',
      '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', clip], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const short = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=550',
      '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', '-y', path.join(media, 'short.mp4')], { encoding: 'utf8' });
    assert.equal(short.status, 0, short.stderr);
    const picture = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90', '-frames:v', '1', '-y', path.join(media, 'shop.png')], { encoding: 'utf8' });
    assert.equal(picture.status, 0, picture.stderr);
    fs.writeFileSync(path.join(media, 'talk.vtt'), 'WEBVTT\n\n00:00.200 --> 00:01.400\n<v Ana>From the file</v>\n\n00:02.000 --> 00:03.000\nSecond &amp; last\n');
    const srt = '1\r\n00:00:00,500 --> 00:00:01,500\r\n<i>你好</i>\r\n';
    fs.writeFileSync(path.join(media, 'talk.srt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt, 'utf16le')]));

    root = path.join(tmpDir('motion-said-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Said film', '--json']);
    url = new URL('index.html', publicUrl).href;
    const uploaded = await run.run(['upload', root, clip]);
    assert.equal(uploaded.code, 0, uploaded.stdout + uploaded.stderr);
    const [ref] = uploaded.stdout.trim().split('\n')[0].split('\t');
    const scenes = { ...SCENES_JSON, fonts: {}, palettes: [], scenes: [
      { id: 'talk', name: 'Talk', dur: 4, desc: 'Someone talks.' },
      { id: 'end', name: 'End', dur: 2, desc: 'A closing card.' },
    ] };
    const wrote = await run.run(['write-db', root, JSON.stringify([
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Said film', updatedAt: Date.now() } },
      { op: 'set', path: 'assets/talk.mp4', data: { ref, mime: 'video/mp4', w: 320, h: 180, note: 'a test pattern with a tone, 0–4 s' } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/scene-talk.js', data: { kind: 'js', text: sceneCode } },
      { op: 'set', path: 'modules/scene-end.js', data: { kind: 'js', text: endCode } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ])]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    browser = await launch();
    page = await browser.load(url, { ready: READY });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('types what is said from the scene’s menu, then changes, moves and reads captions from files', { ...T, timeout: 120_000, skip: browserSkip }, async () => {
    const OPTIONS = `document.querySelector('button[aria-label="Talk, scene 1, scene options"]')`;
    assert.ok(await page.waitFor(OPTIONS, 20_000), 'the scene is on the timeline');
    assert.ok(await page.waitFor(`document.querySelector('[data-trim="start"][aria-label^="Start of Talk"]')`, 10_000), 'the page has read the scene');
    const options = await center(page, OPTIONS);
    await page.click(options.x, options.y);
    assert.ok(await page.waitFor(ITEM('Add captions'), 10_000), 'a clip with sound offers captions');
    const item = await center(page, ITEM('Add captions'));
    await page.click(item.x, item.y);
    assert.ok(await page.waitFor(`document.activeElement === ${FIELD('What’s said')}`, 10_000), 'the words field has the caret');
    await page.type('Hello there. How are you?');
    await page.press('Enter');
    assert.ok(await until(() => said() !== null, 10_000), 'the scene has a SAID line');
    assert.deepEqual(said().map(({ text }) => text), ['Hello there.', 'How are you?']);
    assert.match(moduleText(), /from: FROM, captions: SAID/);
    assert.equal(said().at(-1).at + said().at(-1).dur, 4, 'spread over the whole scene');

    assert.ok(await page.waitFor(`document.querySelectorAll('[data-caption-lane] button').length === 2`, 10_000), 'the Captions row of the timeline shows both');
    await page.evaluate(`document.querySelector('[data-caption-lane] button[tabindex="0"]').focus()`);
    await page.press('End');
    assert.match(await page.evaluate(`document.activeElement?.getAttribute('aria-label') ?? ''`), /^How are you\? \(/, 'End goes to the last caption');

    await page.evaluate(`${FIELD('Caption 1')}.focus(); ${FIELD('Caption 1')}.select()`);
    await page.type('Hi');
    await page.press('Enter');
    assert.ok(await until(() => said()?.[0]?.text === 'Hi', 10_000), 'a caption’s words change');

    await page.evaluate(`${FIELD('Caption 2')}.focus()`);
    assert.ok(await page.waitFor(`document.querySelector('input[aria-label="Start of caption 2, in seconds"]')`, 10_000), 'the picked caption shows its Start');
    const startWas = said()[1].at;
    await page.evaluate(`document.querySelector('input[aria-label="Start of caption 2, in seconds"]').focus()`);
    await page.press('ArrowUp');
    assert.ok(await until(() => said()[1].at > startWas, 10_000), 'the Start field moves the caption');

    const FILE = `[data-captions-of="talk"] input[type="file"]`;
    await setFiles(page, FILE, [path.join(media, 'talk.vtt')]);
    assert.ok(await until(() => said()?.[0]?.text === 'Ana: From the file', 10_000), 'a VTT file replaces them');
    assert.deepEqual(said(), [
      { at: 0.2, dur: 1.2, text: 'Ana: From the file' },
      { at: 2, dur: 1, text: 'Second & last' },
    ]);
    await setFiles(page, FILE, [path.join(media, 'talk.srt')]);
    assert.ok(await until(() => said()?.[0]?.text === '你好', 10_000), 'a UTF-16 SRT file is read too');
  });

  it('changes the caption on the paused picture, and focus goes back to Play', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(`document.querySelector('[data-caption-lane] button')`, 10_000));
    const chip = await center(page, `document.querySelector('[data-caption-lane] button')`);
    await page.click(chip.x, chip.y);
    assert.ok(await page.waitFor(`document.querySelector('[data-caption-spot]')`, 15_000), 'the caption on the picture can be pressed');
    await page.evaluate(`document.querySelector('[data-caption-spot]').click()`);
    assert.ok(await page.waitFor(`document.activeElement === ${FIELD('Caption 1 on the picture')}`, 10_000), 'its field opens with the caret');
    assert.equal(await page.evaluate(`(() => { const f = document.activeElement; return f.selectionStart === f.value.length; })()`), true);
    await page.type('!');
    await page.press('Enter');
    assert.ok(await until(() => said()?.[0]?.text === '你好!', 10_000), 'Enter keeps the words');
    assert.ok(await page.waitFor(`document.activeElement?.getAttribute('aria-label') === 'Play'`, 10_000), 'focus is back on Play');
  });

  it('lists the captions in Read as text and saves them as a subtitles file', { ...T, skip: browserSkip }, async () => {
    const MENU = (name) => `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((item) => item.textContent.trim() === ${JSON.stringify(name)})`;
    await page.evaluate(`document.querySelector('[data-video-more]').click()`);
    assert.ok(await page.waitFor(MENU('Read as text'), 10_000));
    await page.evaluate(`${MENU('Read as text')}.click()`);
    assert.ok(await page.waitFor(`(document.querySelector('[data-video-read]')?.textContent ?? '').includes('你好!')`, 20_000), 'what the video says is read out');
    const SAVE = `document.querySelector('[data-video-read] [data-save-subtitles]')`;
    assert.ok(await page.waitFor(`${SAVE} && !${SAVE}.disabled`, 10_000), 'captions can be saved');
    await page.evaluate(`${SAVE}.click()`);
    const file = path.join(downloads, 'Said film subtitles.zip');
    assert.ok(await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, 10_000), 'the subtitles are saved');
    const listed = spawnSync('unzip', ['-Z1', file], { encoding: 'utf8' });
    if (listed.status === 0) {
      assert.deepEqual(listed.stdout.trim().split('\n'), ['Said film.srt']);
      const srt = spawnSync('unzip', ['-p', file, 'Said film.srt'], { encoding: 'utf8' }).stdout;
      assert.match(srt, /^1\n00:00:00,500 --> 00:00:01,500\n你好!\n/);
    }
  });

  it('adds a video on its own row over the scenes, shown whole', { ...T, timeout: 180_000, skip: browserSkip }, async (t) => {
    const TOOL = `document.querySelector('button[aria-label="Add video or photo"]')`;
    assert.ok(await page.waitFor(TOOL, 20_000));
    await page.evaluate(`${TOOL}.click()`);
    assert.ok(await page.waitFor(`document.querySelector('[role="dialog"] input[type="file"]')`, 10_000));
    await setFiles(page, '[role="dialog"] input[type="file"]', [path.join(media, 'short.mp4')]);
    const ROW = `document.querySelector('[role="dialog"] [data-add-row]')`;
    assert.ok(await page.waitFor(`${ROW} && !${ROW}.disabled`, 30_000), 'a film with scenes offers its own row');
    await page.evaluate(`${ROW}.click()`);
    // The new item's card opens beside the stage too, so every open dialog is read.
    const DIALOGS = `[...document.querySelectorAll('[role="dialog"]')].map((one) => one.textContent).join(' | ')`;
    const OUTCOME = `(() => { const text = ${DIALOGS}; return text.includes('Added on its own row at the playhead.') ? 'added' : text.includes('can’t prepare videos') ? 'no-encoder' : ''; })()`;
    await page.waitFor(OUTCOME, 120_000);
    const outcome = await page.evaluate(OUTCOME);
    if (outcome === 'no-encoder') {
      await page.press('Escape');
      return t.skip('this Chrome has no H.264 encoder');
    }
    assert.equal(outcome, 'added', await page.evaluate(DIALOGS));
    const laid = () => (fs.existsSync(docPath(root, 'modules/laid.json')) ? JSON.parse(readDoc(root, 'modules/laid.json').text) : { items: [] });
    assert.ok(await until(() => laid().items.some((item) => item.kind === 'video'), 10_000), 'laid.json has the video');
    const video = laid().items.find((item) => item.kind === 'video');
    assert.equal(video.fit, 'contain');
    assert.equal(video.box, undefined, 'it fills the frame');
    assert.ok(Math.abs(video.dur - 2) < 0.2, String(video.dur));
    assert.equal(readDoc(root, `assets/${video.asset}`).mime, 'video/mp4');
    assert.equal(JSON.parse(readDoc(root, 'modules/scenes.json').text).scenes.length, 2, 'no scene is added');
    const DONE = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Done')`;
    assert.equal(await page.evaluate(`document.activeElement === ${DONE}`), true, 'focus goes to Done');
    await page.evaluate(`${DONE}.click()`);
    assert.ok(await page.waitFor(`!document.querySelector('[role="dialog"]')`, 10_000));
  });

  it('adds a photo with its length and description, and several files at once', { ...T, timeout: 240_000, skip: browserSkip }, async (t) => {
    const blank = path.join(tmpDir('motion-said-blank'), 'film');
    const { url: blankUrl } = await run.json(['open', blank, '--type', TYPE, '--title', 'Photo film', '--json']);
    const other = await browser.load(new URL('index.html', blankUrl).href, { ready: READY });
    try {
      const PHOTO = `document.querySelector('[data-video-transport] button[aria-label="Add photo"]')`;
      assert.ok(await other.waitFor(PHOTO, 20_000), 'an empty film offers Add photo');
      await other.evaluate(`${PHOTO}.click()`);
      assert.ok(await other.waitFor(`document.querySelector('[role="dialog"] input[type="file"]')`, 10_000));
      await setFiles(other, '[role="dialog"] input[type="file"]', [path.join(media, 'shop.png')]);
      assert.ok(await other.waitFor(`document.querySelector('[role="dialog"] [data-add-photo] img')`, 20_000), 'the photo shows');
      await other.evaluate(`document.querySelector('[role="dialog"] [data-add-photo] input[maxlength]').focus()`);
      await other.type('Our shop at night');
      const BUTTON = (label) => `[...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === '${label}')`;
      await other.evaluate(`${BUTTON('Add')}.click()`);
      assert.ok(await other.waitFor(`(document.querySelector('[role="dialog"]')?.textContent ?? '').includes('Your photo is in')`, 30_000), 'the photo is added');
      assert.ok(await until(() => fs.existsSync(docPath(blank, 'modules/scenes.json')), 10_000), 'the film has its scene list');
      const first = JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes;
      assert.equal(first.length, 1);
      assert.match(first[0].id, /^photo-[a-z0-9]{6}$/);
      assert.equal(first[0].desc, 'Our shop at night');
      assert.equal(first[0].dur, 4);
      assert.equal(readDoc(blank, `assets/${first[0].id}.webp`).mime, 'image/webp');
      await other.evaluate(`${BUTTON('Done')}.click()`);

      const TOOL = `document.querySelector('button[aria-label="Add video or photo"]')`;
      assert.ok(await other.waitFor(`${TOOL} && !document.querySelector('[role="dialog"]')`, 20_000));
      await other.evaluate(`${TOOL}.click()`);
      assert.ok(await other.waitFor(`document.querySelector('[role="dialog"] input[type="file"][multiple]')`, 10_000), 'the dialog takes several files');
      await setFiles(other, '[role="dialog"] input[type="file"]', [path.join(media, 'short.mp4'), path.join(media, 'shop.png')]);
      assert.ok(await other.waitFor(`document.querySelectorAll('[role="dialog"] [aria-label="Files to add"] li').length === 2 && ${BUTTON('Add 2')} && !${BUTTON('Add 2')}.disabled`, 30_000), 'both files are listed');
      const ROWS = `[...document.querySelectorAll('[role="dialog"] [aria-label="Files to add"] li')]`;
      assert.match(await other.evaluate(`${ROWS}[1].textContent`), /No description/, 'a photo without words says so');
      assert.equal(await other.evaluate(`${ROWS}[0].querySelector('[data-batch-up]').getAttribute('aria-disabled')`), 'true', 'the first row cannot go up');
      await other.evaluate(`${ROWS}[1].querySelector('[data-batch-up]').click()`);
      assert.ok(await other.waitFor(`${ROWS}[0].textContent.includes('shop.png')`, 10_000), 'Move up puts the photo first');
      await other.evaluate(`${BUTTON('Add 2')}.click()`);
      const OUTCOME = `(() => { const text = document.querySelector('[role="dialog"]')?.textContent ?? ''; return text.includes('Added as scenes 2 to 3') ? 'added' : text.includes('can’t prepare videos') ? 'no-encoder' : ''; })()`;
      await other.waitFor(OUTCOME, 120_000);
      const outcome = await other.evaluate(OUTCOME);
      if (outcome === 'no-encoder') return t.skip('this Chrome has no H.264 encoder');
      assert.equal(outcome, 'added', await other.evaluate(`document.querySelector('[role="dialog"]')?.textContent`));
      assert.equal(await other.evaluate(`document.activeElement?.textContent`), 'Done', 'focus goes to Done');
      assert.ok(await until(() => JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes.length === 3, 10_000), 'both are written');
      const all = JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes.map(({ id }) => id);
      assert.match(all[1], /^photo-[a-z0-9]{6}$/, 'in the order of the list');
      assert.match(all[2], /^video-[a-z0-9]{6}$/);
      await other.evaluate(`${BUTTON('Done')}.click()`);
      const options = `document.querySelector('button[aria-label$=", scene 1, scene options"]')`;
      assert.ok(await other.waitFor(options, 20_000));
      const at = await center(other, options);
      await other.click(at.x, at.y);
      assert.ok(await other.waitFor(ITEM('Add photo after this scene'), 10_000), 'a scene’s menu adds photos');
      assert.ok(await other.evaluate(`Boolean(${ITEM('Remove photo')})`), 'a photo scene’s menu removes it as a photo');
      await other.press('Escape');

      // A photo scene's description can be changed later, in the scene's Properties.
      await other.evaluate(`(() => {
        document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click();
        document.querySelector('[data-video-transport] button[aria-label="Back to start"]')?.click();
        if (!document.querySelector('[data-video-panel]')) document.querySelector('button[aria-label="Properties"]').click();
      })()`);
      const PROPERTIES_TAB = `[...document.querySelectorAll('[data-video-panel] [role="tab"]')].find((tab) => tab.textContent?.trim() === 'Properties')`;
      assert.ok(await other.waitFor(PROPERTIES_TAB, 10_000));
      await other.evaluate(`${PROPERTIES_TAB}.click()`);
      const DESC = `document.querySelector('[data-video-panel] [data-photo-desc]')`;
      assert.ok(await other.waitFor(`${DESC}?.value === 'Our shop at night'`, 15_000), 'the photo scene shows its description');
      await other.evaluate(`${DESC}.focus(); ${DESC}.select()`);
      await other.type('Our shop by day');
      await other.press('Enter');
      assert.ok(await until(() => JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes[0].desc === 'Our shop by day', 10_000), 'Enter keeps the new description');
      // 2026-12-05 (#128): the Enter and Escape an input method takes while it composes were the field's own: Enter kept
      // the half-composed words, Escape put back the stored description over what had been typed.
      const descOnDisk = () => JSON.parse(readDoc(blank, 'modules/scenes.json').text).scenes[0].desc;
      const composingKey = async (key) => {
        await other.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: 229 });
        await other.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: 229 });
      };
      await other.evaluate(`${DESC}.focus(); ${DESC}.setSelectionRange(${DESC}.value.length, ${DESC}.value.length)`);
      await other.type(' and night');
      await other.cdp('Input.imeSetComposition', { text: 'ye', selectionStart: 2, selectionEnd: 2 });
      assert.ok(await other.waitFor(`${DESC}?.value === 'Our shop by day and nightye'`, 5_000), 'the composed letters show');
      await composingKey('Enter');
      await composingKey('Escape');
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await screenshots()(other, 'motion-photo-desc-composing-keys.png');
      assert.equal(descOnDisk(), 'Our shop by day', 'an Enter the input method takes keeps nothing');
      assert.equal(await other.evaluate(`${DESC}.value`), 'Our shop by day and nightye', 'an Escape the input method takes leaves what was typed');
      await other.cdp('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      await other.press('Enter');
      assert.ok(await until(() => descOnDisk() === 'Our shop by day and night', 10_000), 'Enter after the composition keeps what was typed');
      const checked = await run.run(['check', blank, '--json']);
      assert.equal(checked.json.findings.filter((f) => f.level === 'error').length, 0, JSON.stringify(checked.json.findings));
    } finally {
      await other.close();
    }
  });
});

// What a person lays over the picture by hand (modules/laid.json): the rows on the timeline, a shape added from the
// tools, moved and retimed with the keys, undone, still there on a new page; a clip's sound detached into its own row
// and put back; and, without the tools under the stage, Add shape on the toolbar. test-artifacts/motion/laid is the film.
describe(`${TYPE} layers`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, root, url, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'laid');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const UNDO = process.platform === 'darwin' ? { meta: true } : { ctrl: true };
  const laid = () => (fs.existsSync(docPath(root, 'modules/laid.json')) ? JSON.parse(readDoc(root, 'modules/laid.json').text) : { items: [], mutes: [] });
  const item = (id) => laid().items.find((entry) => entry.id === id);
  const blur = () => page.evaluate(`document.activeElement?.blur?.()`);
  const pressItem = async (label) => {
    const ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === '${label}')`;
    assert.ok(await page.waitFor(ITEM, 10_000), `the menu offers ${label}`);
    const at = await page.evaluate(`(() => { const r = ${ITEM}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    // On a narrow page the notes of earlier steps can lie over the menu: then the item is chosen where it is.
    const open = await page.evaluate(`${ITEM}.contains(document.elementFromPoint(${at.x}, ${at.y}))`);
    if (open) await page.click(at.x, at.y);
    else await page.evaluate(`${ITEM}.click()`);
  };
  // Pressed where it shows; a page still settling after a resize can let the first press go by, so it is pressed again.
  const openMenu = async (selector) => {
    for (let tries = 0; tries < 3; tries += 1) {
      const at = await page.evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await page.click(at.x, at.y);
      if (!selector.endsWith('[data-laid-add]') || (await page.waitFor(`document.querySelector('[role="menu"]')`, 3_000))) return;
    }
  };

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-laid-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-laid-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    root = path.join(tmpDir('motion-laid-film'), 'film');
    for (const part of ['db', '_blobs']) fs.cpSync(path.join(fixture, part), path.join(root, part), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-laid-id]').length === 4`, 20_000), 'the rows show the four things laid');
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('shows what is laid in rows by layer, and the clip’s sound in a row of its own', { ...T, skip: browserSkip }, async () => {
    const rows = JSON.parse(await page.evaluate(`JSON.stringify(Object.fromEntries([...document.querySelectorAll('[data-laid-row]')].map((row) => [row.dataset.laidRow, [...row.querySelectorAll('[data-laid-id], [data-clip-sound]')].map((bar) => bar.getAttribute('aria-label'))])))`));
    assert.deepEqual(rows, {
      front: ['Pointer, 0.5 s to 3.5 s'],
      back: ['Fractal, 1 s to 3.5 s', 'Shape, 4 s to 6 s', 'Pattern, 4.5 s to 6.5 s'],
      'clip-sound': ['Sound of Intro, 0 s to 4 s'],
    });
    assert.ok(await page.waitFor(`document.querySelector('[data-clip-sound] [data-laid-wave]')`, 20_000), 'the clip’s sound shows its wave');
    await shots(page, 'laid-rows.png');
  });

  it('adds a rectangle from the tools, moves and retimes it with the keys, and undoes the move', { ...T, skip: browserSkip }, async () => {
    await openMenu('[data-edit-tools] [data-laid-add]');
    await pressItem('Rectangle');
    assert.ok(await until(() => laid().items.some((entry) => entry.name === 'Rectangle 1'), 10_000), 'laid.json has the rectangle');
    const added = laid().items.find((entry) => entry.name === 'Rectangle 1');
    assert.equal(added.kind, 'shape');
    assert.equal(added.layer, 'front');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="${added.id}"]') && document.querySelector('[data-laid-box="${added.id}"]')`, 20_000), 'it is picked: its frame and card show');
    await shots(page, 'laid-added.png');

    await page.evaluate(`document.querySelector('[data-laid-box="${added.id}"]').focus()`);
    await page.press('ArrowRight');
    assert.ok(await until(() => Math.abs(item(added.id).box.x - added.box.x - 0.01) < 1e-6, 10_000), 'ArrowRight moves it a hundredth');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-id="${added.id}"]')`, 20_000));
    await page.evaluate(`document.querySelector('[data-laid-id="${added.id}"]').focus()`);
    await page.press('ArrowRight');
    assert.ok(await until(() => Math.abs(item(added.id).at - added.at - 0.1) < 1e-6, 10_000), 'ArrowRight on its bar starts it a tenth later');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => item(added.id).at === added.at, 10_000), 'undo takes the retime back');
    await page.press('z', UNDO);
    assert.ok(await until(() => item(added.id).box.x === added.box.x, 10_000), 'undo takes the move back');
    await page.press('z', { ...UNDO, shift: true });
    assert.ok(await until(() => Math.abs(item(added.id).box.x - added.box.x - 0.01) < 1e-6, 10_000), 'redo moves it again');
  });

  it('keeps what was laid on a new page', { ...T, skip: browserSkip }, async () => {
    const rect = laid().items.find((entry) => entry.name === 'Rectangle 1');
    const again = await browser.load(url, { ready: READY });
    try {
      await again.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
      assert.ok(await again.waitFor(`document.querySelector('[data-laid-id="${rect.id}"]')?.getAttribute('aria-label')?.startsWith('Rectangle 1, ')`, 20_000), 'the new page has the rectangle');
    } finally {
      await again.close?.();
    }
  });

  it('detaches the clip’s sound into the sound row, silences the clip, and restores it', { ...T, skip: browserSkip }, async () => {
    await blur();
    await openMenu('[data-clip-sound] [data-laid-detach]');
    assert.ok(await until(() => laid().mutes.length === 1, 10_000), 'the clip is silenced in its scene');
    assert.deepEqual(laid().mutes, [{ scene: 'intro', asset: 'clip' }]);
    const sound = laid().items.find((entry) => entry.kind === 'sound');
    assert.equal(sound.of, 'intro');
    assert.equal(sound.asset, 'clip');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-row="sound"] [data-laid-id="${sound.id}"]') && document.querySelector('[data-clip-sound][data-off]')`, 20_000), 'the sound row has it, the clip’s row says it is off');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-row="sound"] [data-laid-wave]')`, 20_000), 'the detached sound shows its wave');
    await shots(page, 'laid-detached.png');

    await openMenu('[data-clip-sound][data-off] [data-laid-restore]');
    assert.ok(await until(() => laid().mutes.length === 0 && !laid().items.some((entry) => entry.kind === 'sound'), 10_000), 'restore hears the clip again');
    assert.ok(await page.waitFor(`!document.querySelector('[data-laid-row="sound"]') && !document.querySelector('[data-clip-sound][data-off]')`, 20_000));
  });

  it('deletes the picked thing with Delete', { ...T, skip: browserSkip }, async () => {
    const rect = laid().items.find((entry) => entry.name === 'Rectangle 1');
    await page.evaluate(`document.querySelector('[data-laid-id="${rect.id}"]').focus()`);
    await page.press('Delete');
    assert.ok(await until(() => item(rect.id) === undefined, 10_000), 'laid.json lets it go');
    assert.ok(await page.waitFor(`!document.querySelector('[data-laid-id="${rect.id}"]')`, 20_000));
  });

  it('changes a bar\'s length with Alt, its start with Alt and Shift, and its order with Up and Down, a step for each run', { ...T, skip: browserSkip }, async () => {
    const was = item('video1');
    const order = () => {
      const items = laid().items.filter((entry) => entry.kind !== 'sound');
      return [...items.filter((entry) => entry.layer === 'front'), ...items.filter((entry) => entry.layer !== 'front')].map((entry) => entry.id);
    };
    const before = order();
    await page.evaluate(`document.querySelector('[data-laid-id="video1"]').focus()`);
    await page.press('ArrowRight', { alt: true });
    await page.press('ArrowRight', { alt: true });
    assert.ok(await until(() => Math.abs(item('video1').dur - was.dur - 0.2) < 1e-6, 10_000), 'Alt+ArrowRight twice: two tenths longer');
    assert.equal(item('video1').at, was.at, 'its start stays');
    await page.press('ArrowLeft', { alt: true, shift: true });
    assert.ok(await until(() => Math.abs(item('video1').at - was.at + 0.1) < 1e-6, 10_000), 'Alt+Shift+ArrowLeft starts it a tenth sooner');
    assert.ok(Math.abs(item('video1').from - was.from + 0.1) < 1e-6, 'and from a tenth sooner in its file');
    await page.press('ArrowUp');
    assert.ok(await until(() => order().indexOf('video1') === before.indexOf('video1') - 1, 10_000), 'ArrowUp draws it over the one above');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => JSON.stringify(order()) === JSON.stringify(before), 10_000), 'one undo takes the order back');
    await page.press('z', UNDO);
    assert.ok(await until(() => item('video1').at === was.at, 10_000), 'the next takes the start back');
    await page.press('z', UNDO);
    assert.ok(await until(() => item('video1').dur === was.dur, 10_000), 'and the next both presses of the length');
  });

  it('brings a picture to the front and sends it to the back from its card', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.querySelector('[data-laid-id="photo1"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="photo1"] [data-laid-front]')`, 10_000), 'its card offers Bring to front');
    await page.evaluate(`document.querySelector('[data-laid-card="photo1"] [data-laid-front]').click()`);
    assert.ok(await until(() => laid().items[0].id === 'photo1' && item('photo1').layer === 'front', 10_000), 'it is drawn over everything');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="photo1"] [data-laid-front]').getAttribute('aria-disabled') === 'true'`, 10_000), 'Bring to front is off once it is there');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-row="front"] [data-laid-id="photo1"]')`, 10_000), 'its bar moves to the front row');
    await page.evaluate(`document.querySelector('[data-laid-card="photo1"] [data-laid-back]').click()`);
    const pictures = () => laid().items.filter((entry) => entry.kind !== 'sound');
    assert.ok(await until(() => pictures().at(-1).id === 'photo1' && item('photo1').layer === undefined, 10_000), 'Send to back draws it under everything');
    await shots(page, 'laid-order.png');
  });

  it('moves the end of an arrow from the Ends fields', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.querySelector('[data-laid-id="arrow1"]').click()`);
    const FIELD = `document.querySelector('[data-laid-card="arrow1"] input[aria-label="End X"]')`;
    assert.ok(await page.waitFor(`${FIELD} && !document.querySelector('[data-laid-card="arrow1"] input[aria-label="Left"]')`, 10_000), 'an arrow shows its ends in place of its frame');
    await page.evaluate(`(() => { const input = ${FIELD}; input.focus(); input.select(); })()`);
    await page.type('50');
    await page.press('Enter');
    const end = () => {
      const { box, points } = item('arrow1');
      const at = points[1];
      return { x: box.x + (at.includes('w') ? 0 : at.includes('e') ? box.w : box.w / 2), y: box.y + (at.includes('n') ? 0 : at.includes('s') ? box.h : box.h / 2) };
    };
    assert.ok(await until(() => Math.abs(end().x - 0.5) < 0.002, 10_000), 'the end is at half the width');
    assert.ok(Math.abs(end().y - 0.32) < 0.002, 'and as high as it was');
  });

  it('edits the picked thing in the Properties panel, where it can be renamed', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.querySelector('[data-laid-card="arrow1"] [data-laid-to-panel]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-section="arrow1"]') && !document.querySelector('[data-laid-card]')`, 10_000), 'the panel has it, the card is gone');
    assert.match(await page.evaluate(`document.querySelector('[data-laid-section="arrow1"]').textContent`), /Row 1 of 4/);
    const NAME = `document.querySelector('[data-laid-section="arrow1"] input[aria-label="Name"]')`;
    await page.evaluate(`(() => { const input = ${NAME}; input.focus(); input.select(); })()`);
    await page.type('Hero');
    await page.press('Enter');
    assert.ok(await until(() => item('arrow1').name === 'Hero', 10_000), 'laid.json has the new name');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-id="arrow1"]').getAttribute('aria-label').startsWith('Hero, ')`, 10_000), 'its bar says it');
    await shots(page, 'laid-panel.png');
    await page.evaluate(`document.querySelector('[data-laid-section="arrow1"] [data-laid-back-out]').click()`);
    assert.ok(await page.waitFor(`!document.querySelector('[data-laid-section]')`, 10_000), 'Back lets it go');
  });

  it('shows frames of a laid video along its bar', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[data-laid-id="video1"] [data-laid-tiles] canvas')].some((canvas) => canvas.width > 1)`, 20_000), 'a frame is drawn');
  });

  it('splits the clip\'s sound off when it is dragged, and moves it there', { ...T, skip: browserSkip }, async () => {
    await blur();
    const at = await page.evaluate(`(() => { const r = document.querySelector('[data-clip-sound]').getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2, w: r.width }; })()`);
    await page.dragMouse([at.x, at.y], [at.x + at.w / 8, at.y]);
    assert.ok(await until(() => laid().mutes.length === 1, 10_000), 'the clip is silenced in its scene');
    const sound = laid().items.find((entry) => entry.kind === 'sound');
    assert.equal(sound.of, 'intro');
    assert.ok(sound.at > 0.2, `it starts later than the clip's sound: ${sound.at}`);
    await page.press('z', UNDO);
    assert.ok(await until(() => laid().mutes.length === 0 && !laid().items.some((entry) => entry.kind === 'sound'), 10_000), 'one undo puts it back');
  });

  it('keeps what lost its scene waiting, to be placed at the playhead or removed, and brings it back with the scene', { ...T, skip: browserSkip }, async () => {
    const PLAYHEAD = `Number(document.querySelector('[role="slider"][aria-label="Playhead"]')?.getAttribute('aria-valuenow'))`;
    await blur();
    let home = false;
    for (let i = 0; i < 10 && !home; i++) {
      await page.press('Home');
      home = await page.waitFor(`${PLAYHEAD} === 0`, 1_000);
    }
    assert.ok(home, 'the playhead is at the start');
    await page.evaluate(`document.querySelector('[data-play-row] button[aria-label="Next cut"]').click()`);
    assert.ok(await page.waitFor(`${PLAYHEAD} >= 4`, 10_000), 'the playhead is in the outro');
    if (!(await page.evaluate(`Boolean(document.querySelector('[data-video-panel]'))`))) await page.evaluate(`document.querySelector('button[aria-label="Properties"]').click()`);
    const HIDE = `[...document.querySelectorAll('[data-video-panel] button')].find((b) => b.textContent.trim() === 'Hide scene')`;
    assert.ok(await page.waitFor(HIDE, 10_000), 'the outro can be hidden');
    await page.evaluate(`${HIDE}.click()`);
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-laid-waiting]').length === 2`, 20_000), 'the shape and the video on it wait in rows of their own');
    assert.match(await page.evaluate(`document.querySelector('[data-laid-waiting="oval1"]').textContent`), /^Shape lost its scene/);
    assert.equal(item('oval1').scene, 'outro', 'laid.json is not changed');
    await shots(page, 'laid-lost.png');
    await page.evaluate(`[...document.querySelectorAll('[data-laid-waiting="video1"] button')].find((b) => b.textContent === 'Place at playhead').click()`);
    assert.ok(await until(() => item('video1').scene === 'intro', 10_000), 'Place at playhead puts it on the scene there');
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-id="video1"]') && !document.querySelector('[data-laid-waiting="video1"]')`, 10_000));
    await page.evaluate(`[...document.querySelectorAll('[data-laid-waiting="oval1"] button')].find((b) => b.textContent === 'Remove').click()`);
    assert.ok(await until(() => item('oval1') === undefined, 10_000), 'Remove lets it go');
    await blur();
    await page.press('z', UNDO);
    assert.ok(await until(() => item('oval1') !== undefined, 10_000), 'undo brings it back');
    await page.press('z', UNDO);
    assert.ok(await until(() => item('video1').scene === 'outro', 10_000), 'and the video to where it was');
    await page.press('z', UNDO);
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-id="oval1"]') && document.querySelector('[data-laid-id="video1"]') && !document.querySelector('[data-laid-waiting]')`, 20_000), 'undoing the hide brings them back with the scene');
  });

  it('offers Add shape on the toolbar when there are no tools under the stage', { ...T, skip: browserSkip }, async () => {
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`!document.querySelector('[data-edit-tools]') && document.querySelector('[data-video-transport] [data-laid-add]')`, 10_000), 'the toolbar has it');
    // The notes of the steps before cover much of a narrow page.
    await page.evaluate(`document.querySelectorAll('[aria-label="Notifications"] button[aria-label="Dismiss"]').forEach((b) => b.click())`);
    assert.ok(await page.waitFor(`!document.querySelector('[data-toast]')`, 10_000), 'the notes are gone');
    await openMenu('[data-video-transport] [data-laid-add]');
    await pressItem('Line');
    assert.ok(await until(() => laid().items.some((entry) => entry.name === 'Line 1'), 10_000), 'laid.json has the line');
    const line = laid().items.find((entry) => entry.name === 'Line 1');
    assert.deepEqual(line.points, ['w', 'e']);
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-laid-end]').length === 2`, 20_000), 'a line is picked by its two ends');
    await shots(page, 'laid-toolbar-line.png');
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  });
});

// The filmstrip's cards, its height handle and the form it takes as the player gets shorter, the play row's cuts, and
// the More menu's playback rows.
describe(`${TYPE} filmstrip and play row`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'playback');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const SAID = (pattern) => `[...document.querySelectorAll('[role="status"][aria-live]')].some((el) => ${pattern}.test(el.textContent || ''))`;
  const size = (width, height) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const menuItem = (name) => `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((item) => item.textContent.trim() === ${JSON.stringify(name)})`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-strip-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-strip-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmpDir('motion-strip-film'), 'film');
    fs.cpSync(fixture, root, { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    browser = await launch();
    page = await browser.load(new URL('index.html', publicUrl).href, { ready: READY });
    await size(1280, 900);
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-scene-button]').length === 2`, 20_000), 'the strip shows a card for each scene');
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('makes each card a button that says its scene and opens its options from the keyboard', { ...T, skip: browserSkip }, async () => {
    const cards = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[data-scene-button]')].map((card) => [card.getAttribute('role'), card.tabIndex, card.getAttribute('aria-label')]))`));
    assert.deepEqual(cards, [
      ['button', 0, 'Intro, scene 1 of 2, 3 seconds. Scene options'],
      ['button', 0, 'Outro, scene 2 of 2, 2 seconds. Scene options'],
    ]);
    await page.evaluate(`document.querySelector('[data-scene-button="1"]').focus()`);
    await page.press('Enter');
    assert.ok(await page.waitFor(`document.querySelector('[role="menu"]')`, 10_000), 'Enter opens the scene’s options');
    await shots(page, 'strip-card-menu.png');
    await page.press('Escape');
    assert.ok(await page.waitFor(`document.querySelector('main') && !document.querySelector('[role="menu"]')`, 10_000));
  });

  it('jumps to the next cut and says where it landed', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.activeElement?.blur?.()`);
    await page.press('Home');
    await clickOn(page, `document.querySelector('button[aria-label="Next cut"]')`, 'Next cut');
    assert.ok(await page.waitFor(SAID(/3 seconds of 5 seconds, Outro/), 10_000), 'the jump is said aloud');
  });

  it('resets the strip height on a double click of its handle', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(`document.querySelector('[data-timeline-height]')`, 10_000));
    await page.evaluate(`document.querySelector('[data-timeline-height]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    assert.ok(await page.waitFor(SAID(/Scenes \d+ pixels high/), 10_000), 'the reset height is said aloud');
  });

  it('offers a taller timeline in More, and the single keys with what they do', { ...T, skip: browserSkip }, async () => {
    await clickOn(page, `document.querySelector('[data-video-more]')`, 'More');
    assert.ok(await page.waitFor(menuItem('Taller timeline'), 10_000), 'More has Taller timeline');
    assert.ok(await page.evaluate(`Boolean(${menuItem('Shorter timeline')})`));
    assert.match(await page.evaluate(`document.querySelector('[role="menu"] [data-letter-keys-description]')?.textContent ?? ''`), /^F for full screen/);
    await shots(page, 'strip-more.png');
    await page.press('Escape');
    assert.ok(await page.waitFor(`document.querySelector('main') && !document.querySelector('[role="menu"]')`, 10_000));
  });

  it('gives way to the plain timeline on a short player and comes back on a tall one', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.activeElement?.blur?.()`);
    await page.hover(5, 5);
    await size(1280, 480);
    assert.ok(await page.waitFor(`document.querySelector('main [data-video-timeline]') && !document.querySelector('[data-timeline-height]') && !document.querySelector('[data-edit-tools]')`, 10_000), 'a short player shows the plain timeline: no strip handle, no tools under the stage');
    await shots(page, 'strip-plain.png');
    await size(1280, 900);
    assert.ok(await page.waitFor(`document.querySelector('[data-timeline-height]') && document.querySelector('[data-edit-tools]')`, 10_000), 'a tall one shows the strip again');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });
});

// The stage keeps a film to its picture (no keys, frames, windows or rewrites), the Properties panel takes a laid
// item only with room for it, and the frames' holder says while the film plays.
describe(`${TYPE} the stage's guard and the laid panel's room`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, url, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'laid');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  // The film tries what the stage refuses, and counts the keys and pastes it hears.
  const PROBE = [
    'window.__heard = 0;',
    "for (const kind of ['keydown', 'keyup', 'input', 'paste', 'copy']) window.addEventListener(kind, () => { window.__heard += 1; }, true);",
    "const nested = document.createElement('iframe'); nested.srcdoc = '<p>inside</p>'; kit.stage.append(nested);",
    'window.__nestedDoc = nested.contentDocument;',
    "window.__opened = window.open('about:blank');",
    "document.write('<p>gone</p>');",
    "window.__exec = document.execCommand('selectAll');",
    "document.designMode = 'on';",
  ].join('\n');
  const STAGE = `typeof window.__heard === 'number' ? JSON.stringify({ heard: window.__heard, frames: document.querySelectorAll('iframe, embed, object').length, nestedDoc: window.__nestedDoc, opened: window.__opened, exec: window.__exec, design: document.designMode, title: document.querySelector('h1')?.textContent ?? null }) : null`;
  const REFUSED = /is not available to a film/;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-guard-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-guard-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmpDir('motion-guard-film'), 'film');
    for (const part of ['db', '_blobs']) fs.cpSync(path.join(fixture, part), path.join(root, part), { recursive: true });
    const intro = path.join(root, 'db', 'modules', 'scene-intro.js.json');
    const module = JSON.parse(fs.readFileSync(intro, 'utf8'));
    module.text = module.text.replace('kit.stage.append(wrap);', `kit.stage.append(wrap);\n${PROBE}`);
    fs.writeFileSync(intro, JSON.stringify(module));
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY, ignore: [REFUSED] });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  // 2026-12-02: a film's code could hear what a person typed into the stage, add frames and rewrite the stage.
  it('gives the film no keys, nested frames, windows, rewrites or editing', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(`document.querySelectorAll('[data-laid-id]').length === 4`, 20_000), 'the film is up');
    const stageState = async () => (await page.evaluateAll(STAGE)).filter((value) => typeof value === 'string').map((value) => JSON.parse(value))[0];
    assert.ok(await until(async () => (await stageState()) !== undefined, 10_000), 'the probe ran');
    const at = await page.evaluate(`(() => { const r = document.querySelector('iframe[title="Animation"]').getBoundingClientRect(); return [r.x + 24, r.y + r.height - 24]; })()`);
    // On the picture away from its words, so the page's own word editing does not take the keys.
    await page.click(...at);
    await page.type('xq');
    const state = await stageState();
    assert.deepEqual(state, { heard: 0, frames: 0, nestedDoc: null, opened: null, exec: false, design: 'off', title: 'Laid layers' });
    assert.ok(await page.evaluate(`document.hasFocus()`), 'the page keeps the keyboard');
    await shots(page, 'stage-guard.png');
  });

  it('offers Edit in panel only when the window has room for the panel', { ...T, skip: browserSkip }, async () => {
    await page.evaluate(`document.querySelector('[data-laid-id="arrow1"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="arrow1"] [data-laid-to-panel]')`, 10_000), 'a wide window offers it');
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="arrow1"]') && !document.querySelector('[data-laid-card="arrow1"] [data-laid-to-panel]')`, 10_000), 'a narrow one keeps the fields on the card');
    await shots(page, 'laid-card-narrow.png');
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-card="arrow1"] [data-laid-to-panel]')`, 10_000), 'wide again: the card offers it again');
    await page.evaluate(`document.querySelector('[data-laid-card="arrow1"] [data-laid-to-panel]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('[data-laid-section="arrow1"]') && !document.querySelector('[data-laid-card]')`, 10_000), 'the panel has it');
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 860, deviceScaleFactor: 1, mobile: false });
    assert.ok(await page.waitFor(`!document.querySelector('[data-laid-section]') && document.querySelector('[data-laid-card="arrow1"]')`, 10_000), 'too narrow: the card comes back');
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(`document.querySelector('[data-laid-section="arrow1"] [data-laid-back-out]')?.click()`);
  });

  it('marks the frames’ holder while the film plays', { ...T, skip: browserSkip }, async () => {
    const HOLDER = `document.querySelector('iframe[title="Animation"]').parentElement`;
    assert.equal(await page.evaluate(`${HOLDER}.hasAttribute('data-animation-playing')`), false);
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Play"]').click()`);
    assert.ok(await page.waitFor(`${HOLDER}.hasAttribute('data-animation-playing')`, 5_000), 'marked while it plays');
    await page.evaluate(`document.querySelector('[data-video-transport] button[aria-label="Pause"]')?.click()`);
    assert.ok(await page.waitFor(`!${HOLDER}.hasAttribute('data-animation-playing')`, 5_000), 'not once paused');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });
});

// A version's options open where it was right-clicked, and the wheel over them closes them and scrolls on.
describe(`${TYPE} the version strip's menu`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, url, browser, page;
  const shots = screenshots();
  const fixture = path.join(repoRoot, 'test-artifacts', 'motion', 'bakery', 'db');
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const TILE = `document.querySelector('[data-ratio-strip] [role="radio"][aria-label="Night bake, Wide, 16:9"]')`;
  const POPUP = `document.querySelector('[role="menu"]')`;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    run = cli(dir, { HOME: tmpDir('motion-strip-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-strip-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmpDir('motion-strip-film'), 'film');
    fs.cpSync(fixture, path.join(root, 'db'), { recursive: true });
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--json']);
    url = new URL('index.html', publicUrl).href;
    browser = await launch();
    page = await browser.load(url, { ready: READY });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('opens a version’s options at the pointer on a right-click, and the wheel over them closes them', { ...T, skip: browserSkip }, async () => {
    assert.ok(await page.waitFor(TILE, 15_000), 'the night version has a tile');
    const [x, y] = await page.evaluate(`(() => { const r = ${TILE}.getBoundingClientRect(); return [r.x + r.width * 0.75, r.y + r.height * 0.75]; })()`);
    await page.rightClick(x, y);
    assert.ok(await page.waitFor(`${POPUP} && [...${POPUP}.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent.trim() === 'Rename')`, 5_000), 'its options open');
    const box = await page.evaluate(`(() => { const r = ${POPUP}.getBoundingClientRect(); return [r.x, r.y]; })()`);
    assert.ok(Math.abs(box[0] - x) <= 12 && box[1] >= y && box[1] - y <= 12, `the menu opens at the pointer: ${box} for ${x},${y}`);
    await shots(page, 'version-menu-at-pointer.png');
    const inside = await page.evaluate(`(() => { const r = ${POPUP}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: inside[0], y: inside[1], deltaX: 0, deltaY: 120 });
    assert.ok(await page.waitFor(`!${POPUP}`, 5_000), 'the wheel closes the menu');
    assert.deepEqual(page.problems.filter((p) => !p.includes('/favicon.ico')), []);
  });
});

// A MOV has no size limit: the dialog says how big a second is and nothing about stopping, and a MOV the browser
// cannot hold stops with a plain reason and no file, the page still there; then the same MOV is saved.
describe(`${TYPE} MOV export`, { skip: skip() || (browserSkip && 'no Chrome') }, () => {
  let run, browser, page, downloads;
  const shots = screenshots();
  const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
  const DIALOG = `document.querySelector('[role="dialog"]')`;
  const MOV = `document.querySelector('[role="dialog"] button[aria-label="A MOV that keeps the transparent background, for a video editor"]')`;
  const pressExport = `[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`;
  const movFiles = () => (fs.existsSync(downloads) ? fs.readdirSync(downloads).filter((file) => file.endsWith('.mov')) : []);

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const home = tmpDir('motion-mov-home');
    downloads = path.join(home, 'Downloads');
    run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-mov-state'), OPEN_ARTIFACTS_USER: 'E2E' });
    const root = path.join(tmpDir('motion-mov-film'), 'film');
    const { url: publicUrl } = await run.json(['open', root, '--type', TYPE, '--title', 'Clear overlay', '--json']);
    const scenes = { ...SCENES_JSON, background: 'transparent', scenes: [{ id: 'outro', name: 'Outro', dur: 2, desc: 'A line over clear ground.' }] };
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Clear overlay', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(scenes) } },
      { op: 'set', path: 'modules/base.css', data: { kind: 'css', text: '.wrap { width: 100%; height: 100%; display: grid; place-items: center; } .headline { font-size: 72px; color: #d98a3d; margin: 0; }' } },
      { op: 'set', path: 'modules/scene-outro.js', data: { kind: 'js', text: OUTRO_SCENE } },
      { op: 'set', path: 'modules/score.js', data: { kind: 'js', text: `kit.score((S) => {
        S.program('keys', 'marimba');
        S.note('keys', 'E5', { t: 0, dur: 0.5, vel: 60 });
      });` } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
    browser = await launch();
    page = await browser.load(new URL('index.html', publicUrl).href, { ready: READY });
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('says a MOV’s size per second with no limit, stops plainly when the browser cannot hold it, then saves it', { ...T, timeout: 240_000 }, async () => {
    await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
    assert.ok(await page.waitFor(`${DIALOG} && !${DIALOG}.textContent.includes('Checking this browser')`, 15_000), 'the export dialog opens');
    assert.ok(await page.waitFor(`!!${MOV}`, 5_000), 'MOV is offered');
    await page.evaluate(`${MOV}.click()`);
    assert.ok(await page.waitFor(`${DIALOG}.textContent.includes('per second')`, 60_000), 'the MOV estimate is said per second');
    const said = await page.evaluate(`${DIALOG}.textContent`);
    assert.doesNotMatch(said, /limit|stops at|would fit/i, said);
    await shots(page, 'mov-export-options.png');

    // The browser has no room for the file: the export stops with a reason, saves nothing, and the page goes on.
    await page.evaluate(`(() => {
      const Kept = window.Blob;
      window.__keptBlob = Kept;
      window.Blob = class extends Kept {
        constructor(parts, options) {
          if (options?.type === 'video/quicktime') throw new RangeError('Array buffer allocation failed');
          super(parts, options);
        }
      };
    })()`);
    await page.evaluate(pressExport);
    assert.ok(await page.waitFor(`${DIALOG}?.textContent.includes('This browser couldn’t hold a MOV this large')`, 120_000), 'the export stops with a plain reason');
    const failed = await page.evaluate(`${DIALOG}.textContent`);
    assert.match(failed, /Try .*shorter animation\./, failed);
    assert.doesNotMatch(failed, /\d+ MB/, failed);
    await shots(page, 'mov-export-out-of-memory.png');
    assert.deepEqual(movFiles(), [], 'no part of a MOV is saved');
    assert.ok(await page.evaluate(`!!${READY}`), 'the page is still there');

    await page.evaluate(`window.Blob = window.__keptBlob`);
    await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Try again').click()`);
    assert.ok(await page.waitFor(`!!${MOV} && ${MOV}.getAttribute('aria-pressed') === 'true'`, 10_000), 'back to the options, MOV still picked');
    await page.evaluate(pressExport);
    assert.ok(await until(() => movFiles().length === 1, 180_000, 500), 'a MOV file is saved');
    const file = path.join(downloads, movFiles()[0]);
    let size = -1;
    await until(() => {
      const now = fs.statSync(file).size;
      const still = now > 0 && now === size;
      size = now;
      return still;
    }, 20_000, 1000);
    const head = fs.readFileSync(file).subarray(0, 12);
    assert.equal(head.subarray(4, 12).toString('latin1'), 'ftypqt  ', 'a QuickTime movie');
  });
});
