import assert from 'node:assert/strict';
import test from 'node:test';
import { pagePreviewEnabled } from '../src/services/page-preview.ts';

test('the experimental gate remains disabled when imported outside Vite/browser', () => {
  assert.equal(pagePreviewEnabled, false);
});
