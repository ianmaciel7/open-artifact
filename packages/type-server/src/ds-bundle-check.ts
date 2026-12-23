import { parse } from 'acorn';
import type { CheckFinding } from './types.ts';

const BUNDLE = 'components/bundle.js';
/** Larger than this is already an error of its own (the Design System check's cap); it is not parsed too. */
const MAX_PARSED_BYTES = 6 * 1024 * 1024;
/** acorn's refusal of top-level `import`/`export` in a script. */
const moduleSyntax = /sourceType: module/;
/** The Design System check's own module error (`checkDesignSystem`): it finds only `import`/`export` at a line start. */
const MODULE_MESSAGE = 'bundle.js must be one classic script: no import or export.';

/**
 * A Design System's `components/bundle.js` that does not parse as one classic script (#70): a build that broke, or
 * stopped half-way, wrote it, and every preview and consumer that loads it gets nothing. Parsed with acorn, never
 * run, so the answer is the same on a host without `vm`. A module bundle gets the Design System check's module error
 * exactly once: `reported` is what that check already said, and its line-start test misses minified module syntax
 * (`var a=1;export{a};`), which acorn finds, so the error is added here only when it is not already there.
 */
export function bundleSyntaxFindings(
  files: ReadonlyMap<string, string>,
  reported: readonly CheckFinding[] = [],
  parser: (source: string, options: { ecmaVersion: 'latest'; sourceType: 'script' }) => unknown = parse,
): CheckFinding[] {
  const bundle = files.get(BUNDLE);
  if (bundle === undefined || new TextEncoder().encode(bundle).length > MAX_PARSED_BYTES) return [];
  try {
    parser(bundle, { ecmaVersion: 'latest', sourceType: 'script' });
    return [];
  } catch (error) {
    // Not the parser's refusal of the source (a stack overflow on deep nesting, a parser bug): no answer either way,
    // which must not read as a pass.
    if (!(error instanceof SyntaxError)) {
      const reason = error instanceof Error ? error.message : String(error);
      return [{
        file: BUNDLE,
        level: 'warning',
        message: `bundle.js could not be validated (${reason}): check does not know whether it is one classic script that parses. Check that previews load its components.`,
      }];
    }
    const line = (error as SyntaxError & { loc?: { line?: unknown } }).loc?.line;
    if (moduleSyntax.test(error.message)) {
      if (reported.some((x) => x.file === BUNDLE && x.message === MODULE_MESSAGE)) return [];
      return [{ file: BUNDLE, level: 'error', message: MODULE_MESSAGE, ...(typeof line === 'number' ? { line } : {}) }];
    }
    // acorn ends its message with the position, "(line:column)": the line is reported on its own.
    const reason = error.message.replace(/\s*\(\d+:\d+\)$/, '');
    return [{
      file: BUNDLE,
      level: 'error',
      message: `bundle.js is not valid JavaScript (${reason}), so previews and consumers load none of its components: the build that wrote it failed or stopped. Keep the last bundle that passed check (build into a scratch folder and copy the result only once it builds), then build again.`,
      ...(typeof line === 'number' ? { line } : {}),
    }];
  }
}
