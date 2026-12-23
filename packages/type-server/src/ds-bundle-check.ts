import { parse } from 'acorn';
import type { CheckFinding } from './types.ts';

const BUNDLE = 'components/bundle.js';
/** Larger than this is already an error of its own (the Design System check's cap); it is not parsed too. */
const MAX_PARSED_BYTES = 6 * 1024 * 1024;
/** acorn's refusal of top-level `import`/`export` in a script: the Design System check reports that on its own. */
const moduleSyntax = /sourceType: module/;

/**
 * A Design System's `components/bundle.js` that does not parse as one classic script (#70): a build that broke, or
 * stopped half-way, wrote it, and every preview and consumer that loads it gets nothing. Parsed with acorn, never
 * run, so the answer is the same on a host without `vm`.
 */
export function bundleSyntaxFindings(files: ReadonlyMap<string, string>): CheckFinding[] {
  const bundle = files.get(BUNDLE);
  if (bundle === undefined || new TextEncoder().encode(bundle).length > MAX_PARSED_BYTES) return [];
  try {
    parse(bundle, { ecmaVersion: 'latest', sourceType: 'script' });
    return [];
  } catch (error) {
    if (!(error instanceof SyntaxError) || moduleSyntax.test(error.message)) return [];
    const line = (error as SyntaxError & { loc?: { line?: unknown } }).loc?.line;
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
