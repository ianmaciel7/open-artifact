import { encodePcmWave } from '@openartifactsai/motion-audio';
import { createMovWriter } from '@openartifactsai/wasm-motion';
import type { MovSound } from '@openartifactsai/wasm-motion';
import { MovMemoryError } from '../errors.ts';
import { afterFrames, renderExportFrames } from '../frames.ts';
import type { SurfaceMaker } from '../gif/surface.ts';
import type { ExportFrame, ExportProgress, HeldFrames } from '../types.ts';
import { MOV_SETTINGS } from './plan.ts';
import type { MovPlan, MovSettings } from './plan.ts';
import { createAlphaSurface } from './surface.ts';

const WAVE_HEADER_BYTES = 44;

export interface MovEncodeOptions {
  plan: MovPlan;
  frame: ExportFrame;
  /** The film's sound, rendered while the frames are drawn; null for a silent movie. */
  audio: Promise<AudioBuffer> | null;
  supersample: boolean;
  settings?: MovSettings;
  surface?: SurfaceMaker;
  writer?: typeof createMovWriter;
  page?: Document;
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
}

export interface EncodedMov {
  blob: Blob;
  held: HeldFrames;
  ms: number;
}

/** The sound as the interleaved 16-bit PCM a MOV stores. */
export function movSound(audio: AudioBuffer): MovSound {
  return { pcm: encodePcmWave(audio).subarray(WAVE_HEADER_BYTES), sampleRate: audio.sampleRate, channels: audio.numberOfChannels };
}

/** What the browser throws when it has no memory left for a buffer, or could not keep a file it was handed. */
export const isOutOfMemory = (error: unknown): boolean =>
  error instanceof RangeError || (error instanceof DOMException && error.name === 'NotReadableError');

const holding = <T>(make: () => T): T => {
  try {
    return make();
  } catch (error) {
    throw isOutOfMemory(error) ? new MovMemoryError(error) : error;
  }
};

/** The movie as a file, read back at its end so a file the browser could not keep stops here, not in the download. */
async function movFile(parts: Uint8Array<ArrayBuffer>[]): Promise<Blob> {
  const blob = holding(() => new Blob(parts, { type: 'video/quicktime' }));
  try {
    if (blob.size > 0) await blob.slice(blob.size - 1).arrayBuffer();
  } catch (error) {
    throw isOutOfMemory(error) ? new MovMemoryError(error) : error;
  }
  return blob;
}

/**
 * Draws every frame on a clear surface into a QuickTime Animation movie with the sound. A movie too big for the
 * browser to hold stops with a {@link MovMemoryError}, its bytes let go.
 */
export async function encodeMov(options: MovEncodeOptions): Promise<EncodedMov> {
  const { plan, signal } = options;
  const settings = options.settings ?? MOV_SETTINGS;
  const startedAt = performance.now();
  // Made as soon as the sound is rendered: a sound too long to hold stops the frames there.
  const sound = options.audio === null ? null : options.audio.then((audio) => holding(() => movSound(audio)));
  const soundAfterFrames = sound === null ? null : afterFrames(sound, plan.frames, options.onProgress, signal);
  const target = (options.surface ?? createAlphaSurface)(plan);
  const writer = (options.writer ?? createMovWriter)({ width: plan.width, height: plan.height, fps: plan.fps, keyEvery: settings.keyEvery, repeats: settings.repeats });
  try {
    const held = await renderExportFrames({
      plan,
      frame: options.frame,
      scale: options.supersample ? 2 : 1,
      ...(signal !== undefined ? { signal } : {}),
      ...(options.page !== undefined ? { page: options.page } : {}),
      ...(options.onProgress !== undefined ? { onProgress: options.onProgress } : {}),
      draw: (bitmap, index) => {
        if (bitmap !== null || index === 0) target.paint(bitmap);
      },
      commit: () => {
        holding(() => writer.add(target.pixels()));
      },
      ...(sound !== null ? { alongside: sound } : {}),
    });
    const pcm = soundAfterFrames === null ? null : await soundAfterFrames();
    options.onProgress?.({ done: plan.frames, total: plan.frames, phase: 'mux' });
    const blob = await movFile(holding(() => writer.finish(pcm)));
    return { blob, held, ms: performance.now() - startedAt };
  } finally {
    writer.dispose();
  }
}
