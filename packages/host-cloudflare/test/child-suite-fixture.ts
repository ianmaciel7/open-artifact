/**
 * A test file for `site.test.ts` (#321): its tests pass, and the second leaves an interval running, so its process
 * never exits by itself.
 */
import { test } from 'node:test';

test('passes', () => {});

test('passes and leaves an interval running', () => {
  setInterval(() => undefined, 1_000);
});
