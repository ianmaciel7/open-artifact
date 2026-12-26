/**
 * The edge between the page and the Chat pane, which sets the pane's width: a separator that is dragged, or moved with
 * the arrows, Home and End; a double click puts the pane back to the width it starts with. It works as the Dev panel's
 * does (server-sdk frame/client/shell.ts, `makeDevEdge`).
 */

import { dragCover, type DragCover } from '@openartifactsai/ui/drag-cover';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { CHAT_WIDTH, chatChosen, chatFit, chatMaxWidth, chatWidthByKey, keepChatWidth, keptChatWidth } from '../chat-width.ts';
import { ASK_BESIDE_MIN } from '../model.ts';

/** The pane's width now, and what its edge does to it. */
export interface ChatWidth {
  /** `null` on a narrow window: the pane takes all of it, over the page, and has no edge. */
  width: number | null;
  max: number;
  /** The edge is being dragged this far; `null` gives the drag up. */
  drag: (width: number | null) => void;
  /** The person set it: kept. */
  set: (width: number) => void;
  reset: () => void;
}

interface ActiveDrag {
  pointer: number;
  pointerType: string;
  x: number;
  from: number;
  width: number;
  moved: boolean;
  target: HTMLDivElement;
  captured: boolean;
  stopListening: () => void;
}

/** How wide the Chat of this artifact is, in this window. */
export function useChatWidth(artifactId: string): ChatWidth {
  const [chosen, setChosen] = useState(() => ({ id: artifactId, width: keptChatWidth(artifactId) }));
  const [dragged, setDragged] = useState<{ id: string; width: number } | null>(null);
  const [room, setRoom] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = (): void => {
      const next = window.innerWidth;
      setRoom(next);
      if (next < ASK_BESIDE_MIN) setDragged(null);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    setDragged((had) => (had?.id === artifactId ? had : null));
    setChosen((had) => (had.id === artifactId ? had : { id: artifactId, width: keptChatWidth(artifactId) }));
  }, [artifactId]);
  const drag = (width: number | null): void => setDragged(width === null ? null : { id: artifactId, width });
  const keep = (width: number): void => {
    setDragged(null);
    setChosen({ id: artifactId, width });
    keepChatWidth(artifactId, width);
  };
  const current = chosen.id === artifactId ? chosen.width : keptChatWidth(artifactId);
  const active = dragged?.id === artifactId ? dragged.width : null;
  return {
    width: room < ASK_BESIDE_MIN ? null : chatFit(active ?? current, room),
    max: chatMaxWidth(room),
    drag,
    set: (width) => keep(chatChosen(width, current, room)),
    reset: () => keep(CHAT_WIDTH.start),
  };
}

/** The edge of the pane with the id `controls`. */
export function ChatEdge({ controls, size, width }: { controls: string; size: ChatWidth; width: number }) {
  const [dragging, setDragging] = useState(false);
  const drag = useRef<ActiveDrag | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  // The page is in a frame, which would take the pointer once over it: a layer over the window keeps it out meanwhile.
  const cover = useRef<DragCover | null>(null);
  const finish = (pointer: number, keep: boolean, notifyState: boolean): void => {
    const now = drag.current;
    if (!now || now.pointer !== pointer) return;
    drag.current = null;
    now.stopListening();
    cover.current?.hide();
    if (notifyState) setDragging(false);
    if (now.captured) {
      try {
        if (typeof now.target.hasPointerCapture !== 'function' || now.target.hasPointerCapture(pointer)) {
          now.target.releasePointerCapture?.(pointer);
        }
      } catch {
        // Already released or cannot be released.
      }
    }
    if (keep && now.moved) sizeRef.current.set(now.width);
    else sizeRef.current.drag(null);
  };
  const end = (pointer: number, keep: boolean): void => finish(pointer, keep, true);
  useEffect(() => () => {
    if (drag.current) finish(drag.current.pointer, false, false);
    else cover.current?.hide();
  }, []);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls={controls}
      aria-label={t('chatWidth')}
      aria-valuemin={CHAT_WIDTH.min}
      aria-valuemax={size.max}
      aria-valuenow={width}
      title={t('chatWidthHow')}
      data-dragging={dragging ? '' : undefined}
      className="chat-edge"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        const target = event.currentTarget;
        const pointer = event.pointerId;
        const pointerType = event.pointerType;
        const doc = target.ownerDocument ?? document;
        const view = doc.defaultView ?? window;
        const onBlur = (): void => end(pointer, false);
        const onWindowPointerMove = (move: PointerEvent): void => {
          if (move.pointerId !== pointer) return;
          if (move.pointerType === 'mouse' && move.buttons === 0) end(pointer, false);
        };
        const onWindowMouseMove = (move: MouseEvent): void => {
          if (pointerType === 'mouse' && move.buttons === 0) end(pointer, false);
        };
        const stopListening = (): void => {
          view.removeEventListener('blur', onBlur);
          view.removeEventListener('pointermove', onWindowPointerMove, true);
          view.removeEventListener('mousemove', onWindowMouseMove, true);
        };
        drag.current = { pointer, pointerType, x: event.clientX, from: width, width, moved: false, target, captured: false, stopListening };
        view.addEventListener('blur', onBlur);
        view.addEventListener('pointermove', onWindowPointerMove, true);
        view.addEventListener('mousemove', onWindowMouseMove, true);
        (cover.current ??= dragCover(doc, 'col-resize')).show();
        setDragging(true);
        try {
          target.setPointerCapture(pointer);
          if (drag.current?.pointer === pointer) drag.current.captured = true;
        } catch {
          end(pointer, false);
        }
      }}
      onPointerMove={(event) => {
        const now = drag.current;
        if (!now || event.pointerId !== now.pointer) return;
        if (event.pointerType === 'mouse' && event.buttons === 0) {
          end(now.pointer, false);
          return;
        }
        const by = now.x - event.clientX;
        if (!by && !now.moved) return;
        now.moved = true;
        now.width = now.from + by;
        sizeRef.current.drag(now.width);
      }}
      onPointerUp={(event) => end(event.pointerId, true)}
      onPointerCancel={(event) => end(event.pointerId, false)}
      onLostPointerCapture={(event) => end(event.pointerId, true)}
      onDoubleClick={() => size.reset()}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || drag.current) return;
        const to = chatWidthByKey(event.key, width, window.innerWidth);
        if (to === null) return;
        event.preventDefault();
        size.set(to);
      }}
    />
  );
}
