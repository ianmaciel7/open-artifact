/**
 * The frame client files a server sends from source (`localClientFile` in `src/frame/local.ts`: Node strips their
 * types and the browser runs what is left, nothing bundled). Such a file may import types only: an `import`
 * statement left after the types are gone names a package the browser cannot find, and in a classic script it is a
 * syntax error, so the script never runs.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

const CLIENT_DIR = join(import.meta.dirname, '..', 'src', 'frame', 'client');

/** The files `localClientFile` strips and sends as they are (`sample.ts` is joined with what it imports instead). */
const CLASSIC_SCRIPTS = ['runtime.ts', 'page.ts', 'review.ts', 'translate.ts', 'shell.ts', 'mcp.ts', 'mcp-shell.ts', 'dev-tasks.ts'];
/** The one a page imports as a module: it may export, and still imports nothing. */
const MODULES = ['imports.ts'];

const stripped = (name: string): string => stripTypeScriptTypes(readFileSync(join(CLIENT_DIR, name), 'utf8'), { mode: 'strip' });

describe('frame client files sent from source', () => {
  for (const name of [...CLASSIC_SCRIPTS, ...MODULES]) {
    it(`${name} imports types only`, () => {
      // A static import at the start of a line; `import(…)` and `import.meta` are not one.
      assert.doesNotMatch(stripped(name), /^[ \t]*import\s*(?:[\w${*]|['"])/m, `${name} must import types only`);
    });
  }
  for (const name of CLASSIC_SCRIPTS) {
    it(`${name} is a classic script once its types are stripped`, () => {
      // Compiled, not run: a classic script refuses `import` and `export` statements when it is parsed.
      assert.doesNotThrow(() => new vm.Script(stripped(name), { filename: name }));
    });
  }
});
