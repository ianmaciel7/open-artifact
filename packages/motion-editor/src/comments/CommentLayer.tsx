import { useCallback, useMemo, type ReactElement } from 'react';
import { ALL_COMMENTS_RIGHT, CommentCapture, CommentPins, CommentPopover, CommentsLayer, ThreadCard, type AgentBadge } from '@openartifactsai/editor-kit/react';
import { toWorldPoint, type Box, type PinPlace, type Point } from '@openartifactsai/editor-kit';
import type { CommentThread } from '@openartifactsai/runtime';
import { useFilmSize } from '../player/StageView.tsx';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import { useWorking } from '../stores/working.ts';
import { anchorOnFilm, anchorShowsAt, anchorWorldBox, boxAnchorAt, filmMomentOf, movedPointAnchor, pinWorldPoint, pointAnchorAt, stageCamera, type VideoAnchor } from './anchor-place.ts';
import { maybeSession } from '../host/session.ts';
import { filmComments, useComments, useRangeMark } from './comments.ts';
import { formatPlaybackTime } from '../transport/time-format.ts';
import * as words from './words.ts';

const NO_CAMERA = { x: 0, y: 0, zoom: 1 };

export function useAgentBadge(): AgentBadge {
  const available = useWorking((s) => s.available);
  const name = useWorking((s) => s.name);
  const wakesIdle = useWorking((s) => s.wakesIdle);
  return useMemo(() => ({ available, name, wakesIdle }), [available, name, wakesIdle]);
}

/** Over the picture: pins at their moment, the composer, and clicks that place comments in comment mode. */
export function CommentLayer(): ReactElement | null {
  const available = useComments((s) => s.available);
  const on = useComments((s) => s.on);
  const active = useComments((s) => s.active);
  const draft = useComments((s) => s.draft);
  const parked = useComments((s) => s.parked);
  const listOpen = useComments((s) => s.listOpen);
  const threads = useComments((s) => s.threads);
  const box = useUi((s) => s.stageBox);
  const viewport = useUi((s) => s.playerSize);
  const clock = useFilm((s) => s.clock);
  const time = usePlayback((s) => s.time);
  const total = useFilm((s) => s.meta?.duration ?? null);
  const film = useFilmSize();
  const agent = useAgentBadge();
  const camera = useMemo(() => (box === null ? NO_CAMERA : stageCamera(box, film)), [box, film]);
  const activeAnchor = useMemo(() => {
    const thread = active === null ? undefined : threads.find((t) => t.id === active);
    return thread === undefined ? null : filmComments.anchorOf(thread);
  }, [active, threads]);
  const place = useCallback(
    (anchor: VideoAnchor): PinPlace | null => {
      const world = pinWorldPoint(anchor, film);
      if (world === null) return null;
      // A thread whose moment the film no longer plays has no pin; a comment being written keeps its own.
      if (anchor !== draft && anchor !== parked?.anchor && !anchorOnFilm(anchor, clock, total)) return null;
      const open = anchor === draft || anchor === parked?.anchor || anchor === activeAnchor || (activeAnchor !== null && sameAnchor(anchor, activeAnchor));
      return open || anchorShowsAt(anchor, time, clock) ? { world, state: 'ok' } : null;
    },
    [film, draft, parked, activeAnchor, time, clock, total],
  );
  const highlight = useCallback((anchor: VideoAnchor): Box | null => anchorWorldBox(anchor, film), [film]);
  const anchorAt = useCallback((world: Point): VideoAnchor => pointAnchorAt(world, film, filmMomentOf(clock, usePlayback.getState().time)), [film, clock]);
  const areaAnchor = useCallback((a: Point, b: Point): VideoAnchor => boxAnchorAt(a, b, film, filmMomentOf(clock, usePlayback.getState().time)), [film, clock]);
  const move = useCallback(
    (id: string, screen: Point): void => {
      const thread = useComments.getState().threads.find((t) => t.id === id);
      if (thread === undefined) return;
      const moved = movedPointAnchor(filmComments.anchorOf(thread), toWorldPoint(camera, screen), film);
      // Checked: a thread someone else moved, resolved or removed first stays where they left it.
      if (moved !== null) void filmComments.move(id, moved, { checked: true });
    },
    [camera, film],
  );
  if (!available || box === null) return null;
  const found = active === null ? undefined : threads.find((t) => t.id === active);
  // One on the whole animation opens by the list (`AllComments`). A thread with no pin opens in a card of its own, also
  // from a row of the open list; while the list is open only in comment mode, when that row is the current one.
  const unplaced = found !== undefined && !filmComments.isWhole(found) && (pinWorldPoint(filmComments.anchorOf(found), film) === null || !anchorOnFilm(filmComments.anchorOf(found), clock, total)) && (on || !listOpen) ? found : undefined;
  const close = (): void => {
    const state = useComments.getState();
    state.setDraft(null);
    state.setActive(null);
  };
  // With the list open the card goes to the left of it, over the whole window: outside the overlay, which the list covers.
  const room = listOpen ? { width: window.innerWidth, height: window.innerHeight } : viewport;
  const corner = listOpen ? { x: room.width - ALL_COMMENTS_RIGHT - LOOSE_CARD_WIDTH, y: 8 } : { x: viewport.width / 2 - LOOSE_CARD_WIDTH / 2, y: 48 };
  const card =
    unplaced === undefined ? null : (
      <CommentsLayer mark="data-comment-layer" onEscape={() => (close(), true)}>
        <div style={listOpen ? { position: 'fixed', inset: 0, pointerEvents: 'none', zIndex: 40 } : undefined}>
          <CommentPopover key={unplaced.id} corner={corner} width={LOOSE_CARD_WIDTH} viewport={room} onEscape={close}>
            {(maxHeight) => <ThreadCard comments={filmComments} agent={agent} thread={unplaced} maxHeight={maxHeight} />}
          </CommentPopover>
        </div>
      </CommentsLayer>
    );
  return (
    <>
      {/* Out of comment mode only the pins and an open thread take presses: the rest reach the words and the picture. */}
      <div className="absolute inset-0 z-[5]" style={on ? undefined : { pointerEvents: 'none' }} data-uncommentable="">
        <CommentCapture comments={filmComments} enabled camera={() => camera} anchorAt={anchorAt} areaAnchor={areaAnchor} highlight={highlight} revision={time} />
        <CommentPins comments={filmComments} camera={camera} viewport={viewport} place={place} highlight={highlight} agent={agent} revision={time} movable={canMoveThread} onMove={move} piles={false} />
        <RangeMarkNote />
        {listOpen ? null : card}
      </div>
      {listOpen && card ? <div data-uncommentable="">{card}</div> : null}
    </>
  );
}

/** The width of the card of a thread with no pin (the comments card's own). */
const LOOSE_CARD_WIDTH = 330;

/** An open point comment moves by dragging its pin, for whoever started it or owns the animation (as the host checks). */
function canMoveThread(thread: CommentThread): boolean {
  const first = thread.messages[0];
  if (thread.status !== 'open' || filmComments.anchorOf(thread).kind !== 'point') return false;
  return maybeSession()?.viewer.role === 'owner' || (first !== undefined && filmComments.canEdit(first.author));
}

function sameAnchor(a: VideoAnchor, b: VideoAnchor): boolean {
  return filmComments.adapter.serialize(a) === filmComments.adapter.serialize(b);
}

/** While R has marked a stretch's start: where it starts, and how to comment on it. */
function RangeMarkNote(): ReactElement | null {
  const from = useRangeMark((s) => s.from);
  const on = useComments((s) => s.on);
  if (from === null || !on) return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 top-3 flex justify-center">
      <span className="rounded-md bg-chrome px-2.5 py-1 text-[12px] shadow-chrome">{words.rangeFrom(formatPlaybackTime(from))}</span>
    </div>
  );
}
