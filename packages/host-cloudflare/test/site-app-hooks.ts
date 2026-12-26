/**
 * Loaded with `--import` by `site.test.ts`: points the host's app tests' `./app-fixture.ts` at
 * `site-app-fixture.ts` (the product Worker behind the same `TestApp`).
 *
 * In the process that runs a test file (the one `--test` starts, with `NODE_TEST_CONTEXT` set), it also says what is
 * still open when the file is still running after a while (`OPEN_REPORT_MS`, short of the parent's limit): one line on
 * stderr with the kinds of Node's active resources and how many of each, nothing else (`child-suite.ts`, #321). Its
 * timer never holds the process.
 */
import { registerHooks } from 'node:module';
import { OPEN_REPORT_ENV, OPEN_REPORT_MARK, OPEN_REPORT_MS, openResources } from './child-suite.ts';

const fixture = new URL('./site-app-fixture.ts', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './app-fixture.ts' && context.parentURL?.includes('/packages/host/test/app-')) return { url: fixture, shortCircuit: true };
    return next(specifier, context);
  },
});

if (process.env.NODE_TEST_CONTEXT) {
  const after = Number(process.env[OPEN_REPORT_ENV] ?? OPEN_REPORT_MS);
  if (Number.isFinite(after) && after > 0) setTimeout(() => process.stderr.write(`${OPEN_REPORT_MARK} ${openResources()}\n`), after).unref();
}
