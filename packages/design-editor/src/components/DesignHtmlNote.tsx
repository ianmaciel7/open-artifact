import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { checkHtmlNote, htmlPosterSource, MAX_HTML_POSTER_BYTES, type CanvasNote } from '@openartifactsai/design-core';
import {
  createFloodGuard, createHeartbeat, createKeyboardGuard, EMBED_HEARTBEAT_MS,
  EMBED_STOP_MESSAGES, isEmbedPortOffer, isEmbedSaveMessage, prepareEmbedFrame,
  readEmbedPortMessage, type EmbedStopReason, type PreparedEmbedFrame,
} from '@openartifactsai/whiteboard-core/embed-runtime';
import { noteBounds } from '../lib/notes.ts';
import { useDocument } from '../state/document.ts';

type Frame = Extract<PreparedEmbedFrame, { srcDoc: string }>;
const control = 'pointer-events-auto rounded border px-3 py-1 disabled:opacity-50';
type Saved = Pick<CanvasNote, 'html' | 'htmlState' | 'htmlPoster'>;

async function readPoster(file: File): Promise<string> {
  const invalid = 'Choose a static PNG up to 512 KiB and 2048 × 2048.';
  if (file.size > MAX_HTML_POSTER_BYTES) throw new Error(invalid);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(invalid));
    reader.onerror = reader.onabort = () => reject(new Error(invalid));
    reader.readAsDataURL(file);
  });
  const poster = htmlPosterSource(url);
  if (!poster) throw new Error(invalid);
  const image = new Image();
  image.src = poster;
  try { await image.decode(); } catch { throw new Error('This PNG could not be read.'); }
  return poster;
}

/** A canvas object only runs in a user-opened modal, never on the canvas, in captures, or in Play. */
export function DesignHtmlNote({ id, note, position }: { id: string; note: CanvasNote; position: CSSProperties }) {
  const readOnly = useDocument(s => s.readOnly);
  const [open, setOpen] = useState(false);
  const title = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const { w, h } = noteBounds(note);
  const poster = useMemo(() => htmlPosterSource(note.htmlPoster), [note.htmlPoster]);
  return (
    <div data-note={id} data-note-look="dom" className="absolute flex flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border bg-white text-black"
      style={{ ...position, width: w, height: h }}>
      {poster && <img src={poster} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />}
      <strong className="relative max-w-full truncate rounded bg-white px-2">{note.title || 'HTML embed'}</strong>
      <button ref={opener} type="button" className={control + ' relative bg-white'} onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setOpen(true); }}>
        Open HTML embed
      </button>
      {open && createPortal(<EmbedDialog id={id} title={title} initial={{ html: note.html, htmlState: note.htmlState, htmlPoster: note.htmlPoster }} readOnly={readOnly}
        onClose={() => { setOpen(false); opener.current?.focus(); }} />, document.body)}
    </div>
  );
}

function EmbedDialog({ id, initial, title, readOnly, onClose }: { id: string; initial: Saved; title: string; readOnly: boolean; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const [base, setBase] = useState(initial);
  const [source, setSource] = useState(initial.html ?? '');
  const [savedState, setSavedState] = useState(initial.htmlState);
  const [poster, setPoster] = useState(initial.htmlPoster);
  const [reading, setReading] = useState(false);
  const [run, setRun] = useState<Frame>();
  const [status, setStatus] = useState('');
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);
  function save() {
    const error = checkHtmlNote({ html: source, htmlState: savedState, htmlPoster: poster });
    if (error) { setStatus(error); return; }
    let committed = false;
    useDocument.getState().updateCanvas(canvas => {
      const note = canvas.notes[id];
      if (note?.kind !== 'html' || note.html !== base.html || note.htmlState !== base.htmlState || note.htmlPoster !== base.htmlPoster) return canvas;
      committed = true;
      const next = { ...note, html: source };
      if (savedState === undefined) delete next.htmlState;
      else next.htmlState = savedState;
      if (poster === undefined) delete next.htmlPoster;
      else next.htmlPoster = poster;
      return { ...canvas, notes: { ...canvas.notes, [id]: next } };
    }, 'Edit HTML embed');
    if (committed) setBase({ html: source, htmlState: savedState, htmlPoster: poster });
    setStatus(committed ? 'Embed changes applied to the canvas.' : 'The embed changed elsewhere or is read-only. Reopen it before saving.');
  }
  function start() {
    const error = checkHtmlNote({ html: source, htmlState: savedState });
    if (error) { setStatus(error); return; }
    const prepared = prepareEmbedFrame(source, savedState);
    if ('refusal' in prepared) { setStatus(prepared.refusal); return; }
    setRun(prepared);
    setStatus('');
  }
  function exitPreview() { setRun(undefined); runButton.current?.focus(); }
  return <dialog ref={dialog} aria-labelledby={title} onCancel={e => { e.preventDefault(); onClose(); }}
    className="m-auto w-[min(46rem,calc(100vw-2rem))] max-h-[calc(100vh-2rem)] overflow-auto rounded-lg border bg-white p-4 text-black backdrop:bg-black/50"
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <h2 id={title} className="mb-3 font-semibold">HTML embed</h2>
    <label className="block">Local HTML source
      <textarea className="mt-1 block w-full rounded border p-2 font-mono" rows={6} value={source} readOnly={readOnly}
        onChange={e => { setSource(e.currentTarget.value); setSavedState(undefined); setRun(undefined); }} />
    </label>
    {!readOnly && <div className="my-3">
      <label className="block">Static PNG preview
        <input type="file" accept="image/png,.png" className="mt-1 block max-w-full" disabled={reading}
          onChange={async e => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            setReading(true);
            setStatus('');
            try { setPoster(await readPoster(file)); }
            catch (error) { setStatus(error instanceof Error ? error.message : 'This PNG could not be read.'); }
            finally { setReading(false); }
          }} />
      </label>
      <p className="my-1 text-sm">Optional manual image, shown on the canvas and in Figma page HTML. It does not update when the source runs.</p>
      {poster && <button type="button" className={control} onClick={() => setPoster(undefined)} disabled={reading}>Remove PNG preview</button>}
    </div>}
    <p className="my-2 text-sm">Runs only here and cannot load files from the network. Escape exits the preview.</p>
    <div className="flex flex-wrap gap-2">
      <button ref={runButton} type="button" className={control} onClick={run ? exitPreview : start}>{run ? 'Stop preview' : 'Run preview'}</button>
      {!readOnly && <button type="button" className={control} onClick={save} disabled={reading || (source === base.html && savedState === base.htmlState && poster === base.htmlPoster)}>Apply changes</button>}
      <button type="button" className={control} onClick={onClose}>Close</button>
    </div>
    <p role="status" className="my-2 text-sm">{status}</p>
    {run && <Preview frame={run} onExit={exitPreview}
      onStop={reason => { exitPreview(); setStatus(EMBED_STOP_MESSAGES[reason]); }}
      onState={state => { if (!useDocument.getState().readOnly && !checkHtmlNote({ html: source, htmlState: state })) setSavedState(state); }} />}
  </dialog>;
}

function Preview({ frame, onExit, onStop, onState }: { frame: Frame; onExit(): void; onStop(reason: EmbedStopReason): void; onState(state: string): void }) {
  const nodeRef = useRef<HTMLIFrameElement>(null);
  const enter = useRef<HTMLButtonElement>(null);
  const enterPreview = useRef<(() => void) | undefined>(undefined);
  const handlers = useRef({ onExit, onStop, onState });
  handlers.current = { onExit, onStop, onState };
  useLayoutEffect(() => {
    const node = nodeRef.current!;
    const flood = createFloodGuard();
    const heartbeat = createHeartbeat();
    const keyboard = createKeyboardGuard();
    let port: MessagePort | undefined;
    let loads = 0;
    let stopped = false;
    const stop = (reason: EmbedStopReason) => {
      if (stopped) return;
      stopped = true;
      node.inert = true;
      handlers.current.onStop(reason);
    };
    const onLoad = () => { if (++loads > 1) stop('navigated'); };
    function message(e: MessageEvent) {
      if (stopped || e.source !== node.contentWindow || e.origin !== 'null') return;
      if (flood.hit()) { stop('flooded'); return; }
      if (isEmbedPortOffer(e.data) && !port && e.ports[0]) {
        port = e.ports[0];
        port.onmessage = (e: MessageEvent) => {
          if (stopped) return;
          if (flood.hit()) { stop('flooded'); return; }
          const value = readEmbedPortMessage(e.data);
          if (value?.kind === 'press') keyboard.pressed(value.age, !node.inert, performance.now());
          if (value?.kind === 'echo' && heartbeat.echo(value.n)) node.inert = false;
          if (value?.kind === 'key') handlers.current.onExit();
        };
      } else if (isEmbedSaveMessage(e.data)) handlers.current.onState(e.data.state);
    }
    enterPreview.current = () => {
      if (!port || stopped || node.inert) return;
      keyboard.allow(performance.now());
      port.postMessage({ enter: true });
      node.focus();
    };
    function release() {
      keyboard.release();
      port?.postMessage({ enter: false });
    }
    const onFocus = (e: FocusEvent) => { if (e.target !== node) release(); };
    const beats = setInterval(() => {
      if (stopped) return;
      if (document.visibilityState === 'hidden') { heartbeat.rest(); return; }
      const { verdict, ping } = heartbeat.beat();
      if (verdict === 'stop') { stop('silent'); return; }
      if (verdict === 'silent') { node.inert = true; release(); enter.current?.focus(); }
      port?.postMessage({ ping });
    }, EMBED_HEARTBEAT_MS);
    let unauthorizedAt = 0;
    const poll = setInterval(() => {
      if (stopped || document.activeElement !== node || keyboard.owner) { unauthorizedAt = 0; return; }
      if (!unauthorizedAt) { unauthorizedAt = performance.now(); return; }
      if (performance.now() - unauthorizedAt < 50) return;
      unauthorizedAt = 0;
      const verdict = keyboard.settle(performance.now());
      if (verdict === 'stop') stop('keyboard');
      else if (verdict !== 'keep') enter.current?.focus();
    }, 60);
    node.addEventListener('load', onLoad);
    window.addEventListener('message', message);
    document.addEventListener('focusin', onFocus, true);
    return () => {
      stopped = true;
      enterPreview.current = undefined;
      clearInterval(beats); clearInterval(poll);
      node.removeEventListener('load', onLoad);
      window.removeEventListener('message', message);
      document.removeEventListener('focusin', onFocus, true);
      port?.close();
    };
  }, [frame]);
  return <>
    <button type="button" ref={enter} className={control} onClick={() => enterPreview.current?.()}>Enter preview</button>
    <iframe ref={nodeRef} title="Isolated HTML preview" {...frame.attributes} srcDoc={frame.srcDoc} tabIndex={-1}
      className="mt-2 block h-60 w-full rounded border bg-white" />
  </>;
}
