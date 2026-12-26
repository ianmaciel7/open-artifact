/**
 * Review status of an artboard. A board entry in canvas.json may carry
 * `"review"`: `{"status": "ready"}` (ready for review) or
 * `{"status": "approved", "at": "…", "fingerprint": "…"}`, which a person
 * sets in the editor. The fingerprint is the approved artboard file's, so
 * an edit made after the approval shows as changed since, not as approved.
 * Clearing the status removes the key.
 */

import type { BoardEntry, Canvas } from './canvas.ts';

/** The statuses an artboard can be given. No `review` key = no status. */
export const BOARD_REVIEW_STATUSES = ['ready', 'approved'] as const;
export type BoardReviewStatus = (typeof BOARD_REVIEW_STATUSES)[number];

/** A board entry's `review`. */
export interface BoardReview {
  status: BoardReviewStatus;
  /** When it was set (ISO, seconds). */
  at?: string;
  /** Approved only: {@link boardFingerprint} of the artboard file it approves. */
  fingerprint?: string;
  [key: string]: unknown;
}

/** What an artboard shows: `changed` is an approval the artboard no longer matches. */
export type BoardReviewState = 'none' | 'ready' | 'approved' | 'changed';

/** How each state reads beside an artboard's title. */
export const BOARD_REVIEW_LABELS: Record<Exclude<BoardReviewState, 'none'>, string> = {
  ready: 'Ready for review',
  approved: 'Approved',
  changed: 'Changed since approved',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * A short fingerprint of an artboard file (53-bit cyrb53, 14 hex digits),
 * the same in the browser and on the command line. Line endings don't count.
 * It tells an edit apart; it is not a security hash.
 */
export function boardFingerprint(source: string): string {
  const text = source.replace(/\r\n?/g, '\n');
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, '0');
}

/** The entry's review, or null when it has none (or one this version doesn't know). */
export function readBoardReview(entry: object | undefined): BoardReview | null {
  const review = (entry as { review?: unknown } | undefined)?.review;
  if (!isRecord(review) || !(BOARD_REVIEW_STATUSES as readonly unknown[]).includes(review.status)) return null;
  return review as BoardReview;
}

/**
 * What the artboard shows, given its file's current text. An approval shows
 * as approved only while its fingerprint matches that text: an approval
 * without one (written by hand) or a file that could not be read is `changed`.
 */
export function boardReviewState(entry: object | undefined, source: string | undefined): BoardReviewState {
  const review = readBoardReview(entry);
  if (!review) return 'none';
  if (review.status === 'ready') return 'ready';
  return typeof review.fingerprint === 'string' && source !== undefined && review.fingerprint === boardFingerprint(source) ? 'approved' : 'changed';
}

/** An entry without its review (copies of an artboard start without a status). */
export function withoutReview<T extends object>(entry: T): T {
  if (!('review' in entry)) return entry;
  const { review: _review, ...copy } = entry as T & { review?: unknown };
  return copy as T;
}

const stamp = (now: Date): string => now.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The canvas with the artboard's status set (null clears it). Approving needs
 * the artboard file's text, whose fingerprint is recorded. Returns the same
 * canvas when the artboard is unknown or nothing changes.
 */
export function setBoardReview(canvas: Canvas, path: string, status: BoardReviewStatus | null, source: string | undefined, now = new Date()): Canvas {
  const entry = canvas.boards[path];
  if (!entry) return canvas;
  let next: BoardEntry;
  if (status === null) {
    if (!('review' in entry)) return canvas;
    next = withoutReview(entry);
  } else if (status === 'ready') {
    if (boardReviewState(entry, source) === 'ready') return canvas;
    next = { ...entry, review: { status: 'ready', at: stamp(now) } };
  } else {
    if (source === undefined) throw new Error('Cannot approve an artboard whose file is not loaded.');
    if (boardReviewState(entry, source) === 'approved') return canvas;
    next = { ...entry, review: { status: 'approved', at: stamp(now), fingerprint: boardFingerprint(source) } };
  }
  return { ...canvas, boards: { ...canvas.boards, [path]: next } };
}

/** Findings for one board's `review` (check.ts): level and message. */
export function checkBoardReview(path: string, entry: object, source: string | undefined): { level: 'error' | 'warning'; message: string }[] {
  if ((entry as { review?: unknown }).review === undefined) return [];
  const review = readBoardReview(entry);
  if (!review) return [{ level: 'error', message: `Board "${path}" review status must be "ready" or "approved" (remove "review" for none).` }];
  if (review.status !== 'approved') return [];
  if (typeof review.fingerprint !== 'string') {
    return [{ level: 'warning', message: `Board "${path}" is marked approved without the editor's record of what was approved; only a person approves, in the editor, so it shows as changed since approved. Set "ready" instead.` }];
  }
  if (source === undefined) {
    return [{ level: 'warning', message: `Board "${path}" has an approval record, but its current file was not read; that approval cannot be verified.` }];
  }
  if (boardReviewState(entry, source) === 'changed') {
    return [{ level: 'warning', message: `Board "${path}" changed since it was approved; it shows as changed until a person approves it again in the editor.` }];
  }
  return [];
}
