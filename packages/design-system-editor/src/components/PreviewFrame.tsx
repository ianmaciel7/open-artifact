/**
 * A live component preview: `components/<Comp>/preview.html` in its own
 * sandboxed frame, with the system loaded first — the tokens (compiled
 * from the working copy, so token edits show at once), `bundle.css`, the
 * libraries and `bundle.js`.
 *
 * The frame is sandboxed like a design board (`allow-scripts
 * allow-same-origin`): previews are written into this project by the same
 * agent as everything else, and browsers refuse loopback requests from an
 * opaque-origin `srcdoc` frame, so without the page's origin a preview could
 * not load the bundle, fonts or images from the local type server. It
 * reports uncaught errors by `postMessage`, which the card shows with a fix
 * button.
 * Frames mount when scrolled near and stay mounted.
 */

import { AlertTriangle } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cdnLibraryUrl, compileTokensCss, parseCardMarker, type Library } from '@openartifactsai/design-system-core';
import { Button, cn } from '@openartifactsai/ui';
import { useModel, type SystemModel } from '../state/model.ts';
import { projectUrl } from '../lib/color.ts';
import { askToFixPreview } from '../services/agent.ts';
import { useView } from '../state/view.ts';
import { useFiles } from '../state/files.ts';
import { useHostedFonts } from '../services/fonts.ts';
import { liveScript, LivePropsLink } from '../lib/live-props.ts';
import { PreviewDocuments, PreviewErrorGate, previewErrorScript } from '../lib/preview-errors.ts';
import { PREVIEW_FOCUS_HOLD } from '../lib/preview-focus.ts';
import { previewFrameState, previewMarkup } from '../lib/preview-frame-state.ts';

/** A library's script: its file, else the pinned CDN build of React 16–18 at an exact version, else none. */
function libraryUrl(library: Library): string | null {
  if (library.file) return projectUrl(library.file);
  return cdnLibraryUrl(library);
}

/** Escapes text for an attribute. */
const attr = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The `srcdoc` of a preview. */
function previewDocument(component: string, preview: string, head: string, id: string): string {
  const base = `<base href="${attr(projectUrl(`components/${component}/`))}">`;
  const report = previewErrorScript(id);
  const reset = '<style>html,body{margin:0}</style>';
  const inject = `${base}${report}${PREVIEW_FOCUS_HOLD}${reset}${head}`;
  const body = previewMarkup(preview);
  const match = /<head(\s[^>]*)?>/i.exec(body);
  if (match) return `${body.slice(0, match.index + match[0].length)}${inject}${body.slice(match.index + match[0].length)}`;
  return `<!doctype html><html><head><meta charset="utf-8">${inject}</head><body>${body}</body></html>`;
}

/** The head every preview loads, per model and hosted fonts (a string, so frames only reload when it really changes). */
const heads = new WeakMap<SystemModel, Map<string, string>>();

/** What every preview loads before its own markup. */
export function useSystemHead(): string {
  const model = useModel();
  const hosted = useHostedFonts((s) => s.urls);
  const selected = useView((s) => s.theme);
  const theme = model.tokens.themes.find((t) => t.id === selected)?.id ?? model.tokens.themes[0]!.id;
  const fontsKey = Object.values(hosted).sort().join(' ');
  let byFonts = heads.get(model);
  if (!byFonts) heads.set(model, (byFonts = new Map()));
  const key = `${theme}:${fontsKey}`;
  let head = byFonts.get(key);
  if (head === undefined) {
    const { tokens, index, files } = model;
    const css = compileTokensCss(tokens, { fontUrl: (file) => projectUrl(file) }).replace(/<\/style/gi, '<\\/style');
    // A content version in the URL reloads frames when the agent rewrites a file.
    const listing = useFiles.getState().listing;
    const versioned = (path: string): string => `${projectUrl(path)}?v=${(listing[path]?.hash ?? '').slice(0, 12)}`;
    const parts = [`<script>document.documentElement.dataset.theme=${JSON.stringify(theme)}</script><style>${css}</style>`];
    // Hosted (Google) families the tokens name.
    for (const url of fontsKey ? fontsKey.split(' ') : []) parts.push(`<link rel="stylesheet" href="${attr(url)}">`);
    if (files.has('components/bundle.css')) parts.push(`<link rel="stylesheet" data-oa-preview-dependency="components/bundle.css" href="${attr(versioned('components/bundle.css'))}">`);
    for (const library of index.libraries) {
      const url = library.file ? versioned(library.file) : libraryUrl(library);
      if (url) parts.push(`<script data-oa-preview-dependency="component library" src="${attr(url)}"></script>`);
    }
    if (files.has('components/bundle.js')) parts.push(`<script data-oa-preview-dependency="components/bundle.js" src="${attr(versioned('components/bundle.js'))}"></script>`);
    head = parts.join('');
    byFonts.clear();
    byFonts.set(key, head);
  }
  return head;
}

let nextId = 0;

export interface PreviewFrameProps {
  component: string;
  /** Layout width the preview was designed at (scaled down to fit). */
  designWidth?: number;
  /** Height at the design width. */
  height?: number;
  className?: string;
  /** Mount right away instead of when scrolled near. */
  eager?: boolean;
}

/** One preview. */
export function PreviewFrame({ component, designWidth, height, className, eager = false }: PreviewFrameProps) {
  const preview = useFiles((s) => s.texts[`components/${component}/preview.html`]);
  const head = useSystemHead();
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [visible, setVisible] = useState(eager);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const id = useMemo(() => `preview-${++nextId}`, []);
  const marker = preview ? parseCardMarker(preview) : null;
  const layoutWidth = designWidth ?? marker?.width;
  const minHeight = height ?? marker?.height ?? 120;
  const [contentHeight, setContentHeight] = useState(0);
  const { hasPreview, shouldMount, rowHeight } = previewFrameState(preview, visible, minHeight, contentHeight);
  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => () => observer.current?.disconnect(), []);
  const fit = () => {
    observer.current?.disconnect();
    const body = frame.current?.contentDocument?.body;
    if (!body) return;
    const measure = () => {
      // A body that is no longer the frame's (the markup was replaced or removed) says nothing.
      if (frame.current?.contentDocument?.body !== body) return;
      const bottom = Math.ceil(body.getBoundingClientRect().height);
      setContentHeight(Math.min(4000, bottom));
    };
    observer.current = new ResizeObserver(measure);
    observer.current.observe(body);
    measure();
  };

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    setWidth(element.clientWidth);
    if (eager) return () => resize.disconnect();
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          seen.disconnect();
        }
      },
      { rootMargin: '400px' },
    );
    seen.observe(element);
    return () => {
      resize.disconnect();
      seen.disconnect();
    };
  }, [eager]);

  // Each document the frame loads has its own id, so an error the replaced one posted late is not shown.
  // The frame is only in the page while the card has a width: at width 0 there is no document (nor error),
  // and the frame mounted again loads a new one; a resize keeps the document.
  const documents = useMemo(() => new PreviewDocuments(id, previewDocument), [id]);
  const doc = documents.current({ preview: preview && shouldMount ? preview : null, width, component, head });
  const srcDoc = doc?.srcDoc ?? null;
  const errors = useMemo(() => new PreviewErrorGate(), []);
  // At commit, before any message the old document left queued is handled.
  useLayoutEffect(() => {
    errors.load(doc?.id ?? null);
    setError(null);
  }, [errors, doc]);
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow) return;
      const failure = errors.receive(event.data);
      if (failure !== null) setError(failure);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [errors]);
  // Markup that is gone takes its measured height with it.
  useEffect(() => {
    if (hasPreview) return;
    observer.current?.disconnect();
    setContentHeight(0);
  }, [hasPreview]);

  const scale = layoutWidth && width ? Math.min(1, width / layoutWidth) : 1;
  const frameWidth = layoutWidth && width ? layoutWidth : width;

  return (
    <div ref={box} className={cn('relative w-full overflow-hidden bg-surface', className)} style={{ height: rowHeight * scale }}>
      {srcDoc ? (
        <iframe
          ref={frame}
          title={`${component} preview`}
          sandbox="allow-scripts allow-same-origin"
          onLoad={fit}
          srcDoc={srcDoc}
          className="absolute left-0 top-0 block border-0"
          style={{ width: frameWidth, height: rowHeight, transform: `scale(${scale})`, transformOrigin: '0 0' }}
        />
      ) : null}
      {!hasPreview ? <div className="flex size-full items-center justify-center text-[12px] text-fg-subtle">No preview</div> : null}
      {error ? (
        <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-lg bg-surface/95 px-2 py-1.5 text-[12px] text-fg shadow-popup">
          <AlertTriangle className="size-3.5 shrink-0 text-danger" />
          <span className="min-w-0 flex-1 truncate" title={error}>
            {error}
          </span>
          <Button size="sm" onClick={() => void askToFixPreview(component, error)}>
            Ask agent to fix
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A component rendered from the bundle with the given props (the live
 * props popover): the frame loads once per system head and re-renders on
 * each props change by message, without a reload. Props that change while
 * a document loads are sent once it says it is ready (`LivePropsLink`).
 */
export function LivePropsFrame({ component, props, height = 160, className }: { component: string; props: Record<string, unknown>; height?: number; className?: string }) {
  const head = useSystemHead();
  const namespace = useModel().index.namespace;
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useMemo(() => `live-${++nextId}`, []);
  const latest = useRef(props);
  latest.current = props;
  // Each document the frame loads has its own id, so the page ignores what an older one says.
  const generation = useRef(0);
  // The first props go in the document; later ones by message, once the document listens.
  const doc = useMemo(() => {
    const docId = `${id}.${++generation.current}`;
    const written = latest.current;
    return { id: docId, props: written, srcDoc: previewDocument(component, `<div id="root" style="padding:16px"></div>${liveScript(namespace, component, written, docId)}`, head, docId) };
  }, [component, namespace, head, id]);
  const link = useMemo(() => new LivePropsLink((message) => frame.current?.contentWindow?.postMessage(message, '*')), []);
  useLayoutEffect(() => {
    link.load(doc.id, doc.props);
    setError(null);
  }, [link, doc]);
  useEffect(() => {
    setError(null);
    link.update(props);
  }, [link, props]);
  // Listening from the commit on, so a document that loads at once is still heard saying it is ready.
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow) return;
      const failure = link.receive(event.data);
      if (failure) setError(failure.error);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [link]);
  return (
    <div className={cn('relative', className)}>
      <iframe ref={frame} title={`${component} with live props`} sandbox="allow-scripts allow-same-origin" srcDoc={doc.srcDoc} className="block w-full border-0 bg-surface" style={{ height }} />
      {error ? (
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-danger/10 px-2 py-1 text-[11px] text-danger">
          <AlertTriangle className="size-3 shrink-0" />
          <span className="truncate">{error}</span>
        </div>
      ) : null}
    </div>
  );
}
