#!/usr/bin/env node
// How fast the Motion editor exports an MP4: a film folder opened in the real editor page (headless Chrome), the
// Export dialog driven as a person drives it, and the dialog's own progress read while it runs.
//
//   node e2e/bench/motion-export.mjs <film folder>                 the whole film
//   node e2e/bench/motion-export.mjs <film folder> --seconds 40    stop after 40 s of exporting (the rate is what counts)
//   node e2e/bench/motion-export.mjs <film folder> --keep out.mp4  keep the file a finished export saved
//   node e2e/bench/motion-export.mjs <film folder> --label baseline --out results.json
//
// The film folder is an artifact folder (it has `db/`); it is copied, never written to. Build first (npm run build).
// E2E_HEADFUL=1 runs Chrome with a window.
import fs from 'node:fs';
import path from 'node:path';
import { launch } from '../lib/browser.mjs';
import { cli } from '../lib/cli.mjs';
import { install, removeTmp, tmpDir, typePath } from '../lib/target.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const film = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null;
if (!film || !fs.existsSync(path.join(film, 'db'))) {
  console.error('usage: node e2e/bench/motion-export.mjs <film folder with db/> [--seconds n] [--keep file.mp4] [--label name] [--out results.json]');
  process.exit(2);
}
const SECONDS = Number(opt('seconds', 0));
const KEEP = opt('keep', null);
const LABEL = opt('label', 'default');
const OUT = opt('out', null);
const PARAMS = opt('params', '');

const sleep = (ms) => new Promise((next) => setTimeout(next, ms));
const READY = `document.querySelector('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]')`;
const MP4 = `document.querySelector('[role="dialog"] button[aria-label="An MP4 video with its sound"]')`;
/** The dialog's words while it exports, e.g. "Frame 120 of 900". */
const DIALOG = `document.querySelector('[role="dialog"]')?.textContent ?? ''`;

const { dir } = install(typePath('motion'), 'motion');
const home = tmpDir('motion-export-bench-home');
const downloads = path.join(home, 'Downloads');
const run = cli(dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-export-bench-state'), OPEN_ARTIFACTS_USER: 'Bench' });
const root = path.join(tmpDir('motion-export-bench-film'), 'film');
for (const part of ['db', '_blobs']) if (fs.existsSync(path.join(film, part))) fs.cpSync(path.join(film, part), path.join(root, part), { recursive: true });

let browser;
const result = { label: LABEL, film: path.basename(film) };
try {
  const { url: publicUrl } = await run.json(['open', root, '--type', 'motion', '--json']);
  const url = new URL('index.html' + (PARAMS ? '?' + PARAMS : ''), publicUrl).href;
  browser = await launch();
  const loadBegan = Date.now();
  const page = await browser.load(url, { ready: READY, timeout: 120_000 });
  result.loadMs = Date.now() - loadBegan;

  await page.evaluate(`document.querySelector('button[aria-label="Export"]').click()`);
  if (!(await page.waitFor(`(() => { const dialog = document.querySelector('[role="dialog"]'); return dialog && !dialog.textContent.includes('Checking this browser'); })()`, 20_000)))
    throw new Error('the Export dialog did not open');
  if (!(await page.evaluate(`!!${MP4}`))) throw new Error('this browser cannot make an MP4');
  await page.evaluate(`${MP4}.click()`);
  await page.waitFor(`${MP4.slice(0, -2)}[aria-pressed="true"]')`, 10_000);
  result.options = String(await page.evaluate(DIALOG)).slice(0, 400);
  await page.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent.trim() === 'Export').click()`);

  const began = Date.now();
  const samples = [];
  let last = '';
  let saved = null;
  for (;;) {
    await sleep(1000);
    const elapsed = (Date.now() - began) / 1000;
    const text = String(await page.evaluate(DIALOG).catch(() => ''));
    const numbers = text.match(/([\d,]+)\s*(?:of|\/)\s*([\d,]+)/);
    const done = numbers ? Number(numbers[1].replace(/,/g, '')) : null;
    const total = numbers ? Number(numbers[2].replace(/,/g, '')) : null;
    if (text !== last) samples.push({ s: Number(elapsed.toFixed(1)), done, total, text: text.replace(/\s+/g, ' ').slice(0, 160) });
    last = text;
    if (fs.existsSync(downloads)) saved = fs.readdirSync(downloads).find((file) => file.endsWith('.mp4')) ?? null;
    if (saved) break;
    if (SECONDS > 0 && elapsed >= SECONDS) break;
    if (elapsed > 3600) throw new Error('no file after an hour');
  }
  result.exportSeconds = (Date.now() - began) / 1000;
  result.finished = saved !== null;
  // The rate between the first and the last sample that counted frames.
  const counted = samples.filter((sample) => sample.done !== null && sample.done > 0);
  // How long the export ran before the dialog counted its first frame (to the second the samples are taken at).
  result.firstFrameSeconds = counted[0]?.s ?? null;
  if (counted.length >= 2) {
    const first = counted[0];
    const end = counted[counted.length - 1];
    result.frames = { from: first.done, to: end.done, of: end.total, seconds: Number((end.s - first.s).toFixed(1)), fps: Number(((end.done - first.done) / (end.s - first.s)).toFixed(1)) };
  }
  result.samples = samples.length > 24 ? [...samples.slice(0, 8), ...samples.slice(-8)] : samples;
  if (saved) {
    const file = path.join(downloads, saved);
    let size = -1;
    for (let tries = 0; tries < 30; tries++) {
      const now = fs.statSync(file).size;
      if (now > 0 && now === size) break;
      size = now;
      await sleep(500);
    }
    result.bytes = size;
    if (KEEP) fs.copyFileSync(file, path.resolve(KEEP));
  }
  result.problems = page.problems.slice(0, 10);
} finally {
  await browser?.close();
  await run.run(['stop']).catch(() => {});
  removeTmp();
}
console.log(JSON.stringify(result, null, 1));
if (OUT) fs.writeFileSync(path.resolve(OUT), JSON.stringify(result, null, 1));
