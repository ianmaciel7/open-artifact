/**
 * Experimental, isolated Page draft primitive (#389).
 * Not a host capability or a durable editor. The trusted preview host must establish the
 * separate, sandboxed draft and authorize the caller before creating this controller.
 * Never attach to a live artifact, real data, a parent document or a production frame.
 * Only inert, complete text and hex color operations are supported in this slice.
 */
export const DRAFT_INDICATOR_CSS = `/* Preview-only indicator: never include this rule in artifact source or the live frame. */
[data-oa-draft-changed="true"] {
  outline: 2px solid #3b82f6;
  outline-offset: 3px;
  animation: oa-draft-highlight 700ms ease-out both;
}
@keyframes oa-draft-highlight {
  0%, 65% { outline-color: #3b82f6; }
  100% { outline-color: transparent; }
}
@media (prefers-reduced-motion: reduce) {
  [data-oa-draft-changed="true"] { animation: none; }
}
`;

export type DraftOperation =
  | { kind: 'text'; target: string; value: string }
  | { kind: 'color'; target: string; property: 'color' | 'background-color' | 'border-color'; value: string };
export interface DraftPatch {
  session: string;
  base: string;
  seq: number;
  opId: string;
  operation: DraftOperation;
}
export type DraftResult = 'applied' | 'duplicate' | 'invalid' | 'conflict' | 'closed';
const IDENTIFIER = /^[A-Za-z0-9_-]{1,80}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const TAGS = new Set(['P','SPAN','LABEL','BUTTON','H1','H2','H3','H4','H5','H6','DIV','SMALL','STRONG','EM']);
const PROPERTIES = new Set(['color','background-color','border-color']);
const MAX_OPERATIONS = 128;
type RecordOfChange = { node: HTMLElement; valid(): boolean; get(): string; set(value: string): void; before: string; latest: string };

/** Purely in-draft, synchronous operation boundary. Caller owns isolation and transport. */
export function createDraftPatch(root: HTMLElement, session: string, base: string, onChange: (id: string, phase: 'applied' | 'cancelled') => void = () => {}) {
  if (!root.isConnected || !root.hasAttribute('data-oa-draft-root') || !IDENTIFIER.test(session) || !IDENTIFIER.test(base)) throw new Error('Invalid draft identity');
  let seq = 0;
  let closed = false;
  const applied = new Map<string, string>();
  const changes = new Map<string, RecordOfChange>();
  const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  const originalMarkers = new Map<HTMLElement, string | null>();
  const locate = (id: string): HTMLElement | null => {
    if (!root.isConnected || !root.hasAttribute('data-oa-draft-root') || !IDENTIFIER.test(id)) return null;
    const matches = [...root.querySelectorAll<HTMLElement>('[data-oa-edit-id]')].filter(n => n.dataset.oaEditId === id);
    if (matches.length !== 1) return null;
    const n = matches[0]!;
    if (!TAGS.has(n.tagName) || n.closest('[contenteditable], script, style, template, iframe')) return null;
    return n;
  };
  const notify = (id: string, phase: 'applied' | 'cancelled') => {
    // Observation is not authorization; a callback must not cause a committed preview
    // operation to be replayed. No asynchronous work is permitted inside apply.
    try { onChange(id, phase); } catch { /* status is best-effort */ }
  };
  const clear = (node: HTMLElement) => {
    const timer = timers.get(node);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(node);
    if (!originalMarkers.has(node)) return;
    const old = originalMarkers.get(node);
    if (old === null) node.removeAttribute('data-oa-draft-changed');
    else node.setAttribute('data-oa-draft-changed', old!);
    originalMarkers.delete(node);
  };
  const mark = (node: HTMLElement) => {
    if (!originalMarkers.has(node)) originalMarkers.set(node, node.getAttribute('data-oa-draft-changed'));
    const timer = timers.get(node);
    if (timer !== undefined) clearTimeout(timer);
    node.setAttribute('data-oa-draft-changed', 'true');
    timers.set(node, setTimeout(() => clear(node), 700));
  };
  return {
    get sequence() { return seq; },
    apply(input: unknown): DraftResult {
      if (closed) return 'closed';
      if (!input || typeof input !== 'object') return 'invalid';
      const p = input as Partial<DraftPatch>;
      if (p.session !== session || p.base !== base) return 'conflict';
      if (!Number.isSafeInteger(p.seq) || typeof p.opId !== 'string' || !IDENTIFIER.test(p.opId) || !p.operation || typeof p.operation !== 'object') return 'invalid';
      const o = p.operation;
      if (typeof o.target !== 'string' || !IDENTIFIER.test(o.target) || typeof o.value !== 'string') return 'invalid';
      if (o.kind === 'text' && o.value.length > 4096) return 'invalid';
      if (o.kind === 'color' && (!PROPERTIES.has(o.property) || !COLOR.test(o.value))) return 'invalid';
      if (o.kind !== 'text' && o.kind !== 'color') return 'invalid';
      const signature = JSON.stringify([p.seq, o.kind, o.target, o.kind === 'color' ? o.property : null, o.value]);
      if (applied.has(p.opId)) return applied.get(p.opId) === signature ? 'duplicate' : 'conflict';
      if (p.seq !== seq + 1) return 'conflict';
      if (applied.size >= MAX_OPERATIONS) return 'invalid';
      const node = locate(o.target);
      if (!node) return 'conflict';
      const view = node.ownerDocument?.defaultView;
      if (!view) return 'conflict';
      const computed = view.getComputedStyle(node);
      // The indicator must not replace author animation. A prior operation's own indicator is safe;
      // conservatively refuse any positive transition duration for color (even an unrelated property).
      if (computed.animationName.split(',').some(name => name.trim() !== 'none' &&
          !(name.trim() === 'oa-draft-highlight' && originalMarkers.has(node))) ||
          (o.kind === 'color' && computed.transitionDuration.split(',').some(duration => parseFloat(duration) > 0))) return 'conflict';
      let get: () => string, set: (value: string) => void, valid: () => boolean;
      const property = o.kind === 'text' ? 'text' : o.property;
      if (o.kind === 'text') {
        // A leaf text node is patched, never innerHTML/replaceChildren.
        if (node.childNodes.length !== 1 || node.firstChild?.nodeType !== 3) return 'invalid';
        const text = node.firstChild as Text;
        valid = () => node.childNodes.length === 1 && node.firstChild === text && text.parentNode === node;
        get = () => text.data;
        set = value => { text.data = value; };
      } else {
        if (node.style.getPropertyPriority(o.property)) return 'invalid';
        valid = () => !node.style.getPropertyPriority(o.property);
        get = () => node.style.getPropertyValue(o.property);
        set = value => { if (value) node.style.setProperty(o.property, value); else node.style.removeProperty(o.property); };
      }
      const key = o.target + ':' + property;
      const previous = changes.get(key);
      if (previous && (previous.node !== node || !previous.valid() || get() !== previous.latest)) return 'conflict';
      const before = get();
      // The browser may canonicalize color syntax, so compare to its observed inline and rendered values.
      const styleBefore = o.kind === 'color' ? node.getAttribute('style') : null;
      set(o.value);
      const latest = get();
      if (o.kind === 'color' && (!latest || view.getComputedStyle(node).getPropertyValue(o.property) !== latest)) {
        // An author stylesheet can still win (e.g. !important). Restore the exact source attribute,
        // including its absence, instead of leaving an empty or reserialized style on a rejected operation.
        if (styleBefore === null) {
          // Flush the pending CSSOM attribute serialization before removing the attribute.
          node.getAttribute('style');
          node.removeAttribute('style');
        }
        else node.setAttribute('style', styleBefore);
        return 'conflict';
      }
      changes.set(key, { node, valid, get, set, before: previous?.before ?? before, latest });
      applied.set(p.opId, signature);
      seq = p.seq!;
      mark(node);
      // Notify only after synchronous state has been advanced (no reentrant partial operation).
      notify(o.target, 'applied');
      return 'applied';
    },
    cancel(): DraftResult {
      if (closed) return 'closed';
      // Refuse to overwrite a target someone else changed, or to patch a detached/moved node.
      if ([...changes].some(([key, c]) => locate(key.split(':')[0]!) !== c.node || !c.valid() || c.get() !== c.latest)) return 'conflict';
      const records = [...changes.entries()].reverse();
      for (const [, c] of records) c.set(c.before);
      closed = true;
      for (const node of [...originalMarkers.keys()]) clear(node);
      for (const [key] of records) notify(key.split(':')[0]!, 'cancelled');
      return 'applied';
    },
    /** End local observation without any persistence; host discards the isolated document. */
    dispose(): void {
      closed = true;
      for (const node of [...originalMarkers.keys()]) clear(node);
    },
  };
}
