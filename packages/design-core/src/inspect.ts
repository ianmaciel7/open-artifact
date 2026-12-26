/**
 * `inspect`: one artboard read by element, for an agent. The tree comes from the artboard's own source (its
 * template), so it needs no browser: every element with the address the view context uses for a selection
 * (`File.dc.html#tid:path`), its tag, kind, words, class and written style. Where a browser drew the artboard, each
 * element also gets its box in artboard pixels, and the element asked for gets its computed style; both come from the
 * board runtime the editor's own inspector reads (`window.__dc`), so the two never disagree.
 */

import {
  attributeValue, clip, elementChildren, elementKind, elementLabel, elementPath, encodeBoardName, formatAddress, parseAddress, parseDcDocument,
  parseTemplate, resolveElement, type ElementKind, type HtmlElement, type TemplateModel,
} from '@openartifactsai/dc';

/** Limits of one answer. */
export const INSPECT_LIMITS = {
  /** Elements listed. */
  elements: 400,
  /** Levels below the element asked for (or below the artboard). */
  depth: 12,
  /** Characters of a class or a written style kept. */
  written: 300,
  /** Characters of a computed value kept. */
  computed: 200,
} as const;

/** A box in artboard pixels, from the artboard's top left corner. */
export interface InspectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One element of the tree. */
export interface InspectNode {
  /** `File.dc.html#tid:path`, as `context` gives a selection; `null` when the grammar cannot write it. */
  address: string | null;
  tag: string;
  kind: ElementKind;
  /** Its words, cut short (an image: its `alt`). */
  label?: string;
  class?: string;
  /** The style written on it in the source, not the computed one. */
  style?: string;
  /** Measured: its box (the first one, for an element a loop repeats). */
  box?: InspectBox;
  /** Measured: how many times a loop drew it, when not once. */
  drawn?: number;
  children?: InspectNode[];
  /** Children left out: by `depth`, or by the limit on elements. */
  more?: number;
}

/** What to read, and the tree as the source gives it. */
export interface InspectPlan {
  board: string;
  /** The elements asked for: the artboard's top elements, or the one `element` names. */
  tree: InspectNode[];
  /** The tid of every element in `tree`, in tree order. */
  tids: number[];
  /** The tid of the element `element` names, or `null`. */
  target: number | null;
  /** Elements in the whole artboard. */
  total: number;
  /** Some elements were left out (see each node's `more`). */
  truncated: boolean;
}

/** An `element` or `depth` that cannot be read; its message says what to change. */
export class InspectArgsError extends Error {}

/** Tags that draw nothing an agent places or styles; what they hold is left out with them (`helmet`: the head's own). */
const SKIPPED = new Set(['script', 'style', 'helmet']);

function depthOf(value: unknown): number {
  if (value === undefined) return INSPECT_LIMITS.depth;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > INSPECT_LIMITS.depth) {
    throw new InspectArgsError(`depth is a whole number of levels, 0 to ${INSPECT_LIMITS.depth}.`);
  }
  return value;
}

function targetOf(model: TemplateModel, board: string, value: unknown): HtmlElement | null {
  if (value === undefined) return null;
  const address = typeof value === 'string' ? parseAddress(value) : null;
  if (!address) throw new InspectArgsError('element is an address as context and inspect give it: File.dc.html#tid:path (Main.dc.html#4:0/1).');
  if (address.file !== encodeBoardName(board)) throw new InspectArgsError(`element ${JSON.stringify(value)} is of another artboard than ${board}.`);
  const element = resolveElement(model, address.tid, address.path);
  if (!element) throw new InspectArgsError(`element ${JSON.stringify(value)} is not in ${board} as it is now: the artboard changed. Call inspect without element for its addresses.`);
  return element;
}

/**
 * The tree of artboard `board` (its path under `project/`) from its `source`, and what a browser is to measure.
 * Throws {@link InspectArgsError} for an `element` that is not an address of this artboard as it is now, or a `depth`
 * out of range.
 */
export function planInspect(board: string, source: string, args: { element?: unknown; depth?: unknown } = {}): InspectPlan {
  const model = parseTemplate(parseDcDocument(source).template?.text ?? '');
  const depth = depthOf(args.depth);
  const target = targetOf(model, board, args.element);
  const tids: number[] = [];
  let truncated = false;
  const drawn = (element: HtmlElement): HtmlElement[] => elementChildren(element).filter((child) => !SKIPPED.has(child.tag));
  const nodeOf = (element: HtmlElement, level: number): InspectNode => {
    const tid = model.tidOf.get(element)!;
    tids.push(tid);
    const label = elementLabel(element);
    const written = (name: string): string | undefined => {
      const value = attributeValue(element, name)?.replace(/\s+/g, ' ').trim();
      return value ? (value.length > INSPECT_LIMITS.written ? `${value.slice(0, INSPECT_LIMITS.written - 1)}…` : value) : undefined;
    };
    const node: InspectNode = { address: formatAddress(board, tid, elementPath(model, element)), tag: element.tag, kind: elementKind(element) };
    if (label) node.label = clip(label);
    const cls = written('class');
    if (cls) node.class = cls;
    const style = written('style');
    if (style) node.style = style;
    const kids = drawn(element);
    if (!kids.length) return node;
    const children: InspectNode[] = [];
    if (level < depth) {
      for (const kid of kids) {
        if (tids.length >= INSPECT_LIMITS.elements) break;
        children.push(nodeOf(kid, level + 1));
      }
    }
    if (children.length) node.children = children;
    if (children.length < kids.length) {
      node.more = kids.length - children.length;
      truncated = true;
    }
    return node;
  };
  const count = (list: HtmlElement[]): number => list.reduce((sum, element) => (SKIPPED.has(element.tag) ? sum : sum + 1 + count(elementChildren(element))), 0);
  const tops = target ? [target] : elementChildren(model.nodes).filter((element) => !SKIPPED.has(element.tag));
  const tree: InspectNode[] = [];
  for (const top of tops) {
    if (tids.length >= INSPECT_LIMITS.elements) {
      truncated = true;
      break;
    }
    tree.push(nodeOf(top, 0));
  }
  return { board, tree, tids, target: target ? model.tidOf.get(target)! : null, total: count(elementChildren(model.nodes)), truncated };
}

/**
 * The page expression that measures a plan in the Design editor: the artboard's live frame (`iframe[data-board]`,
 * components/BoardFrame.tsx) and its runtime's `rects`, `size` and `inspect`. `null` while the artboard does not run.
 */
export function inspectRead(plan: Pick<InspectPlan, 'board' | 'tids' | 'target'>): string {
  return `(() => {
  const frames = [...document.querySelectorAll('iframe[data-board]')].filter((el) => el.getAttribute('data-board') === ${JSON.stringify(plan.board)});
  if (frames.length !== 1) return null;
  let dc;
  try { dc = frames[0].contentWindow && frames[0].contentWindow.__dc; } catch { return null; }
  if (!dc) return null;
  const size = dc.size();
  const target = ${plan.target === null ? 'null' : `dc.inspect(${plan.target})`};
  return { rects: dc.rects(${JSON.stringify(plan.tids)}), width: size && size.width, height: size && size.height, computed: target ? target.computed : null };
})()`;
}

/** Computed values that say nothing: what the browser gives an element nobody styled. */
const INERT = new Set(['', 'none', 'normal', 'auto', '0px', 'static', 'visible', 'rgba(0, 0, 0, 0)', '0px 0px', '0s']);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const round = (value: number): number => Math.round(value * 10) / 10;

function boxOf(value: unknown): InspectBox | null {
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { x: round(x as number), y: round(y as number), width: round(width as number), height: round(height as number) };
}

/** What `inspect` answers. */
export interface InspectResult {
  board: string;
  /** True when a browser drew the artboard: boxes, and the computed style of `element`, are there. */
  measured: boolean;
  /** With `measured: false`: why, and what still holds. */
  unavailable?: string;
  /** Measured: the artboard's own size, px. */
  size?: { width: number; height: number };
  elements: number;
  truncated: boolean;
  tree: InspectNode[];
  /** Measured, with `element`: its computed style, without the values every unstyled element has. */
  computed?: Record<string, string>;
}

/**
 * The plan with what the page read (the value of {@link inspectRead}), or without it: `read` that is not such a
 * value, or `unavailable` given, answers the tree alone and says why nothing was measured. What the page gives is page
 * data: only numbers and short strings are kept.
 */
export function inspectResult(plan: InspectPlan, read: unknown, unavailable?: string): InspectResult {
  const base = { board: plan.board, elements: plan.total, truncated: plan.truncated };
  if (unavailable !== undefined || !isRecord(read) || !isRecord(read.rects)) {
    return { ...base, measured: false, unavailable: unavailable ?? 'The artboard was not running when it was read, so nothing was measured. The tree is from its source.', tree: plan.tree };
  }
  const rects = read.rects;
  // An answer that is not whole measures nothing: the board gives a list for every element asked (empty when it is
  // not drawn), each entry a box of finite numbers, and its own size. Anything less is not passed off as measured.
  const sized = [read.width, read.height].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  const whole = sized && plan.tids.every((tid) => Object.hasOwn(rects, tid) && Array.isArray(rects[tid]) && (rects[tid] as unknown[]).every((entry) => boxOf(entry) !== null));
  if (!whole) {
    return { ...base, measured: false, unavailable: 'The artboard answered with incomplete measures, so none are given. The tree is from its source; call again.', tree: plan.tree };
  }
  let next = 0;
  const measure = (node: InspectNode): InspectNode => {
    const tid = plan.tids[next++]!;
    const list = Array.isArray(rects[tid]) ? (rects[tid] as unknown[]) : [];
    const box = boxOf(list[0]);
    const { children, more, ...own } = node;
    const out: InspectNode = { ...own };
    if (box) out.box = box;
    if (list.length !== 1) out.drawn = list.length;
    if (children) out.children = children.map(measure);
    if (more !== undefined) out.more = more;
    return out;
  };
  const tree = plan.tree.map(measure);
  const result: InspectResult = { ...base, measured: true, tree, size: { width: round(read.width as number), height: round(read.height as number) } };
  if (plan.target !== null && isRecord(read.computed)) {
    const computed: Record<string, string> = {};
    for (const [name, value] of Object.entries(read.computed)) {
      if (typeof value !== 'string' || !/^[a-z-]{1,40}$/.test(name)) continue;
      const clean = value.trim();
      if (!INERT.has(clean)) computed[name] = clean.length > INSPECT_LIMITS.computed ? `${clean.slice(0, INSPECT_LIMITS.computed - 1)}…` : clean;
    }
    result.computed = computed;
  }
  return result;
}
