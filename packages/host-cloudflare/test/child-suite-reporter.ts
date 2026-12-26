/**
 * A second `--test-reporter` that `child-suite.ts` gives a test file's run (#321): one line on stderr when a test
 * starts and one when it finishes, nothing else (no name). The TAP reporter writes a test only once it has finished,
 * so a file stopped at its limit while a test was still running would look like one that only left something open.
 */
import type { TestEvent } from 'node:test/reporters';

/** What starts each line (`open-artifacts-test: started` / `finished`). */
export const TEST_MARK = 'open-artifacts-test:';

export default async function* report(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type !== 'test:dequeue' && event.type !== 'test:complete') continue;
    // The runner's own entry for the file (named by its path), not one of its tests.
    if (event.data.name === event.data.file) continue;
    yield `${TEST_MARK} ${event.type === 'test:dequeue' ? 'started' : 'finished'}\n`;
  }
}
