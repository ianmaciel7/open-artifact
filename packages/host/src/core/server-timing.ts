/**
 * Server-Timing (#94): how long each phase of answering a page took, so the time to open an artifact can be split into
 * its parts in the browser (`performance.getEntriesByType('navigation')[0].serverTiming`, or the network panel)
 * without guessing. Only fixed phase names and durations go out, never a description, an id or anything read.
 *
 * `performance.now()` runs on Node and on Workers; on Workers it advances only across I/O, which is the time the
 * phases spend waiting on storage anyway.
 */

export interface ServerTiming {
  /** Runs `step` as the phase `name`; its time counts until it settles, failed or not. */
  time<T>(name: string, step: () => Promise<T>): Promise<T>;
  /** The header's value: each phase in the order it started, then `total` since the timer was made. */
  header(): string;
}

const NAME = /^[a-z][a-z0-9-]{0,31}$/;

export function serverTiming(now: () => number = () => performance.now()): ServerTiming {
  const started = now();
  const phases: Array<{ name: string; dur: number }> = [];
  const dur = (ms: number): string => `dur=${Math.max(0, Math.round(ms * 10) / 10)}`;
  return {
    async time(name, step) {
      if (!NAME.test(name) || name === 'total') throw new Error(`Not a Server-Timing phase name: ${name}`);
      const phase = { name, dur: 0 };
      phases.push(phase);
      const start = now();
      try {
        return await step();
      } finally {
        phase.dur = now() - start;
      }
    },
    header() {
      return [...phases, { name: 'total', dur: now() - started }].map((p) => `${p.name};${dur(p.dur)}`).join(', ');
    },
  };
}
