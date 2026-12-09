import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playSeconds } from '@openartifactsai/motion-core';
import { createMovWriter } from '@openartifactsai/wasm-motion';
import type { MovSound, MovWriter } from '@openartifactsai/wasm-motion';
import { MovMemoryError } from '../src/errors.ts';
import type { ExportSurface } from '../src/gif/surface.ts';
import { encodeMov, isOutOfMemory } from '../src/mov/encode.ts';
import { createMovProbe, movSeconds } from '../src/mov/estimate.ts';
import { STEREO_PCM_BYTES_PER_SECOND, estimateMovHeaderBytes, planMovFrames, storesWholeFrames } from '../src/mov/plan.ts';
import type { MovPlan } from '../src/mov/plan.ts';
import type { ExportFrame } from '../src/types.ts';

const film = { title: 'Film', width: 1920, height: 1080, fps: 30, duration: playSeconds(10) };

test('a MOV plan takes the video heights and never a faster rate than the film', () => {
  assert.deepEqual(planMovFrames(film, { height: 720 }), { width: 1280, height: 720, fps: 30, frames: 300 });
  assert.deepEqual(planMovFrames(film, { height: 1080, fps: 60 }), { width: 1920, height: 1080, fps: 30, frames: 300 });
  assert.deepEqual(planMovFrames(film, { height: 999, fps: 15 }), { width: 1920, height: 1080, fps: 15, frames: 150 });
  assert.equal(planMovFrames({ ...film, duration: playSeconds(0) }, {}).frames, 1);
});

test('the atoms are counted per frame, and repeated frames are not stored whole', () => {
  assert.equal(estimateMovHeaderBytes(300), 300 * 16 + 16_384);
  assert.equal(storesWholeFrames(), false);
  assert.equal(storesWholeFrames({ keyEvery: 1, repeats: 'whole' }), true);
});

test('an estimate counts the busiest frame probed for each second, and the sound', () => {
  const plan = planMovFrames({ ...film, width: 32, height: 18 }, { height: 720 });
  const pictures = [new Uint8ClampedArray(32 * 18 * 4), new Uint8ClampedArray(32 * 18 * 4).map((_, index) => (index * 37) & 0xff)];
  let painted = 0;
  const surface: ExportSurface = { paint: () => void painted++, pixels: () => pictures[(painted - 1) % 2]! };
  const probe = createMovProbe(plan, film.duration, surface);
  const bitmap = {} as ImageBitmap;
  probe.add(bitmap);
  probe.add(bitmap);
  const silent = probe.measure(false);
  const loud = probe.measure(true);
  probe.dispose();
  assert.ok(silent.bytesPerSecond > 30 * 32 * 18 * 4 * 0.5, 'noise hardly compresses');
  assert.equal(silent.bytes, Math.round(estimateMovHeaderBytes(plan.frames) + silent.bytesPerSecond * 10));
  assert.equal(loud.bytes - silent.bytes, 10 * STEREO_PCM_BYTES_PER_SECOND);
  // The sound is rendered while the frames are drawn: only the longer of the two counts.
  assert.equal(movSeconds(300, 20, 5, 10, true), Math.round((300 * 25) / 1000 + 1));
  assert.equal(movSeconds(30, 20, 5, 10, true), Math.round(2500 / 1000 + 1));
});

const shown: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = { hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined };
const page = shown as Document;
const bitmap = (): ImageBitmap => ({ close: () => undefined }) as ImageBitmap;
const tiny: MovPlan = { width: 4, height: 4, fps: 10, frames: 6 };
const clear = (): ExportSurface => ({ paint: () => undefined, pixels: () => new Uint8ClampedArray(4 * 4 * 4) });
const frame: ExportFrame = () => Promise.resolve(bitmap());

/** The real writer, telling the export each frame took `claimed` bytes; and whether it was let go. */
function claiming(claimed: number, fail?: { add?: Error; finish?: Error }): { make: typeof createMovWriter; disposed: () => boolean } {
  let disposed = false;
  const make: typeof createMovWriter = (options) => {
    const real = createMovWriter(options);
    let added = 0;
    const writer: MovWriter = {
      add: (pixels) => {
        if (fail?.add !== undefined && added === 3) throw fail.add;
        real.add(pixels);
        added++;
        return claimed;
      },
      get byteLength() {
        return added * claimed;
      },
      finish: (sound) => {
        if (fail?.finish !== undefined) throw fail.finish;
        return real.finish(sound);
      },
      dispose: () => {
        disposed = true;
        real.dispose();
      },
    };
    return writer;
  };
  return { make, disposed: () => disposed };
}

test('a MOV is made however big its frames come to', async () => {
  const writer = claiming(16 * 1_048_576);
  const made = await encodeMov({ plan: tiny, frame, audio: null, supersample: false, surface: clear, page, writer: writer.make });
  assert.equal(made.held.count, 0);
  assert.equal(new TextDecoder().decode(new Uint8Array(await made.blob.slice(4, 8).arrayBuffer())), 'ftyp');
  assert.equal(made.blob.type, 'video/quicktime');
  assert.ok(writer.disposed());
});

test('a MOV the browser has no memory for stops with a plain reason, and lets its frames go', async () => {
  const outOfMemory = new RangeError('Array buffer allocation failed');
  const adding = claiming(1, { add: outOfMemory });
  const stopped = await encodeMov({ plan: tiny, frame, audio: null, supersample: false, surface: clear, page, writer: adding.make }).then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(stopped instanceof MovMemoryError);
  assert.equal(stopped.message, 'This browser couldn’t hold a MOV this large, so the export stopped.');
  assert.equal(stopped.cause, outOfMemory);
  assert.ok(adding.disposed());

  const finishing = claiming(1, { finish: new RangeError('Invalid typed array length') });
  await assert.rejects(encodeMov({ plan: tiny, frame, audio: null, supersample: false, surface: clear, page, writer: finishing.make }), MovMemoryError);
  assert.ok(finishing.disposed());

  const broken = claiming(1, { add: new TypeError('not a frame') });
  await assert.rejects(encodeMov({ plan: tiny, frame, audio: null, supersample: false, surface: clear, page, writer: broken.make }), TypeError);
});

test('a file the browser could not keep counts as out of memory', async () => {
  const unreadable = new DOMException('The file could not be read.', 'NotReadableError');
  assert.equal(isOutOfMemory(unreadable), true);
  assert.equal(isOutOfMemory(new RangeError('Array buffer allocation failed')), true);
  assert.equal(isOutOfMemory(new DOMException('cancelled', 'AbortError')), false);
  assert.equal(isOutOfMemory(new Error('other')), false);
  const kept = globalThis.Blob;
  class LostBlob extends kept {
    override slice(): Blob {
      return { arrayBuffer: () => Promise.reject(unreadable) } as Blob;
    }
  }
  globalThis.Blob = LostBlob;
  try {
    await assert.rejects(encodeMov({ plan: tiny, frame, audio: null, supersample: false, surface: clear, page }), MovMemoryError);
  } finally {
    globalThis.Blob = kept;
  }
});

const quiet = (): AudioBuffer =>
  ({ numberOfChannels: 2, length: 480, sampleRate: 48_000, duration: 0.01, getChannelData: () => new Float32Array(480) }) as unknown as AudioBuffer;

test('a MOV’s frames are drawn while its sound is rendered, and the sound is waited for after them', async () => {
  let give: (audio: AudioBuffer) => void = () => undefined;
  const audio = new Promise<AudioBuffer>((resolve) => {
    give = resolve;
  });
  const phases: string[] = [];
  const seen: { sound?: MovSound | null } = {};
  const make: typeof createMovWriter = (options) => {
    const real = createMovWriter(options);
    return {
      add: (pixels) => real.add(pixels),
      get byteLength() {
        return real.byteLength;
      },
      finish: (sound) => {
        seen.sound = sound;
        return real.finish(sound);
      },
      dispose: () => real.dispose(),
    };
  };
  const made = encodeMov({ plan: tiny, frame, audio, supersample: false, surface: clear, page, writer: make, onProgress: (progress) => phases.push(progress.phase) });
  while (!phases.includes('audio')) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(phases.filter((phase) => phase === 'frames').length, tiny.frames, 'every frame is drawn before the sound has come');
  assert.equal('sound' in seen, false, 'nothing is written before the sound has come');
  give(quiet());
  await made;
  assert.deepEqual(phases.slice(-2), ['audio', 'mux']);
  assert.equal(seen.sound?.pcm.length, 480 * 2 * 2);
});

test('a MOV whose sound fails stops with the sound’s error, without drawing every frame', async () => {
  const broken = new Error('the sound could not be rendered');
  let asked = 0;
  const counting: ExportFrame = () => {
    asked++;
    return new Promise<ImageBitmap>((resolve) => setTimeout(() => resolve(bitmap()), 5));
  };
  const long: MovPlan = { ...tiny, frames: 1000 };
  const audio = new Promise<AudioBuffer>((_resolve, reject) => setTimeout(() => reject(broken), 20));
  await assert.rejects(encodeMov({ plan: long, frame: counting, audio, supersample: false, surface: clear, page }), (error: unknown) => error === broken);
  assert.ok(asked < long.frames);
});
