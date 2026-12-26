// Native Node 24 reporter: one root file completion, including child startup.
// No test names, output, absolute paths, credentials or external storage.
import { relative, isAbsolute, sep } from 'node:path';

export function fileTiming(event, cwd = process.cwd()) {
  if (event.type !== 'test:complete') return null;
  const { file, entryFile, nesting, details } = event.data;
  if (entryFile || nesting !== 0 || typeof file !== 'string' || !isAbsolute(file) || details?.passed !== true) return null;
  const path = relative(cwd, file).split(sep).join('/');
  const ms = Math.ceil(details.duration_ms);
  if (!/^(packages|plugins|examples|scripts|deploy)\/[A-Za-z0-9_./-]+\.test\.(?:ts|mjs)$/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(ms) || ms < 1 || ms > 1_800_000) return null;
  return { path, ms };
}

export default async function* timingReporter(source) {
  for await (const event of source) {
    const row = fileTiming(event);
    if (row) yield 'OA_TEST_TIMING ' + JSON.stringify(row) + '\n';
  }
}
