#!/usr/bin/env node
// Audits trusted, locally served artboard exports. Does not write to the artifact or update baselines.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './lib/browser.mjs';

export function validate(config) {
  const { origin, boards } = config;
  const url = new URL(origin);
  if (!['127.0.0.1', '[::1]'].includes(url.hostname) || url.protocol !== 'http:' || url.origin !== origin) {
    throw new Error('Use an explicit loopback HTTP origin, e.g. http://127.0.0.1:8000');
  }
  if (!Array.isArray(boards) || !boards.length || boards.length > 100) throw new Error('Specify 1–100 boards');
  const ids = new Set();
  for (const board of boards) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(board.id) || typeof board.id !== 'string' || ids.has(board.id)) {
      throw new Error('Board IDs must be unique lowercase ASCII slugs');
    }
    ids.add(board.id);
    if (typeof board.path !== 'string' || new URL(board.path, origin).origin !== origin) throw new Error('Board must be on the configured origin');
    if (typeof board.ready !== 'string' || !board.ready.trim()) throw new Error('Specify a readiness selector');
    if (!Array.isArray(board.viewports) || !board.viewports.length || board.viewports.length > 8) throw new Error('Specify 1–8 viewports per board');
    const sizes = new Set();
    for (const viewport of board.viewports) {
      const { width, height } = viewport;
      const key = width + 'x' + height;
      if (![width,height].every(x => Number.isInteger(x) && x >= 200 && x <= 2560) || sizes.has(key)) throw new Error('Invalid or duplicate viewport');
      sizes.add(key);
    }
    if (!Array.isArray(board.visible ?? []) || !(board.visible ?? []).every(x => typeof x === 'string' && x.trim())) throw new Error('Invalid visible selectors');
    if (!Array.isArray(board.disjoint ?? []) || !(board.disjoint ?? []).every(x => Array.isArray(x) && x.length === 2 && x.every(y => typeof y === 'string' && y.trim()))) throw new Error('Invalid disjoint selector pairs');
  }
}

function inspect(board) {
  const findings = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth + 1) findings.push({ kind: 'horizontal-overflow', expected: root.clientWidth, actual: root.scrollWidth });
  function box(selector) {
    const matches = document.querySelectorAll(selector);
    const el = matches[0];
    if (matches.length !== 1 || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
      findings.push({ kind: 'missing-or-not-visible', selector, count: matches.length });
      return null;
    }
    return el;
  }
  for (const selector of board.visible ?? []) {
    const el = box(selector);
    if (!el) continue;
    const b = el.getBoundingClientRect();
    let clip = { left: 0, top: 0, right: root.clientWidth, bottom: root.clientHeight };
    for (let a = el.parentElement; a && a !== root; a = a.parentElement) {
      const style = getComputedStyle(a);
      const r = a.getBoundingClientRect();
      for (const [axis,start,end,offset,size] of [['X','left','right','clientLeft','clientWidth'],['Y','top','bottom','clientTop','clientHeight']]) {
        if (style['overflow' + axis] === 'visible') continue;
        const edge = r[start] + a[offset];
        clip[start] = Math.max(clip[start], edge);
        clip[end] = Math.min(clip[end], edge + a[size]);
      }
    }
    if (b.width <= 0 || b.height <= 0 || b.left < clip.left - 1 || b.right > clip.right + 1 || b.top < clip.top - 1 || b.bottom > clip.bottom + 1) {
      findings.push({ kind: 'clipped', selector, bounds: b.toJSON(), clip });
    }
  }
  for (const [first, second] of board.disjoint ?? []) {
    const a = box(first)?.getBoundingClientRect(), b = box(second)?.getBoundingClientRect();
    if (a && b && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
      findings.push({ kind: 'overlap', selectors: [first, second] });
    }
  }
  return findings;
}

async function comparePixels(before, after) {
  async function read(base64) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const c = Object.assign(document.createElement('canvas'), { width: image.naturalWidth, height: image.naturalHeight });
    c.getContext('2d').drawImage(image, 0, 0);
    return c;
  }
  const a = await read(before), b = await read(after);
  if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true };
  const n = a.width * a.height;
  const A = a.getContext('2d').getImageData(0, 0, a.width, a.height).data;
  const ctx = b.getContext('2d');
  const B = ctx.getImageData(0, 0, b.width, b.height).data;
  const diff = ctx.createImageData(b.width, b.height);
  let changed = 0;
  for (let p = 0; p < A.length; p += 4) {
    const isChanged = [0,1,2,3].some(i => A[p+i] !== B[p+i]);
    if (isChanged) changed++;
    diff.data.set(isChanged ? [220, 30, 110, 255] : [235, 235, 235, 255], p);
  }
  ctx.putImageData(diff, 0, 0);
  return { changed, total: n, png: b.toDataURL().split(',')[1] };
}

export async function audit(config, output, baselines) {
  validate(config);
  // Require a new directory to avoid accidentally overwriting evidence or approved baselines.
  await fs.mkdir(output);
  const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE ::1'] });
  const results = [];
  try {
    const comparator = baselines && await browser.load('about:blank');
    for (const board of config.boards) for (const { width, height } of board.viewports) {
      const name = board.id + '-' + width + 'x' + height;
      const entry = { board: board.id, viewport: { width, height, dpr: 1 }, findings: [] };
      results.push(entry);
      let page;
      try {
        // Set the viewport before navigation so CSS and app startup see the intended dimensions.
        page = await browser.load('about:blank');
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await page.colorScheme('light');
        await page.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
        const url = new URL(board.path, config.origin);
        const nav = await page.cdp('Page.navigate', { url: url.href });
        if (nav.errorText) throw new Error(nav.errorText);
        const ready = `location.origin === ${JSON.stringify(config.origin)} && !!document.querySelector(${JSON.stringify(board.ready)})`;
        if (!(await page.waitFor(ready, 10000))) throw new Error('Readiness selector did not appear on the configured origin');
        await page.evaluate('document.fonts.ready.then(() => true)', { timeout: 10000 });
        entry.findings.push(...await page.evaluate(`(${inspect})(${JSON.stringify(board)})`));
        entry.screenshot = name + '.png';
        const png = await page.screenshot(path.join(output, entry.screenshot));
        if (baselines) {
          const baseline = await fs.readFile(path.join(baselines, entry.screenshot)).catch(e => {
            if (e.code !== 'ENOENT') throw e;
            return null;
          });
          if (!baseline) entry.findings.push({ kind: 'baseline-missing' });
          else {
            const inputs = [baseline.toString('base64'), (await fs.readFile(png)).toString('base64')];
            const { png: diff, ...comparison } = await comparator.evaluate(`(${comparePixels})(...${JSON.stringify(inputs)})`);
            entry.pixelComparison = comparison;
            if (comparison.sizeMismatch) entry.findings.push({ kind: 'baseline-size-mismatch' });
            else if (comparison.changed) {
              entry.findings.push({ kind: 'pixels-changed', changed: comparison.changed });
              entry.diff = name + '-diff.png';
              await fs.writeFile(path.join(output, entry.diff), Buffer.from(diff, 'base64'));
            }
          }
        }
      } catch (error) {
        entry.findings.push({ kind: 'audit-error', message: error.message });
      } finally {
        if (page) {
          entry.findings.push(...page.problems.map(message => ({ kind: 'browser-error', message })));
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  const summary = { schema: 1, results, passed: results.every(result => !result.findings.length) };
  await fs.writeFile(path.join(output, 'audit.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [manifest, output, baselines, ...rest] = process.argv.slice(2);
  try {
    if (!manifest || !output || rest.length) throw new Error('Usage: node e2e/visual-audit.mjs <manifest.json> <new-output-dir> [approved-baseline-dir]');
    const result = await audit(JSON.parse(await fs.readFile(manifest, 'utf8')), output, baselines);
    console.log(path.join(output, 'audit.json'));
    if (!result.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
