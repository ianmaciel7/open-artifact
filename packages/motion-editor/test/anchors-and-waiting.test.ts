import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildClock, filmSeconds, makePointCommentAnchor, type SceneBuildSummary } from '@openartifactsai/motion-core';
import {
  anchorForAgent,
  anchorOnFilm,
  anchorShowsAt,
  anchorSpan,
  anchorWorldBox,
  boxAnchorAt,
  pinWorldPoint,
  pointAnchorAt,
  revealTime,
  stageCamera,
  timelineMark,
  FILM_ANCHOR,
  movedPointAnchor,
} from '../src/comments/anchor-place.ts';
import { filmView, seemsStopped, workingBarView } from '../src/player/waiting.ts';

const film = { width: 1920, height: 1080 };

test('a point anchor sits on the frame and shows near its moment', () => {
  const anchor = pointAnchorAt({ x: 960, y: 270 }, film, filmSeconds(12.4));
  assert.deepEqual(anchor, { kind: 'point', t: 12.4, x: 0.5, y: 0.25 });
  assert.deepEqual(pinWorldPoint(anchor, film), { x: 960, y: 270 });
  assert.equal(anchorShowsAt(anchor, 12.0, null), true);
  assert.equal(anchorShowsAt(anchor, 13.0, null), false);
  assert.equal(revealTime(anchor, null), 12.4);
});

test('a dragged box keeps its size; a tiny one is a point', () => {
  const box = boxAnchorAt({ x: 960, y: 540 }, { x: 480, y: 270 }, film, filmSeconds(1));
  assert.deepEqual(box, { kind: 'point', t: 1, x: 0.25, y: 0.25, box: { w: 0.25, h: 0.25 } });
  assert.deepEqual(anchorWorldBox(box, film), { x: 480, y: 270, w: 480, h: 270 });
  const tiny = boxAnchorAt({ x: 100, y: 100 }, { x: 102, y: 101 }, film, filmSeconds(1));
  assert.equal(tiny.kind === 'point' && tiny.box === undefined, true);
});

test('a range anchor shows through its stretch and marks the timeline', () => {
  const range = { kind: 'range' as const, from: filmSeconds(2), to: filmSeconds(5) };
  assert.deepEqual(anchorSpan(range, null), { from: 2, to: 5 });
  assert.equal(anchorShowsAt(range, 3, null), true);
  assert.equal(anchorShowsAt(range, 5.5, null), false);
  assert.deepEqual(timelineMark('a', range, null, 10), { id: 'a', from: 0.2, to: 0.5 });
  assert.deepEqual(pinWorldPoint(range, film), { x: 960, y: 1080 * 0.06 });
});

test('anchors follow a clock that retimes the film', () => {
  const clock = { toPlay: (t: number) => t * 2, toFilm: (t: number) => t / 2 } as unknown as Parameters<typeof anchorSpan>[1];
  const anchor = makePointCommentAnchor(filmSeconds(3));
  assert.deepEqual(anchorSpan(anchor, clock), { from: 6, to: 6 });
  assert.equal(revealTime(anchor, clock), 6);
});

const point = (t: number) => makePointCommentAnchor(filmSeconds(t));
const stretch = (from: number, to: number) => ({ kind: 'range' as const, from: filmSeconds(from), to: filmSeconds(to) });

test('a comment past the end of a shortened film is off it, not moved to the end', () => {
  for (const anchor of [point(7), stretch(2, 7), stretch(5, 7)]) {
    assert.equal(anchorOnFilm(anchor, null, 4), false);
    assert.equal(timelineMark('a', anchor, null, 4), null);
  }
  assert.equal(anchorOnFilm(point(4), null, 4), true);
  assert.equal(anchorOnFilm(stretch(2, 4), null, 4), true);
  assert.equal(anchorOnFilm(point(7), null, null), true);
  assert.equal(anchorOnFilm(FILM_ANCHOR, null, 4), true);
});

test('a comment on a hidden or trimmed stretch is off the film, and comes back with it', () => {
  // [0,2] and [4,6] of the film are played; [2,4] is hidden.
  const cut = buildClock([
    { key: 'a', name: 'A', dur: filmSeconds(2), start: filmSeconds(0) },
    { key: 'c', name: 'C', dur: filmSeconds(2), start: filmSeconds(4) },
  ]);
  for (const anchor of [point(3), point(2), stretch(1, 3), stretch(3, 5), stretch(2.5, 3.5)]) {
    assert.equal(anchorOnFilm(anchor, cut, 4), false);
    assert.equal(timelineMark('a', anchor, cut, 4), null);
  }
  for (const anchor of [point(0), point(1.5), point(4), point(6), stretch(0, 2), stretch(4, 6)]) assert.equal(anchorOnFilm(anchor, cut, 4), true);
  assert.deepEqual(timelineMark('a', point(5), cut, 4), { id: 'a', from: 0.75, to: null });
  // Made across the hidden scene, its two ends played: it keeps its mark.
  assert.deepEqual(timelineMark('a', stretch(1, 5), cut, 4), { id: 'a', from: 0.25, to: 0.75 });
  const whole = buildClock([{ key: 'a', name: 'A', dur: filmSeconds(6), start: filmSeconds(0) }]);
  assert.equal(anchorOnFilm(point(3), whole, 6), true);
  // The first scene's start trimmed off.
  const trimmed = buildClock([{ key: 'a', name: 'A', dur: filmSeconds(3), start: filmSeconds(1) }]);
  assert.equal(anchorOnFilm(point(0.5), trimmed, 3), false);
  assert.equal(anchorOnFilm(point(1), trimmed, 3), true);
});

test('the edges of a removed stretch are exact to the stored millisecond', () => {
  const cut = buildClock([
    { key: 'a', name: 'A', dur: filmSeconds(2), start: filmSeconds(0) },
    { key: 'c', name: 'C', dur: filmSeconds(2), start: filmSeconds(4) },
  ]);
  for (const t of [2, 2.001, 3.998, 3.999, 6.001, 6.002]) assert.equal(anchorOnFilm(point(t), cut, 4), false, `point ${t}`);
  for (const t of [1.999, 4, 4.001, 5.999, 6]) assert.equal(anchorOnFilm(point(t), cut, 4), true, `point ${t}`);
  assert.equal(anchorOnFilm(stretch(1, 2.001), cut, 4), false);
  assert.equal(anchorOnFilm(stretch(3.999, 5), cut, 4), false);
  assert.equal(anchorOnFilm(stretch(5, 6.001), cut, 4), false);
  assert.equal(anchorOnFilm(point(4.001), null, 4), false);
  // Scene lengths finer than a millisecond: the stored moment, rounded up, is still the film's.
  const thirds = buildClock([{ key: 'a', name: 'A', dur: filmSeconds(10 / 3), start: filmSeconds(0) }]);
  assert.equal(anchorOnFilm(point(3.334), thirds, 10 / 3), true);
  assert.equal(anchorOnFilm(point(3.335), thirds, 10 / 3), false);
});

test('the agent is told an off-film comment by the film’s own seconds, not by the current clock', () => {
  // The film's [2,4] is hidden, so the clock shows its second 3 at 0:02.
  const cut = buildClock([
    { key: 'a', name: 'A', dur: filmSeconds(2), start: filmSeconds(0) },
    { key: 'c', name: 'C', dur: filmSeconds(2), start: filmSeconds(4) },
  ]);
  const hidden = anchorForAgent(point(3), cut, 4);
  assert.equal(hidden.label, '3 s of the film (not in it now)');
  assert.equal(hidden.detail, 'at 3 s of the film (this moment is not in the film as it plays now), the point at x 50% y 50% of the frame');
  const across = anchorForAgent(stretch(1, 3), cut, 4);
  assert.equal(across.label, '1 s to 3 s of the film (not all in it now)');
  assert.equal(across.detail, 'from 1 s to 3 s of the film (not all of this stretch is in the film as it plays now)');
  // Shown again, the same anchor reads as usual.
  const whole = buildClock([{ key: 'a', name: 'A', dur: filmSeconds(6), start: filmSeconds(0) }]);
  assert.equal(anchorForAgent(point(3), whole, 6).label, '0:03');
});

test('the whole-film anchor has no pin, no span and no mark', () => {
  assert.equal(pinWorldPoint(FILM_ANCHOR, film), null);
  assert.equal(anchorSpan(FILM_ANCHOR, null), null);
  assert.equal(timelineMark('x', FILM_ANCHOR, null, 10), null);
  assert.equal(revealTime(FILM_ANCHOR, null), 0);
});

test('the camera maps film pixels onto the letterboxed picture', () => {
  assert.deepEqual(stageCamera({ left: 10, top: 20, width: 960, height: 540 }, film), { x: 10, y: 20, zoom: 0.5 });
});

test('what covers the picture', () => {
  const base = { sync: 'live' as const, hasScript: true, stage: 'ready' as const, problem: null, activity: 'idle' as const };
  assert.equal(filmView(base).kind, 'playing');
  assert.equal(filmView({ ...base, sync: 'connecting' }).kind, 'connecting');
  assert.equal(filmView({ ...base, hasScript: false }).kind, 'empty');
  assert.equal(filmView({ ...base, hasScript: false, activity: 'working' }).kind, 'starting');
  assert.equal(filmView({ ...base, stage: 'loading' }).kind, 'loading');
  assert.equal(filmView({ ...base, problem: { phase: 'render', message: 'x', stack: '', at: null } }).kind, 'error');
});

test('the agent seems stopped after 90 quiet seconds, unless it is idle', () => {
  const base = { missing: 2, activity: 'working' as const, lastWriteAt: 0, now: 91_000, readOnly: false };
  assert.equal(seemsStopped(base), true);
  assert.equal(seemsStopped({ ...base, now: 30_000 }), false);
  assert.equal(seemsStopped({ ...base, activity: 'idle' }), false);
  assert.equal(seemsStopped({ ...base, missing: 0 }), false);
  assert.equal(seemsStopped({ ...base, readOnly: true }), false);
});

test('the working bar counts scenes and offers the next step', () => {
  const summary: SceneBuildSummary = { rough: true, count: { what: 'making', n: 2, of: 5 }, button: null, left: [3, 4, 5], closing: false, pips: [] };
  assert.deepEqual(workingBarView({ summary, asked: null, waitsOnYou: false }), { rough: true, says: '2 of 5 scenes', pips: [], button: null });
  const left = { ...summary, count: null, button: 'continue' as const };
  assert.equal(workingBarView({ summary: left, asked: null, waitsOnYou: false })?.says, '3 scenes missing');
  assert.equal(workingBarView({ summary: left, asked: null, waitsOnYou: true })?.says, 'Waiting for you');
  const done = { rough: false, count: null, button: null, left: [], closing: false, pips: [] };
  assert.equal(workingBarView({ summary: done, asked: null, waitsOnYou: false }), null);
});

test('a dragged point comment moves by how far its pin went, at the same moment, its box kept in the frame', () => {
  const film = { width: 1000, height: 500 };
  const at = filmSeconds(2.5);
  const pin = makePointCommentAnchor(at, { x: 0.2, y: 0.4 });
  assert.deepEqual(movedPointAnchor(pin, { x: 245, y: 230 }, film), makePointCommentAnchor(at, { x: 0.245, y: 0.46 }));
  const boxed = makePointCommentAnchor(at, { x: 0.5, y: 0.5, w: 0.3, h: 0.2 });
  const pushed = movedPointAnchor(boxed, { x: 990, y: 490 }, film);
  assert.ok(pushed !== null && pushed.kind === 'point');
  assert.equal(pushed.x, 0.7);
  assert.equal(pushed.y, 0.8);
  assert.deepEqual(pushed.box, { w: 0.3, h: 0.2 });
  assert.equal(pushed.t, at);
});

test('a pin dropped outside the frame, barely moved, or on a stretch does not move its comment', () => {
  const film = { width: 1000, height: 500 };
  const pin = makePointCommentAnchor(filmSeconds(1), { x: 0.2, y: 0.4 });
  assert.equal(movedPointAnchor(pin, { x: 1001, y: 100 }, film), null);
  assert.equal(movedPointAnchor(pin, { x: 100, y: -1 }, film), null);
  assert.equal(movedPointAnchor(pin, { x: 200.5, y: 199.6 }, film), null);
  assert.equal(movedPointAnchor({ kind: 'range', from: filmSeconds(0), to: filmSeconds(2) }, { x: 10, y: 10 }, film), null);
  assert.equal(movedPointAnchor({ kind: 'film' }, { x: 10, y: 10 }, film), null);
});
