/**
 * The no-build library lab (`test-artifacts/page/no-build-libs/`, #114): one page that tries third-party libraries a
 * page can use with no build, each from a copy kept in the repository (the owner's decision: local copies, no CDN).
 *
 * These checks keep the copies honest without a browser: the page loads nothing from other sites, every vendored file
 * is listed in `vendor/manifest.json` with the sha256 it has on disk, every vendored package carries its licence file
 * and names its exact version, licence, release date and source, and a library left out says why.
 *
 * Run: node --import ./scripts/test-env.mjs --test scripts/no-build-libs.test.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pageDependencies } from '../packages/protocol/src/page-dependencies.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAB = join(REPO, 'test-artifacts', 'page', 'no-build-libs');
const VENDOR = join(LAB, 'vendor');
const read = (name) => readFileSync(join(LAB, name), 'utf8');
const manifest = () => JSON.parse(read('vendor/manifest.json'));
/** Files of the vendor folder that are not third-party copies: its own notes. */
const OWN = new Set(['manifest.json', 'README.md', '.gitattributes']);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [relative(VENDOR, path).split(sep).join('/')];
  });
}

/** `<section data-demo="…">…</section>` blocks of the page, with their attributes. */
function demos(html) {
  const found = [];
  for (const match of html.matchAll(/<section\b([^>]*\bdata-demo="([^"]+)"[^>]*)>([\s\S]*?)<\/section>/g)) {
    const attr = (name) => match[1].match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
    found.push({ id: match[2], library: attr('data-library'), body: match[3] });
  }
  return found;
}

describe('no-build library lab', () => {
  it('is a page folder with its HTML, script, stylesheet and vendor manifest', () => {
    for (const name of ['index.html', 'libs.js', 'libs.css', 'vendor/manifest.json', 'vendor/README.md']) {
      assert.ok(existsSync(join(LAB, name)), `${name} is missing`);
    }
    assert.match(read('index.html'), /<script type="module" src="\.\/libs\.js"><\/script>/);
  });

  it('loads nothing from other sites: every script is its own or a vendored copy listed in the manifest', () => {
    const html = read('index.html');
    assert.deepEqual(pageDependencies(html), []);
    assert.doesNotMatch(html, /\b(?:src|href)=["']?(?:https?:)?\/\/(?![^"']*(?:d3js\.org|motion\.dev|github\.com|gsap\.com|npmjs\.com|developer\.mozilla\.org))/, 'an address on another site that is not a documentation link');
    const listed = new Set(manifest().packages.flatMap((pkg) => pkg.files.map((file) => `./vendor/${file.path}`)));
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
    assert.ok(scripts.length >= 2, 'the page loads no library');
    for (const src of scripts) assert.ok(src === './libs.js' || listed.has(src), `${src} is neither the lab's script nor a listed copy`);
    for (const name of ['libs.js', 'libs.css']) {
      const text = read(name);
      assert.doesNotMatch(text, /(?:import\s*\(|fetch\s*\(|importScripts|@import|url\(\s*['"]?(?:https?:)?\/\/)/, `${name} loads something`);
      assert.doesNotMatch(text, /\bfrom\s*['"](?:https?:)?\/\//, `${name} imports from another site`);
    }
  });

  it('runs no code from text in its own script and has no inline handlers', () => {
    assert.doesNotMatch(read('libs.js'), /\beval\s*\(|new\s+Function\s*\(|set(?:Timeout|Interval)\s*\(\s*['"`]/);
    assert.doesNotMatch(read('index.html'), /\son[a-z]+\s*=/i);
  });

  it('lists every vendored file with the sha256 it has on disk, and nothing unlisted', () => {
    const { packages } = manifest();
    const listed = packages.flatMap((pkg) => pkg.files.map((file) => file.path)).sort();
    const onDisk = walk(VENDOR).filter((path) => !OWN.has(path)).sort();
    assert.deepEqual(onDisk, listed);
    for (const pkg of packages) {
      for (const file of pkg.files) {
        const hash = createHash('sha256').update(readFileSync(join(VENDOR, file.path))).digest('hex');
        assert.equal(hash, file.sha256, `${file.path}: sha256 differs from the manifest`);
      }
    }
  });

  it('gives each vendored package its licence file, exact version, licence, release date and source', () => {
    const { packages } = manifest();
    assert.ok(packages.length >= 1);
    for (const pkg of packages) {
      assert.match(pkg.name, /^[a-z0-9@/._-]+$/);
      assert.match(pkg.version, /^\d+\.\d+\.\d+$/, `${pkg.name}: not an exact version`);
      assert.ok(pkg.license, `${pkg.name}: no licence`);
      assert.match(pkg.released, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/, `${pkg.name}: no release date`);
      assert.equal(pkg.source, `https://registry.npmjs.org/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`);
      assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/, `${pkg.name}: no tarball integrity`);
      assert.match(pkg.homepage, /^https:\/\//);
      const folder = `${pkg.name}@${pkg.version}/`;
      for (const file of pkg.files) assert.ok(file.path.startsWith(folder), `${file.path} is outside ${folder}`);
      const licence = pkg.files.find((file) => file.path === `${folder}${pkg.licenseFile.split('/').pop()}`);
      assert.ok(licence && pkg.licenseFile === licence.path, `${pkg.name}: its licence file is not one of its files`);
      assert.ok(readFileSync(join(VENDOR, licence.path), 'utf8').trim().length > 100, `${pkg.name}: empty licence file`);
      assert.match(read('vendor/README.md'), new RegExp(`\\b${pkg.name}@${pkg.version.replaceAll('.', '\\.')}\\b`), `${pkg.name} is not in vendor/README.md`);
    }
  });

  it('says why a library was left out, and keeps no copy of it', () => {
    for (const lib of manifest().notVendored ?? []) {
      assert.ok(lib.reason && lib.reason.length > 40, `${lib.name}: no reason`);
      assert.match(lib.licenseUrl, /^https:\/\//);
      assert.ok(!readdirSync(VENDOR).some((name) => name.startsWith(`${lib.name}@`)), `${lib.name} is left out but has a copy`);
    }
  });

  it('has one demo per vendored library, each with a result left for the browser, and one runner per demo', () => {
    const { packages } = manifest();
    const list = demos(read('index.html'));
    assert.deepEqual(list.map((demo) => demo.library).sort(), packages.map((lib) => lib.name).sort());
    for (const demo of list) {
      assert.match(demo.body, /<output data-status>NOT RUN<\/output>/, `${demo.id}: its result is not left to the browser`);
      assert.match(demo.body, /<button type="button" data-run>/, `${demo.id}: cannot be run again`);
    }
    assert.match(read('index.html'), /<tbody data-matrix><\/tbody>/);
    const inScript = [...read('libs.js').matchAll(/^\s*demo\('([a-z0-9-]+)'/gm)].map((match) => match[1]).sort();
    assert.deepEqual(inScript, list.map((demo) => demo.id).sort());
  });

  it('keeps Motion (MIT) in place of GSAP, by the owner\'s choice, and animates with it from the local copy', () => {
    const { packages, notVendored = [] } = manifest();
    const motion = packages.find((pkg) => pkg.name === 'motion');
    assert.ok(motion, 'motion is not vendored');
    assert.equal(motion.license, 'MIT');
    assert.equal(motion.licenseFile, `motion@${motion.version}/LICENSE.md`);
    assert.match(readFileSync(join(VENDOR, motion.licenseFile), 'utf8'), /^The MIT License \(MIT\)/);
    assert.equal(motion.repository, 'https://github.com/motiondivision/motion');
    assert.match(motion.loading, /globalThis\.Motion/);
    const script = `./vendor/motion@${motion.version}/motion.js`;
    assert.ok(motion.files.some((file) => `./vendor/${file.path}` === script), `${script} is not one of its files`);
    assert.match(read('index.html'), new RegExp(`<script src="${script.replaceAll('.', '\\.')}"></script>`));
    const gsap = notVendored.find((lib) => lib.name === 'gsap');
    assert.ok(gsap, 'gsap no longer says why it is left out');
    assert.equal(gsap.replacedBy, 'motion');
    assert.match(gsap.reason, /owner/);
    const html = read('index.html');
    assert.ok(!demos(html).some((demo) => demo.library === 'gsap'), 'the GSAP demo is still on the page');
    const js = read('libs.js');
    assert.doesNotMatch(js, /globalThis\.gsap/);
    assert.match(js, /globalThis\.Motion/);
    assert.match(js, /\banimate\(/);
    assert.match(js, /reducedMotion\.matches \? 0 :/);
    assert.match(read('vendor/README.md'), /Motion replaces GSAP/);
  });

  it('honours reduced motion and both colour schemes', () => {
    assert.match(read('libs.css'), /prefers-reduced-motion:\s*reduce/);
    assert.match(read('libs.css'), /color-scheme:\s*light dark/);
    assert.match(read('libs.js'), /prefers-reduced-motion: reduce/);
  });

  it('is listed in the test artifacts README and the vendored copies in NOTICE', () => {
    assert.match(readFileSync(join(REPO, 'test-artifacts', 'README.md'), 'utf8'), /\| `page\/no-build-libs` \|/);
    const notice = readFileSync(join(REPO, 'NOTICE'), 'utf8');
    for (const pkg of manifest().packages) assert.ok(notice.includes(`${pkg.name} ${pkg.version}`), `${pkg.name} is not in NOTICE`);
  });
});
