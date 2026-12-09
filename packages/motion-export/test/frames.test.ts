import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playSeconds } from '@openartifactsai/motion-core';
import { FrameRenderError } from '../src/errors.ts';
import { FRAMES_AHEAD, afterFrames, renderExportFrames } from '../src/frames.ts';
import { failedProblem, heldProblem } from '../src/problems.ts';
import type { ExportFrame } from '../src/types.ts';

const page = { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as Document;
const fakeBitmap = (): ImageBitmap => ({ close: () => undefined }) as unknown as ImageBitmap;
const plan = { width: 4, height: 4, fps: 10, frames: 5 };

test('held frames are counted, with the first and the last, and the export goes on', async () => {
  const frame: ExportFrame = (t) => (t === 0.2 || t === 0.3 ? Promise.reject(new FrameRenderError('no ' + t, t)) : Promise.resolve(fakeBitmap()));
  const drawn: Array<boolean> = [];
  const held = await renderExportFrames({
    plan,
    frame,
    scale: 1,
    page,
    stalls: 0,
    draw: (bitmap) => drawn.push(bitmap !== null),
    commit: () => undefined,
  });
  assert.deepEqual(drawn, [true, true, false, false, true]);
  assert.equal(held.count, 2);
  assert.equal(held.total, 5);
  assert.deepEqual(held.first, { t: 0.2, message: 'no 0.2' });
  assert.equal(held.last, 0.3);
  const problem = heldProblem(held, true);
  assert.deepEqual(problem, { kind: 'held', count: 2, total: 5, first: { t: 0.2, message: 'no 0.2' }, last: 0.3, saved: true });
});

test('every frame held stops the export', async () => {
  const frame: ExportFrame = (t) => Promise.reject(new FrameRenderError('broken', t));
  await assert.rejects(
    renderExportFrames({ plan, frame, scale: 1, page, stalls: 0, draw: () => undefined, commit: () => undefined }),
    (error: unknown) => error instanceof FrameRenderError && !error.hold && /No frame could be rendered/.test(error.message),
  );
});

test('a frame that cannot be held stops the export, and is the film’s problem', async () => {
  const frame: ExportFrame = (t) => (t > 0 ? Promise.reject(new FrameRenderError('scene threw', t, false)) : Promise.resolve(fakeBitmap()));
  const error = await renderExportFrames({ plan, frame, scale: 1, page, stalls: 0, draw: () => undefined, commit: () => undefined }).then(
    () => null,
    (reason: unknown) => reason,
  );
  assert.deepEqual(failedProblem(error), { kind: 'failed', t: 0.1, message: 'scene threw' });
});

test('an export with no held frame has no problem; other failures are not the film’s', () => {
  assert.equal(heldProblem({ count: 0, total: 5 }, true), null);
  assert.equal(failedProblem(new Error('encoder')), null);
});

test('a held frame’s message is cut for the agent', () => {
  const problem = heldProblem({ count: 1, total: 1, first: { t: playSeconds(0), message: 'x'.repeat(5000) } }, false);
  assert.ok(problem !== null && problem.kind === 'held' && problem.first !== undefined && problem.first.message.length < 5000);
});

/** A frame request the test settles by hand. */
interface Ask {
  t: number;
  resolve(bitmap: ImageBitmap): void;
  reject(error: unknown): void;
}

/** Frames asked for and settled by hand, and the bitmaps closed. */
function handFrames(): { frame: ExportFrame; asks: Ask[]; bitmap: (name: string) => ImageBitmap; closed: string[] } {
  const asks: Ask[] = [];
  const closed: string[] = [];
  const frame: ExportFrame = (t) =>
    new Promise<ImageBitmap>((resolve, reject) => {
      asks.push({ t, resolve, reject });
    });
  const bitmap = (name: string): ImageBitmap => ({ close: () => void closed.push(name) }) as unknown as ImageBitmap;
  return { frame, asks, bitmap, closed };
}

const turns = async (count = 10): Promise<void> => {
  for (let i = 0; i < count; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

test('two frames are in flight at most, asked in order, and drawn and handed on in order', async () => {
  const { frame, asks, bitmap } = handFrames();
  const order: string[] = [];
  let settled = 0;
  const settle = (index: number): void => {
    asks[index]?.resolve(bitmap(String(index)));
    settled++;
  };
  const run = renderExportFrames({
    plan,
    frame,
    scale: 1,
    page,
    stalls: 0,
    draw: (_bitmap, index) => order.push('draw ' + index),
    commit: async (index) => {
      order.push('commit ' + index);
      await turns(2);
      order.push('committed ' + index);
    },
  });
  await turns();
  assert.equal(asks.length, FRAMES_AHEAD);
  // The second comes first: nothing is drawn before the first.
  settle(1);
  await turns();
  assert.equal(asks.length, 2);
  assert.deepEqual(order, []);
  settle(0);
  await turns(20);
  assert.ok(asks.length - settled <= FRAMES_AHEAD);
  for (let index = 2; index < plan.frames; index++) {
    settle(index);
    await turns(20);
    assert.ok(asks.length - settled <= FRAMES_AHEAD);
  }
  await run;
  assert.deepEqual(
    asks.map((ask) => ask.t),
    [0, 0.1, 0.2, 0.3, 0.4],
  );
  assert.deepEqual(
    order,
    [0, 1, 2, 3, 4].flatMap((index) => ['draw ' + index, 'commit ' + index, 'committed ' + index]),
  );
});

test('a frame that stops the export lets the bitmaps still on their way go when they come', async () => {
  const { frame, asks, bitmap, closed } = handFrames();
  const run = renderExportFrames({ plan, frame, scale: 1, page, stalls: 0, draw: () => undefined, commit: () => undefined });
  const stopped = run.then(
    () => null,
    (error: unknown) => error,
  );
  await turns();
  asks[0]?.reject(new FrameRenderError('scene threw', playSeconds(0), false));
  assert.ok((await stopped) instanceof FrameRenderError);
  asks[1]?.resolve(bitmap('late'));
  await turns();
  assert.deepEqual(closed, ['late']);
});

test('cancelling lets every frame still on its way go when it comes', async () => {
  const { frame, asks, bitmap, closed } = handFrames();
  const controller = new AbortController();
  const run = renderExportFrames({ plan, frame, scale: 1, page, stalls: 0, signal: controller.signal, draw: () => undefined, commit: () => undefined });
  await turns();
  controller.abort();
  await assert.rejects(run, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
  asks[1]?.resolve(bitmap('second'));
  asks[0]?.resolve(bitmap('first'));
  await turns();
  assert.deepEqual(closed.sort(), ['first', 'second']);
});

test('a frame asked ahead is not counted as waited for while the one before it was', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { frame, asks, bitmap } = handFrames();
  const run = renderExportFrames({ plan: { ...plan, frames: 4 }, frame, scale: 1, page, stalls: 0, draw: () => undefined, commit: () => undefined });
  await turns();
  now = 1;
  asks[0]?.resolve(bitmap('0'));
  await turns();
  // The stage draws one frame at a time: each held frame keeps the export waiting 9 s, 18 s in all, under the 20 s it gives up at.
  now = 9_001;
  asks[1]?.reject(new FrameRenderError('slow', playSeconds(0.1)));
  await turns();
  now = 18_001;
  asks[2]?.reject(new FrameRenderError('slow', playSeconds(0.2)));
  await turns();
  asks[3]?.resolve(bitmap('3'));
  const held = await run;
  assert.equal(held.count, 2);
});

test('work done alongside the frames that fails stops them with its error', async () => {
  const { frame, asks, bitmap, closed } = handFrames();
  let fail: (error: Error) => void = () => undefined;
  const sound = new Promise<AudioBuffer>((_resolve, reject) => {
    fail = reject;
  });
  const broken = new Error('the sound could not be rendered');
  const run = renderExportFrames({ plan, frame, scale: 1, page, stalls: 0, alongside: sound, draw: () => undefined, commit: () => undefined });
  await turns();
  asks[0]?.resolve(bitmap('0'));
  await turns();
  fail(broken);
  await assert.rejects(run, (error: unknown) => error === broken);
  assert.ok(asks.length < plan.frames);
  for (const ask of asks.slice(1)) ask.resolve(bitmap('late'));
  await turns();
  assert.ok(closed.filter((name) => name === 'late').length === asks.length - 1);
});

test('the sound made alongside is waited for after the frames, said only while it is still on its way', async () => {
  const phases: string[] = [];
  let give: (value: string) => void = () => undefined;
  const made = new Promise<string>((resolve) => {
    give = resolve;
  });
  const later = afterFrames(made, 5, (progress) => phases.push(progress.phase + ' ' + progress.done));
  const waited = later();
  give('sound');
  assert.equal(await waited, 'sound');
  assert.deepEqual(phases, ['audio 5']);
  assert.equal(await later(), 'sound');
  assert.deepEqual(phases, ['audio 5'], 'a sound already rendered is not said again');

  const controller = new AbortController();
  const never = afterFrames(new Promise<string>(() => undefined), 5, undefined, controller.signal)();
  controller.abort();
  await assert.rejects(never, (error: unknown) => error instanceof DOMException && error.name === 'AbortError');
});

test('the export stops when it is cancelled', async () => {
  const controller = new AbortController();
  const frame: ExportFrame = () => Promise.resolve(fakeBitmap());
  await assert.rejects(
    renderExportFrames({
      plan,
      frame,
      scale: 1,
      page,
      stalls: 0,
      signal: controller.signal,
      draw: () => undefined,
      commit: (index) => {
        if (index === 1) controller.abort();
      },
    }),
    (error: unknown) => error instanceof DOMException && error.name === 'AbortError',
  );
});
