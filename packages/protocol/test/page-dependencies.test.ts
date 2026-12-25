/**
 * What a page's HTML loads from other sites (#114, no-build libraries): scripts, ES modules (import maps and inline
 * imports included) and stylesheets, each with its origin, whether its version is exact, and whether it carries an
 * integrity hash; and the notes an agent gets for them. A file beside the page is no dependency.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageDependencies, pageDependencyNotes } from '../src/page-dependencies.ts';

test('finds scripts, stylesheets, modulepreloads, import maps and inline module imports, and leaves local files out', () => {
  const html = `<!doctype html><html><head>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@picocss/pico@2.0.6/css/pico.min.css" integrity="sha384-abc" crossorigin="anonymous">
    <link rel="stylesheet" href="styles/app.css">
    <link rel="icon" href="https://example.com/favicon.ico">
    <link rel=modulepreload href="https://esm.sh/lit@3">
    <script src="vendor/d3.v7.9.0.min.js"></script>
    <script defer src='https://unpkg.com/alpinejs'></script>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js"></script>
    <script type="importmap">{ "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js", "chart": "./vendor/chart.js", "motion": "https://cdn.jsdelivr.net/npm/motion@latest/+esm" } }</script>
    </head><body>
    <script type="module">
      import * as THREE from 'three';
      import { animate } from "https://cdn.jsdelivr.net/npm/motion@11.11/+esm";
      const lazy = await import('https://esm.sh/d3@7.9.0');
      import './local.js';
    </script>
    <script>const text = "import x from 'https://not-a-module.example/x.js'";</script>
  </body></html>`;
  assert.deepEqual(pageDependencies(html), [
    { url: 'https://cdn.jsdelivr.net/npm/@picocss/pico@2.0.6/css/pico.min.css', kind: 'stylesheet', origin: 'https://cdn.jsdelivr.net', version: 'exact', integrity: true },
    { url: 'https://esm.sh/lit@3', kind: 'module', origin: 'https://esm.sh', version: 'floating', integrity: false },
    { url: 'https://unpkg.com/alpinejs', kind: 'script', origin: 'https://unpkg.com', version: 'none', integrity: false },
    { url: 'https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js', kind: 'script', origin: 'https://cdnjs.cloudflare.com', version: 'exact', integrity: false },
    { url: 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js', kind: 'module', origin: 'https://cdn.jsdelivr.net', version: 'exact', integrity: false },
    { url: 'https://cdn.jsdelivr.net/npm/motion@latest/+esm', kind: 'module', origin: 'https://cdn.jsdelivr.net', version: 'floating', integrity: false },
    { url: 'https://cdn.jsdelivr.net/npm/motion@11.11/+esm', kind: 'module', origin: 'https://cdn.jsdelivr.net', version: 'floating', integrity: false },
    { url: 'https://esm.sh/d3@7.9.0', kind: 'module', origin: 'https://esm.sh', version: 'exact', integrity: false },
  ]);
});

test('a page that loads nothing from another site has no dependencies and no notes', () => {
  const html = '<!doctype html><title>Local</title><link rel="stylesheet" href="app.css"><script src="./vendor/alpine.3.14.1.min.js"></script><script type="module" src="/main.js"></script><script type="module">import "./x.js"</script>';
  assert.deepEqual(pageDependencies(html), []);
  assert.deepEqual(pageDependencyNotes('index.html', []), []);
  assert.deepEqual(pageDependencies('<script src="//cdn.example.com/lib@1.0.0/x.js"></script>').map((d) => d.origin), ['https://cdn.example.com'], 'a scheme-relative address is another site');
  assert.deepEqual(pageDependencies('<script src="http://cdn.example.com/x.js"></script><script src="data:text/javascript,1"></script>').map((d) => d.url), ['http://cdn.example.com/x.js']);
});

test('the notes say what may not load and which versions float, naming origins and files, not the page', () => {
  const notes = pageDependencyNotes('index.html', pageDependencies(
    '<script src="https://unpkg.com/alpinejs"></script><script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js"></script><script type="importmap">{"imports":{"m":"https://cdn.jsdelivr.net/npm/motion@latest/+esm"}}</script>',
  ));
  assert.equal(notes.length, 2);
  assert.match(notes[0]!, /^index\.html loads 3 file\(s\) from other sites \(https:\/\/unpkg\.com, https:\/\/cdnjs\.cloudflare\.com, https:\/\/cdn\.jsdelivr\.net\)/);
  assert.match(notes[0]!, /offline/);
  assert.match(notes[0]!, /OA_PAGE_CDN_ORIGINS/);
  assert.match(notes[0]!, /beside the page/);
  assert.match(notes[1]!, /no exact version: https:\/\/unpkg\.com\/alpinejs, https:\/\/cdn\.jsdelivr\.net\/npm\/motion@latest\/\+esm/);
  assert.doesNotMatch(notes[1]!, /gsap/);
  // Many addresses: a few are named and the rest counted.
  const many = Array.from({ length: 7 }, (_, i) => ({ url: `https://cdn.example.com/lib${i}`, kind: 'script' as const, origin: 'https://cdn.example.com', version: 'none' as const, integrity: false }));
  assert.match(pageDependencyNotes('page.html', many)[1]!, /lib0, .*lib4 and 2 more/);
});

test('an address is named by origin and path only: its query, fragment and userinfo never reach the notes', () => {
  const deps = pageDependencies(
    '<script src="https://user:pw@example.invalid/lib@1.0.0/lib.js?signature=FIXTURE-NOT-A-SECRET#frag"></script><link rel="stylesheet" href="https://cdn.example.com/a.css#x">',
  );
  assert.deepEqual(deps.map((d) => [d.url, d.origin, d.version]), [
    ['https://example.invalid/lib@1.0.0/lib.js?…', 'https://example.invalid', 'exact'],
    ['https://cdn.example.com/a.css?…', 'https://cdn.example.com', 'none'],
  ]);
  const notes = pageDependencyNotes('index.html', deps).join('\n');
  assert.doesNotMatch(notes, /signature|FIXTURE|user|pw@|frag/);
  // A very long path is cut, so a token carried in the path is not echoed whole either.
  const long = pageDependencies(`<script src="https://cdn.example.com/${'a'.repeat(200)}/x.js"></script>`)[0]!;
  assert.ok(long.url.length <= 'https://cdn.example.com'.length + 81, long.url);
  assert.match(long.url, /…$/);
});

test('inline re-exports, an external <base href> and entity-encoded attributes are read; comments in a module are not', () => {
  const module = pageDependencies(`<script type="module">
    export * from 'https://esm.sh/a@1.0.0';
    export { b } from "https://esm.sh/b@2.0.0";
    export * as c from 'https://esm.sh/c@3.0.0';
    // import x from 'https://esm.sh/commented-line@1.0.0';
    /* import y from "https://esm.sh/commented-block@1.0.0"; */
    import z from 'https://esm.sh/z@1.0.0'; // trailing comment
  </script>`).map((d) => d.url);
  assert.deepEqual(module, ['https://esm.sh/a@1.0.0', 'https://esm.sh/b@2.0.0', 'https://esm.sh/c@3.0.0', 'https://esm.sh/z@1.0.0']);

  const based = pageDependencies(
    '<base href="https://cdn.example.com/pkg@1.2.3/"><script src="lib.js"></script><link rel="stylesheet" href="/site.css"><script type="importmap">{"imports":{"m":"./m.js","bare":"three"}}</script><script type="module">import "./x.js"; import "three";</script><script src="data:text/javascript,1"></script>',
  ).map((d) => [d.url, d.version]);
  assert.deepEqual(based, [
    ['https://cdn.example.com/pkg@1.2.3/lib.js', 'exact'],
    ['https://cdn.example.com/site.css', 'none'],
    ['https://cdn.example.com/pkg@1.2.3/m.js', 'exact'],
    ['https://cdn.example.com/pkg@1.2.3/x.js', 'exact'],
  ]);
  assert.deepEqual(pageDependencies('<base href="./sub/"><script src="lib.js"></script>'), [], 'a base beside the page keeps relative files local');

  assert.deepEqual(pageDependencies('<script src="https&#58;//cdn.example.com/a&#x2F;b@1.0.0/x.js?a=1&amp;b=2"></script>').map((d) => [d.url, d.version]), [
    ['https://cdn.example.com/a/b@1.0.0/x.js?…', 'exact'],
  ]);
});

test("the version in a file name counts as exact only as Plotly's own CDN has it", () => {
  const version = (url: string): string => pageDependencies(`<script src="${url}"></script>`)[0]!.version;
  for (const file of ['plotly-4.1.1.min.js', 'plotly-4.1.1.js', 'plotly-basic-4.1.1.min.js', 'plotly-gl3d-4.1.1.js']) {
    assert.equal(version(`https://cdn.plot.ly/${file}`), 'exact', file);
  }
  for (const url of [
    'https://cdn.plot.ly/plotly-latest.min.js',
    'https://cdn.plot.ly/plotly-4.1.min.js',
    'https://cdn.plot.ly/plotly-4.min.js',
    'https://cdn.plot.ly/plotly.min.js',
    'https://cdn.plot.ly/other/plotly-4.1.1.min.js',
    'https://cdn.plot.ly.example.com/plotly-4.1.1.min.js',
    'https://cdn.example.com/plotly-4.1.1.min.js',
  ]) assert.notEqual(version(url), 'exact', url);
  const notes = pageDependencyNotes('index.html', pageDependencies('<script src="https://cdn.plot.ly/plotly-4.1.1.min.js"></script>'));
  assert.equal(notes.length, 1, 'no advice to pin what is pinned');
});

test('a file named latest floats even under an exact version directory', () => {
  assert.deepEqual(
    pageDependencies('<script src="https://cdn.example.com/lib/1.2.3/latest.js"></script><script src="https://cdn.example.com/lib/1.2.3/latest/x.js"></script><script src="https://cdn.example.com/lib/1.2.3/latest-notes.js"></script>').map((d) => d.version),
    ['floating', 'floating', 'exact'],
  );
});

test('on a site, the note names the CDNs the site allows and the origins it does not, and never says "this computer"', () => {
  const deps = pageDependencies('<script src="https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js"></script><script src="https://unpkg.com/alpinejs"></script>');
  const [blocked, floating] = pageDependencyNotes('index.html', deps, { cdnOrigins: ['https://cdn.jsdelivr.net'] });
  assert.match(blocked!, /^index\.html loads 2 file\(s\) from other sites \(https:\/\/cdn\.jsdelivr\.net, https:\/\/unpkg\.com\)\./);
  assert.match(blocked!, /OA_PAGE_CDN_ORIGINS: https:\/\/cdn\.jsdelivr\.net\)/);
  assert.match(blocked!, /OA_PAGE_NETWORK=https\): https:\/\/unpkg\.com is not among the CDNs/);
  assert.match(blocked!, /beside the page/);
  assert.doesNotMatch(blocked!, /this computer/);
  assert.match(floating!, /no exact version: https:\/\/unpkg\.com\/alpinejs/);
  // No CDN allowed at all.
  assert.match(pageDependencyNotes('index.html', deps, { cdnOrigins: [] })[0]!, /OA_PAGE_CDN_ORIGINS: none\).*https:\/\/cdn\.jsdelivr\.net, https:\/\/unpkg\.com are not among the CDNs/);
  // Every origin allowed: it says so, and what still does not load.
  const allowed = pageDependencyNotes('index.html', deps.slice(0, 1), { cdnOrigins: ['https://cdn.jsdelivr.net', 'https://unpkg.com'] });
  assert.equal(allowed.length, 1, 'an exact version: no second note');
  assert.match(allowed[0]!, /each from a CDN this site allows/);
  assert.match(allowed[0]!, /offline/);
  assert.deepEqual(pageDependencyNotes('index.html', [], { cdnOrigins: [] }), []);
  // The note this computer gets is unchanged.
  assert.match(pageDependencyNotes('index.html', deps)[0]!, /this computer loads them only while it is online/);
});

test('an http:// address outside the CDNs is said to stay unavailable on the site, not to load under OA_PAGE_NETWORK=https', () => {
  const deps = pageDependencies('<script src="http://other.example/x.js"></script><script src="https://unpkg.com/alpinejs@3.14.1"></script>');
  const [note] = pageDependencyNotes('index.html', deps, { cdnOrigins: ['https://cdn.jsdelivr.net'] });
  assert.match(note!, /https:\/\/unpkg\.com is not among the CDNs/);
  assert.match(note!, /http:\/\/other\.example is not HTTPS, so it stays unavailable on this site, whatever OA_PAGE_NETWORK says/);
  assert.doesNotMatch(note!, /http:\/\/other\.example(?:, [^ ]+)* (?:is|are) not among the CDNs/);
  // Only http: no HTTPS origin is said to be outside the CDNs.
  const [only] = pageDependencyNotes('index.html', pageDependencies('<script src="http://a.example/x.js"></script><link rel="stylesheet" href="http://b.example/y.css">'), { cdnOrigins: [] });
  assert.match(only!, /http:\/\/a\.example, http:\/\/b\.example are not HTTPS, so they stay unavailable on this site, whatever OA_PAGE_NETWORK says/);
  assert.doesNotMatch(only!, /not among the CDNs/);
});

test('the same results from the scanner on the forms the patterns took: tag case, unclosed tags and comments, import and export clauses', () => {
  const html = `<!-- <script src="https://commented.example/a.js"></script> -->
    <LINK REL=stylesheet HREF="https://a.example/s@1.0.0.css"><link rel="stylesheet" href="https://b.example/t.css"
    <script src="https://c.example/c@1.2.3.js"></script >
    <script type="module">
      import from 'https://d.example/from-clause.js';
      import{a}from"https://e.example/e.js";
      export * as ns from 'https://f.example/f.js';
      export { x, y } from 'https://g.example/g.js';
      export * from "https://h.example/h.js";
      import ( 'https://i.example/i.js' );
      importx from 'https://j.example/j.js';
      import 'https://k.example/k.js';
    </script>
    <base href="https://base.example/root/"><script src="lib/z.js"></script>
    <script src="https://never-closed.example/n.js">`;
  assert.deepEqual(pageDependencies(html).map((d) => d.url), [
    'https://a.example/s@1.0.0.css',
    // A `<link` with no `>` of its own runs to the next one, so the `<script>` after it is read as its attributes.
    'https://b.example/t.css',
    'https://d.example/from-clause.js',
    'https://e.example/e.js',
    'https://f.example/f.js',
    'https://g.example/g.js',
    'https://h.example/h.js',
    'https://i.example/i.js',
    'https://j.example/j.js',
    'https://k.example/k.js',
    'https://base.example/root/lib/z.js',
  ]);
  // An unclosed comment hides nothing; a `<link` with no `>` after it is no tag.
  assert.deepEqual(pageDependencies('<!-- <script src="https://x.example/x.js"></script>').map((d) => d.url), ['https://x.example/x.js']);
  assert.deepEqual(pageDependencies('<link rel="stylesheet" href="https://x.example/x.css"').map((d) => d.url), []);
});

// Hosted sites run this on every page a user publishes, in the request: a small page must not hold the server. Each of
// these took the patterns this replaced from about a second to tens of seconds; a linear scan takes milliseconds. The
// best of up to three runs is timed, so a busy test machine does not fail a scan that is fast.
for (const [name, html] of [
  ['an unfinished import followed by 4,000 spaces', `<script type="module">import${' '.repeat(4000)}</script>`],
  ['64 KB of repeated `import a `', `<script type="module">${'import a '.repeat(7282)}</script>`],
  ['64 KB of `import {` never closed', `<script type="module">${'import { a, '.repeat(5461)}</script>`],
  ['128 KB of unclosed `export {`', `<script type="module">${'export {'.repeat(16384)}</script>`],
  ['256 KB of unclosed `<link `', '<link '.repeat(43690)],
  ['256 KB of unclosed `<script `', '<script '.repeat(32768)],
  ['128 KB of `<script>` never closed', '<script>'.repeat(16384)],
  ['64 KB of unclosed `<!--`', '<!--'.repeat(16384)],
  ['128 KB of unclosed `<base `', '<base '.repeat(21845)],
] as const) {
  test(`reads ${name} in well under a second`, () => {
    const bound = 250;
    let best = Infinity;
    for (let run = 0; run < 3 && best >= bound; run++) {
      const start = performance.now();
      pageDependencies(html);
      const ms = performance.now() - start;
      best = Math.min(best, ms);
      if (ms > 4 * bound) break; // not a busy machine: the scan itself is slow
    }
    assert.ok(best < bound, `${Math.round(best)} ms`);
  });
}
