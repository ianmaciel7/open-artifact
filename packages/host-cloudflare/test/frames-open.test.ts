/**
 * How `RoomFrames` opens a page artifact's core (`frames.ts` `#open`, #285): once the type is known, the frame's
 * client files and the agent's presence are asked for together, not one after the other, so a cold open waits for
 * the slower of the two rather than for both. An unknown type asks for neither; a failed presence is not a failure.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RoomFrames, type RoomFramesOptions } from '../src/frames.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A room whose type, client files and presence are the test's to answer; `calls` records what was asked, in order. */
function room(answers: { typeOf: () => Promise<unknown>; client: () => Promise<unknown>; presence: () => Promise<unknown> }) {
  const root = mkdtempSync(join(tmpdir(), 'oa-frames-open-'));
  const calls: string[] = [];
  const options = {
    id: 'art_x',
    root,
    pages: {
      artifact: async () => ({ title: 'Poll', type: 'page' }),
      types: {
        typeOf: async (type: string) => {
          calls.push(`typeOf:${type}`);
          return answers.typeOf();
        },
        client: async () => {
          calls.push('client');
          return answers.client();
        },
      },
    },
    typeApi: {
      presence: async (id: string) => {
        calls.push(`presence:${id}`);
        return answers.presence();
      },
    },
    log: () => undefined,
    idleCloseMs: 0,
    sseHeartbeatMs: 0,
    onIdle: () => undefined,
  } as unknown as RoomFramesOptions;
  return { frames: new RoomFrames(options), calls, done: () => rmSync(root, { recursive: true, force: true }) };
}

const turns = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a cold open asks for the client files and the presence together, once the type is known (#285)', async (t) => {
  const client = deferred<unknown>();
  const { frames, calls, done } = room({ typeOf: async () => ({ page: true, published: false }), client: () => client.promise, presence: () => new Promise(() => undefined) });
  t.after(done);
  const opening = frames.action('info', {});
  await turns();
  assert.deepEqual(calls, ['typeOf:page', 'client', 'presence:art_x'], 'presence is asked before the client files answer');
  client.reject(new Error('client files unavailable'));
  await assert.rejects(opening, /client files unavailable/);
});

test('an unknown type asks for neither the client files nor the presence', async (t) => {
  const { frames, calls, done } = room({ typeOf: async () => null, client: async () => assert.fail('no client'), presence: async () => assert.fail('no presence') });
  t.after(done);
  await assert.rejects(frames.action('info', {}), (error: { status?: number }) => error.status === 404);
  assert.deepEqual(calls, ['typeOf:page']);
});

test('a presence that fails does not fail the open, and a client that fails still does; the next open asks again', async (t) => {
  let tries = 0;
  const { frames, calls, done } = room({
    typeOf: async () => ({ page: true, published: false }),
    client: async () => {
      tries += 1;
      throw new Error(`client files unavailable ${tries}`);
    },
    presence: async () => {
      throw new Error('daemon away');
    },
  });
  t.after(done);
  await assert.rejects(frames.action('info', {}), /client files unavailable 1/);
  await assert.rejects(frames.action('info', {}), /client files unavailable 2/);
  assert.equal(calls.filter((call) => call === 'client').length, 2);
});
