/**
 * The Design System check's module error on `components/bundle.js` (#70): `import` or `export` at a line start makes
 * the bundle a module, which a classic `<script>` cannot load. A dynamic `import(...)` is an expression a classic
 * script may hold, even alone on a line, so it is not that error.
 */
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { checkDesignSystem, emptySystemIndex } from '../src/index.ts';

const header = '/* @ds-bundle: {"format":4,"namespace":"Acme","components":[{"name":"Button"}]} */\n';
const MODULE = 'bundle.js must be one classic script: no import or export.';

function moduleErrors(bundle: string): number {
  const index = { ...emptySystemIndex('Acme'), namespace: 'Acme' };
  const files = new Map([['design-system.json', JSON.stringify(index)], ['components/bundle.js', `${header}${bundle}`]]);
  return checkDesignSystem(files).filter((x) => x.file === 'components/bundle.js' && x.message === MODULE).length;
}

it('does not take a dynamic import() at a line start for module syntax', () => {
  for (const body of [
    'window.Acme={};\nimport ("./fixture.js");\n',
    'window.Acme={};\nimport("./fixture.js");\n',
    'window.Acme={};\n  import\t(\n"./fixture.js");\n',
    'window.Acme={};\nimport ("./a.js").then(function(m){window.Acme.m=m});\n',
  ]) assert.equal(moduleErrors(body), 0, JSON.stringify(body));
});

it('still names static import and export at a line start', () => {
  for (const body of [
    'import x from "y";\nwindow.Acme={};\n',
    'import "./side-effect.js";\nwindow.Acme={};\n',
    'import * as R from "react";\nwindow.Acme={};\n',
    'import {a} from "b";\nwindow.Acme={};\n',
    'window.Acme={};\nexport default 1;\n',
    '  export const Button = 1;\n',
  ]) assert.equal(moduleErrors(body), 1, JSON.stringify(body));
});
