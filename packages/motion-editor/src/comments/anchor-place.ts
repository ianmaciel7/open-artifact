/**
 * Where comments sit on the film. A thread's anchor is a moment and a point (or box) of the frame, or a stretch of
 * the timeline; times in anchors are the film's own seconds, and are shown as played through the clock. Pure.
 */

import {
  anchorPlayTime,
  describeAnimationAnchor,
  makePointCommentAnchor,
  playSeconds,
  toFilmAnchorTime,
  toPlaybackAnchorTime,
  type AnchorClock,
  type CommentAnchor,
  type FilmClock,
  type FilmSeconds,
} from '@openartifactsai/motion-core';
import type { Camera, Point } from '@openartifactsai/editor-kit';
import type { PlayerBox } from '../stores/ui.ts';

/** A comment's anchor; `film` is the whole animation (a thread whose anchor did not read). */
export type VideoAnchor = CommentAnchor | { kind: 'film' };

export const FILM_ANCHOR: VideoAnchor = { kind: 'film' };

/** A point comment's pin shows this long either side of its moment. */
export const PIN_WINDOW_SECONDS = 0.5;
/** A dragged box smaller than this (each way, as a fraction of the frame) is a click. */
export const MIN_BOX_FRACTION = 0.01;

export interface FilmSize {
  width: number;
  height: number;
}

/** The camera that maps film pixels onto the player, where the picture sits letterboxed. */
export function stageCamera(box: PlayerBox, film: FilmSize): Camera {
  return { x: box.left, y: box.top, zoom: film.width > 0 ? box.width / film.width : 1 };
}

/** The stretch an anchor covers, in seconds as played; `null` for the whole film. */
export function anchorSpan(anchor: VideoAnchor, clock: AnchorClock): { from: number; to: number } | null {
  switch (anchor.kind) {
    case 'film':
      return null;
    case 'point': {
      const at = toPlaybackAnchorTime(clock, anchor.t);
      return { from: at, to: at };
    }
    case 'range':
      return { from: toPlaybackAnchorTime(clock, anchor.from), to: toPlaybackAnchorTime(clock, anchor.to) };
    default: {
      const never: never = anchor;
      return never;
    }
  }
}

/** Anchors are stored in whole milliseconds; a part's edge finer than that rounds up, as a stored moment does. */
const storedMs = (seconds: number): number => Math.round(seconds * 1000);
const storedEndMs = (seconds: number): number => Math.ceil(seconds * 1000 - 1e-3);

/**
 * The moment, or both ends of the stretch, are in the film as played: not past a shortened film's end, nor in a
 * hidden scene or a trimmed-off stretch (the clock would show those on a neighbouring frame). A stretch across a
 * cut counts while both its ends are played. `total`: the length as played, for a film with no parts.
 */
export function anchorOnFilm(anchor: VideoAnchor, clock: Pick<FilmClock, 'parts'> | null, total: number | null): boolean {
  if (anchor.kind === 'film') return true;
  const parts = clock?.parts ?? [];
  // Parts that meet are one stretch of the film.
  const played: { from: number; to: number }[] = [];
  for (const part of parts) {
    const last = played[played.length - 1];
    const to = part.filmStart + part.filmDur;
    if (last !== undefined && storedMs(part.filmStart) <= storedEndMs(last.to)) last.to = to;
    else played.push({ from: part.filmStart, to });
  }
  if (played.length === 0) {
    if (total === null) return true;
    played.push({ from: 0, to: total });
  }
  const end = played[played.length - 1]!.to;
  // At a cut the frame after it is already another stretch's, or hidden; the film's last instant is its own.
  const has = (t: number, closes: boolean): boolean =>
    played.some(({ from, to }) => {
      const at = storedMs(t);
      return at >= storedMs(from) && (closes || to === end ? at <= storedEndMs(to) : at < storedEndMs(to));
    });
  return anchor.kind === 'point' ? has(anchor.t, false) : has(anchor.from, false) && has(anchor.to, true);
}

/**
 * What the agent is told of where a comment points. Off the film the current clock would name a neighbouring
 * frame, so it is told the film's own seconds, and that they are not playing.
 */
export function anchorForAgent(anchor: CommentAnchor, clock: FilmClock | null, total: number | null): { label: string; detail: string } {
  const told = describeAnimationAnchor(anchor, clock);
  if (anchorOnFilm(anchor, clock, total)) return told;
  // The place on the frame, after the moment, stays as it was.
  const plain = describeAnimationAnchor(anchor).detail;
  const place = plain.slice(plain.indexOf(', '));
  if (anchor.kind === 'point') {
    return { label: `${anchor.t} s of the film (not in it now)`, detail: `at ${anchor.t} s of the film (this moment is not in the film as it plays now)${place}` };
  }
  return {
    label: `${anchor.from} s to ${anchor.to} s of the film (not all in it now)`,
    detail: `from ${anchor.from} s to ${anchor.to} s of the film (not all of this stretch is in the film as it plays now)`,
  };
}

/** The pin shows at the moment `now` (seconds as played). */
export function anchorShowsAt(anchor: VideoAnchor, now: number, clock: AnchorClock, window: number = PIN_WINDOW_SECONDS): boolean {
  const span = anchorSpan(anchor, clock);
  if (span === null) return false;
  return anchor.kind === 'point' ? Math.abs(now - span.from) <= window : now >= span.from - 1e-6 && now <= span.to + 1e-6;
}

/** Where an anchor's pin sits on the frame, in film pixels: a point (a box's top-left corner); a stretch at the top middle. */
export function pinWorldPoint(anchor: VideoAnchor, film: FilmSize): Point | null {
  switch (anchor.kind) {
    case 'film':
      return null;
    case 'point':
      return { x: anchor.x * film.width, y: anchor.y * film.height };
    case 'range':
      return { x: film.width / 2, y: film.height * 0.06 };
    default: {
      const never: never = anchor;
      return never;
    }
  }
}

const unit = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5);

/** A point comment at a film pixel, at the film's moment `t`. */
export function pointAnchorAt(world: Point, film: FilmSize, t: FilmSeconds): CommentAnchor {
  return makePointCommentAnchor(t, { x: unit(world.x / film.width), y: unit(world.y / film.height) });
}

/** A box comment from two dragged corners (film pixels); a tiny box is a point. */
export function boxAnchorAt(a: Point, b: Point, film: FilmSize, t: FilmSeconds): CommentAnchor {
  const left = unit(Math.min(a.x, b.x) / film.width);
  const top = unit(Math.min(a.y, b.y) / film.height);
  const w = unit(Math.abs(a.x - b.x) / film.width);
  const h = unit(Math.abs(a.y - b.y) / film.height);
  if (w < MIN_BOX_FRACTION && h < MIN_BOX_FRACTION) return makePointCommentAnchor(t, { x: left, y: top });
  return makePointCommentAnchor(t, { x: left, y: top, w, h });
}

/**
 * A point comment dragged so its pin lands on `drop` (film pixels): the same moment, moved by how far the pin went,
 * its box kept inside the frame. `null` when it does not move: a stretch or the whole film, a drop outside the frame,
 * or one less than a pixel from where the pin was.
 */
export function movedPointAnchor(anchor: VideoAnchor, drop: Point, film: FilmSize): CommentAnchor | null {
  if (anchor.kind !== 'point' || !(film.width > 0 && film.height > 0)) return null;
  if (!(drop.x >= 0 && drop.y >= 0 && drop.x <= film.width && drop.y <= film.height)) return null;
  const dx = drop.x - anchor.x * film.width;
  const dy = drop.y - anchor.y * film.height;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;
  const w = anchor.box?.w ?? 0;
  const h = anchor.box?.h ?? 0;
  const within = (value: number, room: number): number => Math.min(Math.max(0, value), Math.max(0, 1 - room));
  const x = within(anchor.x + dx / film.width, w);
  const y = within(anchor.y + dy / film.height, h);
  return { kind: 'point', t: anchor.t, x, y, ...(anchor.box !== undefined ? { box: anchor.box } : {}) };
}

/** The box a point-with-box anchor outlines, in film pixels. */
export function anchorWorldBox(anchor: VideoAnchor, film: FilmSize): { x: number; y: number; w: number; h: number } | null {
  if (anchor.kind !== 'point' || anchor.box === undefined) return null;
  return { x: anchor.x * film.width, y: anchor.y * film.height, w: anchor.box.w * film.width, h: anchor.box.h * film.height };
}

/** A thread's mark on the timeline: where it starts and ends, as fractions of the film's length. */
export interface TimelineMark {
  id: string;
  from: number;
  /** `null`: a moment, not a stretch. */
  to: number | null;
}

export function timelineMark(id: string, anchor: VideoAnchor, clock: FilmClock | null, total: number): TimelineMark | null {
  if (!anchorOnFilm(anchor, clock, total)) return null;
  const span = anchorSpan(anchor, clock);
  if (span === null || !(total > 0)) return null;
  const fraction = (t: number): number => Math.min(1, Math.max(0, t / total));
  return { id, from: fraction(span.from), to: anchor.kind === 'range' ? fraction(span.to) : null };
}

/** The moment, as played, a thread opens the film at. */
export function revealTime(anchor: VideoAnchor, clock: AnchorClock): number {
  return anchor.kind === 'film' ? 0 : anchorPlayTime(anchor, clock);
}

/** The film's own moment for a moment as played. */
export const filmMomentOf = (clock: AnchorClock, t: number): FilmSeconds => toFilmAnchorTime(clock, playSeconds(t));
