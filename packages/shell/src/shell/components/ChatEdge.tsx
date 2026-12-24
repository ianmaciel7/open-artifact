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

/** How wide the Chat of this artifact is, in this window. */
export function useChatWidth(artifactId: string): ChatWidth {
  const [chosen, setChosen] = useState(() => ({ id: artifactId, width: keptChatWidth(artifactId) }));
  const [dragged, setDragged] = useState<number | null>(null);
  const [room, setRoom] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = (): void => setRoom(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => setChosen((had) => (had.id === artifactId ? had : { id: artifactId, width: keptChatWidth(artifactId) })), [artifactId]);
  const keep = (width: number): void => {
    setDragged(null);
    setChosen({ id: artifactId, width });
    keepChatWidth(artifactId, width);
  };
  return {
    width: room < ASK_BESIDE_MIN ? null : chatFit(dragged ?? chosen.width, room),
    max: chatMaxWidth(room),
    drag: setDragged,
    set: (width) => keep(chatChosen(width, chosen.width, room)),
    reset: () => keep(CHAT_WIDTH.start),
  };
}

/** The edge of the pane with the id `controls`. */
export function ChatEdge({ controls, size, width }: { controls: string; size: ChatWidth; width: number }) {
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointer: number; x: number; from: number; width: number; moved: boolean } | null>(null);
  // The page is in a frame, which would take the pointer once over it: a layer over the window keeps it out meanwhile.
  const cover = useRef<DragCover | null>(null);
  useEffect(() => () => cover.current?.hide(), []);
  const end = (pointer: number, keep: boolean): void => {
    const now = drag.current;
    if (!now || now.pointer !== pointer) return;
    drag.current = null;
    cover.current?.hide();
    setDragging(false);
    if (keep && now.moved) size.set(now.width);
    else size.drag(null);
  };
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
      aria-valuetext={`${width} pixels`}
      title={t('chatWidthHow')}
      data-dragging={dragging ? '' : undefined}
      className="chat-edge"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        drag.current = { pointer: event.pointerId, x: event.clientX, from: width, width, moved: false };
        (cover.current ??= dragCover(document, 'col-resize')).show();
        setDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // The pointer is already gone, or cannot be kept.
        }
      }}
      onPointerMove={(event) => {
        const now = drag.current;
        if (!now || event.pointerId !== now.pointer) return;
        const by = now.x - event.clientX;
        if (!by && !now.moved) return;
        now.moved = true;
        now.width = now.from + by;
        size.drag(now.width);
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
