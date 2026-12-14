/** Window-local placement of the floating screen switcher in Prototype view. */
import { GripVertical, RotateCcw } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ChromeButton, Tip } from '@openartifactsai/editor-kit/react';
import { announce } from '../services/announce.ts';
import { StartCard } from './Toolbar.tsx';

type Point = { x: number; y: number };
const EDGE = 12;
const DEFAULT = { x: EDGE, y: EDGE };
const KEY = 'open-artifacts:design:prototype-toolbar';

function remembered(): Point {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) return value;
  } catch { /* no browser storage */ }
  return DEFAULT;
}

function remember(point: Point): void {
  try { sessionStorage.setItem(KEY, JSON.stringify(point)); } catch { /* stay local */ }
}

export function PrototypeToolbar({ compact }: { compact: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(remembered);
  const [limits, setLimits] = useState<Point | null>(null);
  const [moving, setMoving] = useState(false);
  const keyboardStart = useRef<Point | null>(null);
  const drag = useRef<{ id: number; pointer: Point; initial: Point; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);
  const instructions = useId();

  useLayoutEffect(() => {
    const element = box.current;
    const room = element?.parentElement;
    if (!element || !room) return;
    const measure = () => setLimits({
      x: Math.max(EDGE, room.clientWidth - element.offsetWidth - EDGE),
      y: Math.max(EDGE, room.clientHeight - element.offsetHeight - EDGE),
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(room);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const clamp = (p: Point): Point => ({
    x: Math.max(EDGE, Math.min(limits?.x ?? EDGE, p.x)),
    y: Math.max(EDGE, Math.min(limits?.y ?? EDGE, p.y)),
  });
  const shown = clamp(position);
  const commit = (p: Point) => { const next = clamp(p); setPosition(next); remember(next); };
  const stopKeyboard = (save: boolean) => {
    if (!keyboardStart.current) return;
    if (save) commit(shown);
    else setPosition(keyboardStart.current);
    keyboardStart.current = null;
    setMoving(false);
    announce(save ? 'Prototype toolbar position saved' : 'Prototype toolbar move cancelled');
  };
  function reset(): void {
    keyboardStart.current = null;
    setMoving(false);
    commit(DEFAULT);
    announce('Prototype toolbar reset');
  }
  function key(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      reset();
      return;
    }
    if (event.key === 'Escape' && drag.current?.moved) {
      event.preventDefault();
      event.stopPropagation();
      const current = drag.current;
      drag.current = null;
      setPosition(current.initial);
      if (event.currentTarget.hasPointerCapture(current.id)) event.currentTarget.releasePointerCapture(current.id);
      return;
    }
    if (!keyboardStart.current) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      stopKeyboard(false);
      return;
    }
    const step = event.shiftKey ? 48 : 12;
    const offsets: Record<string, Point> = {
      ArrowLeft: { x: -step, y: 0 }, ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step }, ArrowDown: { x: 0, y: step },
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    event.stopPropagation();
    setPosition(p => {
      const from = clamp(p);
      return clamp({ x: from.x + offset.x, y: from.y + offset.y });
    });
  }
  function pointerDown(event: PointerEvent<HTMLButtonElement>): void {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    if (keyboardStart.current) stopKeyboard(true);
    ignoreClick.current = false;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, pointer: { x: event.clientX, y: event.clientY }, initial: shown, moved: false };
  }
  function pointerMove(event: PointerEvent<HTMLButtonElement>): void {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.pointer.x;
    const dy = event.clientY - current.pointer.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    current.moved = true;
    ignoreClick.current = true;
    setPosition(clamp({ x: current.initial.x + dx, y: current.initial.y + dy }));
  }
  function pointerEnd(event: PointerEvent<HTMLButtonElement>, cancelled: boolean): void {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) return;
    if (cancelled) setPosition(current.initial);
    else commit({ x: current.initial.x + event.clientX - current.pointer.x, y: current.initial.y + event.clientY - current.pointer.y });
  }

  return (
    <div ref={box} data-focus-region="top" data-testid="dc-prototype-toolbar" className="pointer-events-none absolute flex max-w-[calc(100%-24px)] gap-1" style={{ left: shown.x, top: shown.y }}>
      <StartCard compact={compact} before={<>
        <Tip label="Move toolbar · Home resets">
          <ChromeButton square data-prototype-grip="" aria-label="Move prototype toolbar" aria-describedby={instructions} aria-pressed={moving}
            className="touch-none cursor-grab active:cursor-grabbing"
            onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={e => pointerEnd(e, false)}
            onPointerCancel={e => pointerEnd(e, true)} onLostPointerCapture={e => pointerEnd(e, true)}
            onKeyDown={key} onBlur={() => stopKeyboard(true)}
            onClick={event => {
              if (event.detail && ignoreClick.current) { ignoreClick.current = false; return; }
              if (keyboardStart.current) { stopKeyboard(true); return; }
              keyboardStart.current = shown;
              setMoving(true);
              announce('Use the arrow keys to move the prototype toolbar');
            }}>
            <GripVertical className="size-4" aria-hidden />
          </ChromeButton>
        </Tip>
      </>} after={
        <Tip label="Reset toolbar position">
          <ChromeButton square aria-label="Reset prototype toolbar position" onClick={reset}>
            <RotateCcw className="size-4" aria-hidden />
          </ChromeButton>
        </Tip>
      } />
      <span id={instructions} className="sr-only">Drag to move. Press Enter then use arrow keys to move, Enter to save, Escape to cancel or Home to reset.</span>
    </div>
  );
}
