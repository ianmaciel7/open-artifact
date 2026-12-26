import assert from 'node:assert/strict';
import { test } from 'node:test';
import { httpErrorBody, OpenArtifactsError } from '../src/errors.ts';

test('HTTP errors preserve explicit conflicts and withhold unexpected diagnostics', () => {
  const conflict = new OpenArtifactsError('conflict', 'Changed', { fix: 'Refresh', current: { revision: 2 } });
  assert.deepEqual(httpErrorBody(conflict), conflict.toJSON());
  for (const error of [new Error('private'), 'private', { code: 'EIO', message: 'private', current: 'private' }, null]) {
    assert.deepEqual(httpErrorBody(error), { code: 'error', message: 'internal error' });
  }
});
