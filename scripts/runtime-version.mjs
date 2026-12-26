/** Build-time check of a locally produced, trusted runtime bundle, before it is labelled or staged. */
import { execFileSync } from 'node:child_process';

export function assertBundledRuntimeVersion(bundle, expected, timeoutMs = 10_000) {
  let reported;
  try {
    // The CLI's --version command reports the bundled version and does not start a daemon.
    reported = execFileSync(process.execPath, [bundle, '--version'], { encoding: 'utf8', timeout: timeoutMs }).trim();
  } catch (error) {
    throw new Error(`could not verify bundled daemon version: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (reported !== expected) throw new Error(`bundled daemon reports ${reported}, the package is ${expected}: rebuild it.`);
}

export function assertRuntimePackageVersion(bundle, expected, declared) {
  if (declared !== expected) throw new Error(`skills/open-artifacts/vendor is ${declared}, the daemon sources are ${expected}: rebuild it.`);
  assertBundledRuntimeVersion(bundle, expected);
}
