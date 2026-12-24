/**
 * Copy as PNG / SVG / HTML: captures one rendered element of an artboard.
 *
 * SVG is a real vector drawing (dom-to-svg: boxes, text and images as SVG
 * shapes, no `<foreignObject>`), so it pastes into design tools. PNG captures
 * at 2×, using browser paint for CSS masks and SVG symbols. HTML copies the element
 * with its computed styles inlined (trimmed against browser defaults).
 *
 * `pageImage` (export-kit) draws a whole artboard (exports, and the canvas's
 * snapshots). Every picture carries the web fonts its document uses, inlined
 * (`embeddedFontCss`): a picture is drawn apart from the page and cannot
 * load them itself.
 */

import { blobToDataUrl, browserDrawing, captureHtml, cleanSvg, cssUrls, documentFonts, elementOutline, elementSvg, needsBrowserPaint, outlineReach, rasterize, SVG_NS } from '@openartifactsai/export-kit';
import { canWriteClipboard, writeClipboard } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView, type ElementSelection } from '../state/view.ts';
import { lostPicturesNotice } from '../lib/export-notices.ts';
import { lendStyle } from '../lib/lent-style.ts';
import { frameOf } from './frames.ts';
import { maybeSession } from './session.ts';

export type CaptureFormat = 'png' | 'svg' | 'html';

const TID_ATTRIBUTE = 'data-dc-tpl';
const MAX_HTML = 8 * 1024 * 1024;

/** Drawing a whole artboard and its standalone HTML live in export-kit (the Data editor's PDF uses them too). */
export { captureLimits, pageImage, standaloneHtml } from '@openartifactsai/export-kit';

/** True when exactly one element or one artboard is selected. */
export function canCaptureSelection(): boolean {
  const { selection } = useView.getState();
  if (selection.kind === 'elements') return selection.items.length === 1;
  return selection.kind === 'objects' && selection.boards.length === 1 && selection.notes.length === 0;
}

/** True when the formats can go on the clipboard (by the browser, or the Shell framing the editor). */
export function canCopyAs(): boolean {
  return canWriteClipboard(maybeSession()?.shell);
}

/**
 * The rendered element of a selected template element (the clicked
 * instance; inside an SVG, its outermost `<svg>`). `descend` steps into
 * component boundaries, which render as `display: contents`; `svg` takes a
 * shape's outermost `<svg>`.
 */
export function liveElementOf(board: string, item: ElementSelection, { descend = true, svg = true } = {}): Element | null {
  const doc = frameOf(board)?.contentDocument;
  if (!doc) return null;
  const instances = doc.querySelectorAll(`[${TID_ATTRIBUTE}="${item.tid}"]`);
  let element: Element | null = instances[item.instance] ?? instances[0] ?? null;
  if (!element) return null;
  if (descend) while (element && element.ownerDocument.defaultView!.getComputedStyle(element).display === 'contents') element = element.firstElementChild;
  if (!element) return null;
  if (svg) for (let up = element.parentElement; up; up = up.parentElement) if (up.namespaceURI === SVG_NS && up.tagName.toLowerCase() === 'svg') element = up;
  return element;
}

/** The rendered element of the single selected element, or a selected artboard's page. */
export function selectedLiveElement(): Element | null {
  const { selection } = useView.getState();
  // A whole artboard: its page.
  if (selection.kind === 'objects' && selection.boards.length === 1 && !selection.notes.length) return frameOf(selection.boards[0]!)?.contentDocument?.body ?? null;
  if (selection.kind !== 'elements' || selection.items.length !== 1) return null;
  return liveElementOf(selection.board, selection.items[0]!);
}

let captures: Promise<unknown> = Promise.resolve();

/**
 * Runs a drawing of the page after those before it: one lends an element a style and takes it back, which another at the
 * same time (a copy and a download) would draw, or keep as the element's own.
 */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const turn = captures.then(run);
  captures = turn.catch(() => undefined);
  return turn;
}

/** Runs a capture, in its turn, with the element's own placement transforms neutralised. */
function withoutTransform<T>(element: Element, run: () => Promise<T>): Promise<T> {
  return inTurn(() => neutralised(element, run));
}

async function neutralised<T>(element: Element, run: () => Promise<T>): Promise<T> {
  const style = (element as HTMLElement).style;
  if (!style) return run();
  const saved = ['transform', 'rotate', 'scale', 'translate'].map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const);
  for (const [name] of saved) style.setProperty(name, 'none', 'important');
  try {
    return await run();
  } finally {
    for (const [name, value, priority] of saved) {
      if (value) style.setProperty(name, value, priority);
      else style.removeProperty(name);
    }
  }
}


/** How far an element's outline reaches past its box: a copy of the element grows by as much on each side. A whole artboard's page does not. */
function outlineRoom(element: Element): number {
  return element === element.ownerDocument.body ? 0 : outlineReach(elementOutline(element));
}

/**
 * Runs a drawing of a whole page with its root as a browser shows it. On a page the root's (or the body's) background
 * fills the window, and what the root hides is what leaves the window; drawn as shapes, both would be the root's own
 * box, which is as tall as what flows in it: nothing, for a page of placed layers. So would what the body hides, which a
 * browser takes for the window's too.
 */
async function asCanvas<T>(page: Document, height: number, run: () => Promise<T>): Promise<T> {
  const { documentElement: root, body } = page;
  const paint = (element: Element) => {
    const style = page.defaultView!.getComputedStyle(element);
    return { image: style.backgroundImage, color: style.backgroundColor, style };
  };
  const own = paint(root);
  const from = own.image === 'none' && /^(transparent|rgba\(.*, 0\))$/.test(own.color) ? paint(body).style : null;
  const takeBack = [
    lendStyle(root, () => {
      if (from) for (const name of ['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat', 'background-origin', 'background-clip']) root.style.setProperty(name, from.getPropertyValue(name), 'important');
      root.style.setProperty('overflow', 'visible', 'important');
      root.style.setProperty('scrollbar-width', 'none', 'important');
      root.style.setProperty('min-height', `${height}px`, 'important');
    }),
    lendStyle(body, () => {
      if (from) body.style.setProperty('background', 'none', 'important');
      body.style.setProperty('overflow', 'visible', 'important');
    }),
  ];
  try {
    return await run();
  } finally {
    for (const back of takeBack) back();
  }
}

/** What {@link captureSvg} draws besides the element. */
interface SvgCapture {
  /** The fonts the drawing carries (one that is rasterized); none by default, and no address of one either. */
  fontCss?: string;
  /** The element is a whole artboard's page: the drawing is the artboard, this big, with the page's background. */
  artboard?: { width: number; height: number };
}

/** The element as SVG markup and its size (its outline included), and how many of its pictures could not be read. */
export function captureSvg(element: Element, { fontCss = '', artboard }: SvgCapture = {}): Promise<{ svg: string; width: number; height: number; lost: number }> {
  const draw = async (target: Element, area: { x: number; y: number; width: number; height: number }) => {
    const doc = await elementSvg(target, area, { fontCss });
    const root = doc.documentElement;
    cleanSvg(root);
    root.setAttribute('width', String(Math.round(area.width * 100) / 100));
    root.setAttribute('height', String(Math.round(area.height * 100) / 100));
    for (const node of [...root.childNodes]) if (node.nodeType === Node.COMMENT_NODE) node.remove();
    const lost = [...root.querySelectorAll('image')].filter((image) => !image.getAttribute('href') && !image.getAttribute('xlink:href')).length;
    return { svg: new XMLSerializer().serializeToString(doc), width: area.width, height: area.height, lost };
  };
  if (artboard) {
    const page = element.ownerDocument;
    // From its top, also while its content is scrolled on the canvas.
    return inTurn(() => asCanvas(page, artboard.height, () => draw(page.documentElement, { x: -page.defaultView!.scrollX, y: -page.defaultView!.scrollY, ...artboard })));
  }
  return withoutTransform(element, () => {
    const rect = element.getBoundingClientRect();
    const room = outlineRoom(element);
    return draw(element, { x: rect.x - room, y: rect.y - room, width: rect.width + room * 2, height: rect.height + room * 2 });
  });
}

/** The size of the artboard a selection takes whole; undefined for an element of one. */
function selectedArtboard(): { width: number; height: number } | undefined {
  const { selection } = useView.getState();
  const entry = selection.kind === 'objects' ? useDocument.getState().canvas.boards[selection.boards[0]!] : undefined;
  return entry && { width: entry.w, height: entry.h };
}

/** The element as a PNG; `onLost` hears how many of its pictures could not be read. */
async function selectionPng(element: Element, onLost: (lost: number) => void): Promise<Blob> {
  const fonts = await documentFonts(element.ownerDocument);
  if (needsBrowserPaint(element)) {
    try {
      return await withoutTransform(element, async () => {
        const { width, height } = element.getBoundingClientRect();
        const room = Math.ceil(outlineRoom(element));
        return rasterize(await browserDrawing(element, width, height, 0, fonts.css, undefined, room), width + room * 2, height + room * 2);
      });
    } catch { /* Fall back to native SVG shapes when foreignObject is unavailable. */ }
  }
  const { svg, width, height, lost } = await captureSvg(element, { fontCss: fonts.css });
  if (width < 1 || height < 1) throw new Error('The element has no size.');
  onLost(lost);
  return rasterize(svg, width, height);
}


/** The extension paints a centred SVG mask at its intrinsic size. Give fitted
 * masks that size in the asset itself, keeping the paths and the CSS mask. */
export async function captureFigmaHtml(element: Element): Promise<string> {
  const html = await captureHtml(element, 'figma');
  if (!html.includes('mask-image:')) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll<HTMLElement>('[style*="mask-image:"]')) {
    const style = node.style;
    if (style.maskSize !== 'contain' || style.maskRepeat !== 'no-repeat' || style.maskPosition !== '50% 50%') continue;
    const urls = cssUrls(style.maskImage);
    if (urls.length !== 1 || !urls[0]!.url.startsWith('data:image/svg+xml')) continue;
    const w = parseFloat(style.width), h = parseFloat(style.height);
    if (!(w > 0 && h > 0) || !style.width.endsWith('px') || !style.height.endsWith('px')) continue;
    try {
      const data = await (await fetch(urls[0]!.url)).text();
      const svg = new DOMParser().parseFromString(data, 'image/svg+xml').documentElement;
      if (svg.localName !== 'svg') continue;
      const sw = svg.getAttribute('width'), sh = svg.getAttribute('height');
      if (!sw || !sh || !/^\d+(?:\.\d+)?(?:px)?$/.test(sw) || !/^\d+(?:\.\d+)?(?:px)?$/.test(sh)) continue;
      const intrinsicW = parseFloat(sw), intrinsicH = parseFloat(sh);
      if (!intrinsicH || Math.abs(intrinsicW / intrinsicH - w / h) > 0.0001) continue;
      if (!svg.hasAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${intrinsicW} ${intrinsicH}`);
      svg.setAttribute('width', String(w));
      svg.setAttribute('height', String(h));
      const url = await blobToDataUrl(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
      style.maskImage = `url("${url}")`;
    } catch {
      // Leave any mask we cannot resize in its original embedded form.
    }
  }
  return template.innerHTML;
}

/* --------------------------------- command -------------------------------- */

let busy = false;

/** Copies the single selected element in a format. */
export async function copyAs(format: CaptureFormat): Promise<void> {
  if (busy) {
    toast.add({ title: 'Still copying…' });
    return;
  }
  const element = selectedLiveElement();
  if (!element) {
    toast.add({ title: `Select just one element to copy it as ${format.toUpperCase()}` });
    return;
  }
  if (!canCopyAs()) {
    toast.add({ title: 'This browser cannot copy images or markup to the clipboard.' });
    return;
  }
  busy = true;
  let missing = 0;
  const onLost = (lost: number): void => void (missing = lost);
  // Start the clipboard write on the press; the content can finish later. Where
  // the browser keeps the clipboard from the framed editor, the Shell writes it.
  const content: Promise<Blob | string> = format === 'png' ? selectionPng(element, onLost)
    : format === 'svg' ? captureSvg(element, { artboard: selectedArtboard() }).then(({ svg, lost }) => {
      onLost(lost);
      return svg;
    })
      : captureHtml(element).then((html) => {
        if (!html.trim()) throw new Error('The element is empty.');
        if (html.length > MAX_HTML) throw new Error('The element is too large to copy as HTML.');
        return html;
      });
  const as = (type: string): Promise<Blob> => {
    const blob = content.then((value) => (value instanceof Blob ? value : new Blob([value], { type })));
    blob.catch(() => undefined); // reported below, from `content`
    return blob;
  };
  const items: Record<string, Promise<Blob>> = format === 'png' ? { 'image/png': as('image/png') }
    : format === 'svg' ? { 'text/plain': as('text/plain'), ...(typeof ClipboardItem === 'undefined' || ClipboardItem.supports?.('image/svg+xml') ? { 'image/svg+xml': as('image/svg+xml') } : {}) }
      : { 'text/html': as('text/html'), 'text/plain': as('text/plain') };
  try {
    await writeClipboard(items, maybeSession()?.shell);
    toast.add({ title: `Copied as ${format.toUpperCase()}`, ...(missing ? { description: lostPicturesNotice(missing) } : {}) });
  } catch (error) {
    // Say what went wrong with the content, rather than how the clipboard took it.
    const reason = await content.then(() => error, (failure: unknown) => failure);
    toast.add({ title: `Couldn’t copy as ${format.toUpperCase()}`, description: reason instanceof Error ? reason.message : String(reason) });
  } finally {
    busy = false;
  }
}
