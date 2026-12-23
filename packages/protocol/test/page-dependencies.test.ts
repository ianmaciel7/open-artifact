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
