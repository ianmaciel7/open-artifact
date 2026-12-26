/**
 * The no-build lab (`test-artifacts/page/no-build-lab/`, #114): one page that tries each native browser API a page can
 * use without a build or a library, and records PASS, FAIL or BLOCKED for each one from what the browser did.
 *
 * These checks keep the page honest without a browser: it loads nothing from other sites, it runs no code from text,
 * every demo says which API it uses and where it is documented, no result is written into the page by hand, and the
 * HTML and the script name the same demos.
 *
 * Run: node --import ./scripts/test-env.mjs --test scripts/no-build-lab.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pageDependencies } from '../packages/protocol/src/page-dependencies.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAB = join(REPO, 'test-artifacts', 'page', 'no-build-lab');
const read = (name) => readFileSync(join(LAB, name), 'utf8');

/** `<section data-demo="…">…</section>` blocks of the page, with their attributes. */
function demos(html) {
  const found = [];
  const pattern = /<section\b([^>]*\bdata-demo="([^"]+)"[^>]*)>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(pattern)) {
    const attr = (name) => match[1].match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    found.push({ id: match[2], api: attr('data-api'), body: match[3] });
  }
  return found;
}

describe('no-build lab page', () => {
  it('is a page folder with its HTML, script and stylesheet beside it', () => {
    for (const name of ['index.html', 'lab.js', 'lab.css']) assert.ok(existsSync(join(LAB, name)), `${name} is missing`);
    const html = read('index.html');
    assert.match(html, /<script type="module" src="\.\/lab\.js"><\/script>/);
    assert.match(html, /<link rel="stylesheet" href="\.\/lab\.css">/);
  });

  it('loads nothing from other sites', () => {
    assert.deepEqual(pageDependencies(read('index.html')), []);
    for (const name of readdirSync(LAB).filter((file) => /\.(js|css)$/.test(file))) {
      const text = read(name);
      assert.doesNotMatch(text, /(?:import\s*\(|fetch\s*\(|importScripts|@import|url\(\s*['"]?(?:https?:)?\/\/)/, `${name} loads something`);
      assert.doesNotMatch(text, /\bfrom\s*['"](?:https?:)?\/\//, `${name} imports from another site`);
    }
  });

  it('runs no code from text, so it works under a CSP without unsafe-eval', () => {
    const script = read('lab.js');
    assert.doesNotMatch(script, /\beval\s*\(|new\s+Function\s*\(|set(?:Timeout|Interval)\s*\(\s*['"`]/);
    assert.doesNotMatch(read('index.html'), /\son[a-z]+\s*=/i, 'inline event handlers');
  });

  it('gives every demo an API, a documentation link, a fallback and a result left for the browser to fill', () => {
    const list = demos(read('index.html'));
    assert.ok(list.length >= 10, `only ${list.length} demos`);
    assert.equal(new Set(list.map((demo) => demo.id)).size, list.length, 'two demos share an id');
    for (const demo of list) {
      assert.ok(demo.api, `${demo.id}: no data-api`);
      assert.match(demo.body, /<a href="https:\/\/(?:developer\.mozilla\.org|www\.w3\.org|html\.spec\.whatwg\.org|drafts\.csswg\.org)\//, `${demo.id}: no documentation link`);
      assert.match(demo.body, /data-fallback/, `${demo.id}: no fallback`);
      assert.match(demo.body, /<output data-status>NOT RUN<\/output>/, `${demo.id}: its result is not left to the browser`);
      assert.match(demo.body, /<button type="button" data-run>/, `${demo.id}: cannot be run again`);
    }
    const html = read('index.html');
    assert.equal((html.match(/<output data-status>/g) ?? []).length, list.length, 'a result outside a demo');
    assert.match(html, /<tbody data-matrix><\/tbody>/, 'the results table is not left empty for the browser');
  });

  it('has one runner in the script for each demo in the page, and no other', () => {
    const inPage = demos(read('index.html')).map((demo) => demo.id).sort();
    const inScript = [...read('lab.js').matchAll(/^\s*demo\('([a-z0-9-]+)'/gm)].map((match) => match[1]).sort();
    assert.deepEqual(inScript, inPage);
  });

  it('honours reduced motion and both colour schemes', () => {
    assert.match(read('lab.css'), /prefers-reduced-motion:\s*reduce/);
    assert.match(read('lab.css'), /color-scheme:\s*light dark/);
    assert.match(read('lab.js'), /prefers-reduced-motion: reduce/);
  });

  it('is listed in the test artifacts README', () => {
    assert.match(readFileSync(join(REPO, 'test-artifacts', 'README.md'), 'utf8'), /\| `page\/no-build-lab` \|/);
  });
});
