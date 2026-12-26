import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { test } from 'node:test';
import { HttpError, sendError } from '../src/http.ts';

test('HTTP errors distinguish explicit client feedback from unexpected failures', () => {
  let body: unknown;
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  Object.assign(response, { end(chunk: unknown) { body = chunk; } });
  sendError(response, new Error('private diagnostic'));
  assert.equal(response.statusCode, 500);
  assert.equal(body, JSON.stringify({ code: 'unavailable', message: 'internal error' }));

  const invalid = new ServerResponse(new IncomingMessage(new Socket()));
  Object.assign(invalid, { end(chunk: unknown) { body = chunk; } });
  sendError(invalid, new HttpError(400, 'invalid_argument', 'Expected JSON'));
  assert.equal(invalid.statusCode, 400);
  assert.equal(body, JSON.stringify({ code: 'invalid_argument', message: 'Expected JSON' }));
});
