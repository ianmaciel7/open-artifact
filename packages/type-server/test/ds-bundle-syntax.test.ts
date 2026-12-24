/**
 * A Design System's `components/bundle.js` that is not JavaScript (#70, T70-5): a build that broke or stopped
 * half-way leaves a bundle every preview and every consumer loads as nothing. `check` names it as an error, so the
 * last bundle that worked is kept rather than replaced; the bundle is parsed, never run.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundleSyntaxFindings } from '../src/ds-bundle-check.ts';
import { TYPES } from '../src/types.ts';

const header = '/* @ds-bundle: {"format":4,"namespace":"Acme","components":[{"name":"Button"}]} */\n';
const good = `${header}(function(){var R=window.React;window.Acme={Button:function(p){return R.createElement("button",null,p.children)}};})();\n`;

function system(bundle: string): Map<string, string> {
  const files = new Map(Object.entries(TYPES['design-system'].scaffold('Acme', '.')));
  const index = JSON.parse(files.get('design-system.json')!);
  index.namespace = 'Acme';
  files.set('design-system.json', JSON.stringify(index));
  files.set('components/bundle.js', bundle);
  return files;
}
const syntax = (files: Map<string, string>) => TYPES['design-system'].check(files).filter((x) => x.file === 'components/bundle.js' && /not valid JavaScript/.test(x.message));

test('a bundle cut off half-way is an error on components/bundle.js, with its line, and nothing runs', () => {
  const ran = (globalThis as { ranBundle?: boolean });
  delete ran.ranBundle;
  const files = system(`${header}globalThis.ranBundle = true;\n(function(){window.Acme={Button:function(p){return p`);
  const before = [...files];
  const found = syntax(files);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.level, 'error');
  assert.equal(found[0]!.line, 3);
  assert.match(found[0]!.message, /last bundle that passed check/);
  assert.equal(ran.ranBundle, undefined, 'the bundle is parsed, not run');
  assert.deepEqual([...files], before, 'check changes nothing');
});

test('a build that wrote its error output into the bundle is an error too', () => {
  assert.equal(syntax(system('✘ [ERROR] Could not resolve "react-aria"\n\n    src/Button.tsx:3:22:\n')).length, 1);
});

test('a bundle that parses, one that uses dynamic import(), and a module bundle (reported on its own) get no syntax error', () => {
  assert.deepEqual(syntax(system(good)), []);
  assert.deepEqual(syntax(system(`${good}window.later=function(){return import("./x.js")};\n`)), []);
  const module = TYPES['design-system'].check(system(`${header}export const Button = 1;\n`)).filter((x) => x.file === 'components/bundle.js');
  assert.ok(module.some((x) => /no import or export/.test(x.message)), 'the existing module error stays');
  assert.ok(!module.some((x) => /not valid JavaScript/.test(x.message)), 'not reported twice');
});

test('a minified module bundle (import or export not at a line start followed by a space) is the module error, reported once', () => {
  const minified = [
    'import{createElement as h}from"react";var B=1;export{B as Button};',
    'var a=1;export{a};',
    '(function(){})();export default 1;',
  ];
  for (const body of minified) {
    const found = TYPES['design-system'].check(system(`${header}${body}\n`)).filter((x) => x.file === 'components/bundle.js' && x.level === 'error');
    assert.equal(found.filter((x) => /no import or export/.test(x.message)).length, 1, `${body}: one module error`);
    assert.equal(found.filter((x) => /not valid JavaScript/.test(x.message)).length, 0, `${body}: not a syntax error too`);
  }
  // Line-start module syntax is reported by the Design System check itself, still once.
  const lineStart = TYPES['design-system'].check(system(`${header}import x from "y";\nexport default x;\n`)).filter((x) => /no import or export/.test(x.message));
  assert.equal(lineStart.length, 1);
});

test('a classic script with a dynamic import() alone on a line gets no bundle error at all', () => {
  for (const body of ['window.Acme={};\nimport ("./fixture.js");\n', 'window.Acme={};\nimport("./fixture.js");\n']) {
    const found = TYPES['design-system'].check(system(`${header}${body}`)).filter((x) => x.file === 'components/bundle.js' && x.level === 'error');
    assert.deepEqual(found, [], JSON.stringify(body));
  }
});

test('a parser failure that is not a syntax error is a warning that the bundle was not validated, not a pass', () => {
  const files = system(good);
  const parser = () => { throw new RangeError('Maximum call stack size exceeded'); };
  const found = bundleSyntaxFindings(files, [], parser);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.file, 'components/bundle.js');
  assert.equal(found[0]!.level, 'warning');
  assert.match(found[0]!.message, /could not be validated/);
  assert.match(found[0]!.message, /Maximum call stack size exceeded/);
  assert.deepEqual(bundleSyntaxFindings(files), [], 'the real parser passes the same bundle');
});
