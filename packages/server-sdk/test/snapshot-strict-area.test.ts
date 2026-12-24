/**
 * `shootPage` with `area` and `strictArea`, on a stand-in page and clock (no Chrome): the picture is the area as
 * measured right before it, or none; never the whole viewport or a stale rect in its place. Without `strictArea` an
 * area that never showed in the wait still gives the whole viewport, as before, and says so with `clip: null`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type PageCamera, shootPage, SnapshotAreaError, type SnapshotClip } from '../src/snapshot.ts';

const AREA = 'board()';
const BOARD = { x: 100, y: 50, width: 300, height: 200 };
const VIEW = { width: 800, height: 600 };

/**
 * A page whose `area` answers `at(ms since start, reads so far)`, a clock that only moves when slept, and a capture that
 * records the clip it was asked for.
 */
function stage(at: (ms: number, reads: number) => unknown): { camera: PageCamera; captures: (SnapshotClip | null)[]; reads: () => number } {
  let now = 0;
  let reads = 0;
  const captures: (SnapshotClip | null)[] = [];
  const camera: PageCamera = {
    evaluate: async (expression) => {
      if (expression.startsWith('!!(')) return true;
      assert.equal(expression, AREA);
      return at(now, reads++);
    },
    capture: async (clip) => {
      captures.push(clip);
      return Buffer.from(`png ${captures.length}`);
    },
    sleep: async (ms) => {
      now += ms;
    },
    now: () => now,
  };
  return { camera, captures, reads: () => reads };
}

const request = { ...VIEW, settleMs: 1500, area: AREA };

describe('shootPage strictArea', () => {
  it('takes the area when it is there throughout, and returns the clip taken', async () => {
    const { camera, captures } = stage(() => BOARD);
    const shot = await shootPage(camera, { ...request, strictArea: true });
    assert.deepEqual(captures, [BOARD]);
    assert.deepEqual(shot.clip, BOARD);
    assert.equal(String(shot.png), 'png 1');
  });

  it('takes an area that shows only while settling: measured again right before the picture', async () => {
    // Not there for the whole 10 s wait; there once settling has begun.
    const { camera, captures } = stage((ms) => (ms > 10_000 ? BOARD : null));
    const shot = await shootPage(camera, { ...request, strictArea: true });
    assert.deepEqual(captures, [BOARD], 'never the whole viewport');
    assert.deepEqual(shot.clip, BOARD);
  });

  it('refuses an area that is gone after settling, and takes no picture', async () => {
    const { camera, captures } = stage((ms) => (ms < 500 ? BOARD : null));
    await assert.rejects(shootPage(camera, { ...request, strictArea: true }), (error: unknown) => {
      assert.ok(error instanceof SnapshotAreaError);
      assert.equal(error.reason, 'missing');
      return true;
    });
    assert.deepEqual(captures, []);
  });

  it('refuses an area that never shows, rather than the whole viewport', async () => {
    const { camera, captures } = stage(() => null);
    await assert.rejects(shootPage(camera, { ...request, strictArea: true }), { name: 'SnapshotAreaError', reason: 'missing' });
    assert.deepEqual(captures, []);
  });

  it('refuses an area that is not where it was once the picture is taken', async () => {
    // The last read, the one after the capture, finds the board elsewhere.
    const { camera, captures } = stage((_ms, reads) => (reads >= 2 ? { ...BOARD, x: 140 } : BOARD));
    await assert.rejects(shootPage(camera, { ...request, strictArea: true }), { name: 'SnapshotAreaError', reason: 'moved' });
    assert.deepEqual(captures, [BOARD], 'the picture was of the rect measured before it');
  });

  it('refuses an area that is gone once the picture is taken', async () => {
    const { camera } = stage((_ms, reads) => (reads >= 2 ? null : BOARD));
    await assert.rejects(shootPage(camera, { ...request, strictArea: true }), { name: 'SnapshotAreaError', reason: 'moved' });
  });

  it('cuts an area that runs past the viewport to it, and returns that cut clip', async () => {
    const { camera, captures } = stage(() => ({ x: 700, y: -20, width: 300, height: 200 }));
    const shot = await shootPage(camera, { ...request, strictArea: true });
    const cut = { x: 700, y: 0, width: 100, height: 180 };
    assert.deepEqual(captures, [cut]);
    assert.deepEqual(shot.clip, cut);
  });
});

describe('shootPage without strictArea, as before', () => {
  it('takes the whole viewport, with clip null, when the area never showed in the wait', async () => {
    const { camera, captures } = stage((ms) => (ms > 10_000 ? BOARD : null));
    const shot = await shootPage(camera, request);
    assert.deepEqual(captures, [null]);
    assert.equal(shot.clip, null);
  });

  it('takes the area, measured again after settling', async () => {
    const { camera, captures } = stage((ms) => (ms > 1000 ? { ...BOARD, x: 120 } : BOARD));
    const shot = await shootPage(camera, request);
    assert.deepEqual(captures, [{ ...BOARD, x: 120 }]);
    assert.deepEqual(shot.clip, { ...BOARD, x: 120 });
  });

  it('takes the whole viewport without an area, strict or not', async () => {
    for (const strictArea of [false, true]) {
      const { camera, captures, reads } = stage(() => BOARD);
      const shot = await shootPage(camera, { ...VIEW, settleMs: 10, strictArea });
      assert.deepEqual(captures, [null]);
      assert.equal(shot.clip, null);
      assert.equal(reads(), 0);
    }
  });
});
