import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { filmSeconds, playSeconds } from '@openartifactsai/motion-core';
import type { HostToStage, StageFilm, StageMeta, StageToHost } from '@openartifactsai/motion-stage';
import { StageFrameError } from '../src/engine/frame-errors.ts';
import { STAGE_FRAME_TIMEOUT_MS, StageController } from '../src/engine/stage-controller.ts';

/*
 * An export asks for a frame while the one before it is still being drawn, and the stage draws its pulls in turn: the
 * time a pull has to answer counts from when the pull before it was settled, not from when it was asked.
 */

const FILM: StageFilm = {
  script: 'window.CUT = { duration: 1, render() {} };',
  modules: [],
  assets: [],
  faces: null,
  narration: null,
  clippedTextWaitMs: 0,
  mode: 'final',
};
const META = {
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 1,
  filmDuration: 1,
  chapters: [],
  scenes: null,
  background: ['rgb(255, 255, 255)', 'none'],
  parts: [{ key: null, label: 'Film', own: 'Film', a0: 0, nat: 1, p0: 0, dur: 1 }],
} as unknown as StageMeta;
const READY: StageToHost = { type: 'ready', meta: META, score: null, narration: null, loadMs: 1 };

/** A frame as the controller makes one, holding the far end of its port: what its stage hears, and a way to answer. */
class FakeFrame {
  className = '';
  title = '';
  srcdoc = '';
  referrerPolicy = '';
  dataset: Record<string, string> = {};
  readonly heard: HostToStage[] = [];
  #loaded: (() => void) | null = null;
  #port: MessagePort | null = null;
  readonly contentWindow = {
    postMessage: (_data: unknown, _origin: string, transfer: MessagePort[]): void => {
      const port = transfer[0] ?? null;
      this.#port = port;
      if (port !== null) port.onmessage = (event: MessageEvent) => this.heard.push(event.data as HostToStage);
    },
  };
  setAttribute(): void {}
  addEventListener(type: string, listener: () => void): void {
    if (type === 'load') this.#loaded = listener;
  }
  remove(): void {
    this.#port?.close();
  }
  load(): void {
    this.#loaded?.();
  }
  say(message: StageToHost): void {
    this.#port?.postMessage(message);
  }
}

/** Waits on the event loop itself: the clock the pulls run on is stopped. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 5000 && !done(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(done(), 'it did not happen in time');
}

type Outcome = { frame?: unknown; error?: unknown };

const watch = (pull: Promise<unknown>): Outcome => {
  const outcome: Outcome = {};
  pull.then(
    (frame) => {
      outcome.frame = frame;
    },
    (error: unknown) => {
      outcome.error = error;
    },
  );
  return outcome;
};

const settled = (outcome: Outcome): boolean => 'frame' in outcome || 'error' in outcome;

const pullSeqs = (frame: FakeFrame): number[] => frame.heard.flatMap((message) => (message.type === 'frame' ? [message.seq] : []));

test('a pull asked behind another has its whole time from when that one is settled', async () => {
  const frames: FakeFrame[] = [];
  const before = Reflect.get(globalThis, 'document');
  Reflect.set(globalThis, 'document', { createElement: () => new FakeFrame() });
  const controller = new StageController({ runtime: '', title: 'Film', origin: 'opaque', events: {} });
  controller.attach({ appendChild: (frame: FakeFrame) => frames.push(frame) } as unknown as HTMLElement);
  try {
    controller.load(FILM);
    const stage = frames[0]!;
    stage.load();
    await until(() => stage.heard.length > 0);
    stage.say(READY);
    await until(() => controller.live);
    mock.timers.enable({ apis: ['setTimeout'] });
    const first = watch(controller.pullFrame({ t: playSeconds(0), scale: 1 }));
    const second = watch(controller.pullFrame({ t: playSeconds(0.5), scale: 1 }));
    await until(() => pullSeqs(stage).length === 2);
    const firstSeq = pullSeqs(stage)[0]!;
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS - 1000);
    stage.say({ type: 'frame', seq: firstSeq, t: filmSeconds(0), svg: '<svg/>', pw: 1, ph: 1, ms: 1 });
    await until(() => settled(first));
    assert.ok('frame' in first);
    // Later than the second pull's own time since it was asked, yet within its time since the first came.
    mock.timers.tick(STAGE_FRAME_TIMEOUT_MS - 1000);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled(second), false);
    mock.timers.tick(1000);
    await until(() => settled(second));
    assert.ok(second.error instanceof StageFrameError);
  } finally {
    mock.timers.reset();
    controller.dispose();
    Reflect.set(globalThis, 'document', before);
  }
});
