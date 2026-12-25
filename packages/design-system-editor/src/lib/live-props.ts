/**
 * Live props: controls for a component's declared props, their starting
 * values, and the frame script that renders the component from the
 * bundle with them (re-rendering on each change, without a reload). Pure.
 */

import type { PropInfo } from '@openartifactsai/design-system-core';

/** The control of one prop. */
export type PropControl =
  | { kind: 'boolean' }
  | { kind: 'number' }
  | { kind: 'text'; multiline?: boolean }
  | { kind: 'select'; options: (string | number | boolean)[] }
  | { kind: 'json' };

/** Splits a union type on its top-level `|`. */
function unionMembers(type: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  for (const char of type) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') quote = char;
    else if ('([{<'.includes(char)) depth++;
    else if (')]}>'.includes(char)) depth--;
    if (char === '|' && depth === 0) {
      out.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) out.push(current.trim());
  return out.filter(Boolean);
}

/** A literal type's value (`'primary'`, `2`, `true`), or `undefined`. */
function literal(member: string): string | number | boolean | undefined {
  const quoted = /^(['"`])(.*)\1$/.exec(member);
  if (quoted) return quoted[2];
  if (/^-?\d+(\.\d+)?$/.test(member)) return Number(member);
  if (member === 'true') return true;
  if (member === 'false') return false;
  return undefined;
}

/** The control for a prop; `null` for functions, refs and other values a form cannot make. */
export function controlFor(prop: Pick<PropInfo, 'name' | 'type'>): PropControl | null {
  const members = unionMembers(prop.type.replace(/\s+/g, ' ')).filter((member) => member !== 'undefined' && member !== 'null');
  if (!members.length) return null;
  if (members.some((member) => /=>|^\(?\s*\(|Ref\b|^Function$|Event\b|Handler\b/.test(member))) return null;
  if (members.every((member) => member === 'boolean' || member === 'true' || member === 'false')) return { kind: 'boolean' };
  const literals = members.map(literal);
  if (literals.every((value) => value !== undefined)) return { kind: 'select', options: literals as (string | number | boolean)[] };
  if (members.length === 1 && members[0] === 'number') return { kind: 'number' };
  if (members.every((member) => member === 'string' || literal(member) !== undefined)) return { kind: 'text' };
  if (members.some((member) => /^(React\.)?(ReactNode|ReactElement|ReactChild|JSX\.Element)$/.test(member))) return { kind: 'text', multiline: prop.name === 'children' };
  if (members.every((member) => /^[\w.]+\[\]$|^Array<|^\{|^Record</.test(member))) return { kind: 'json' };
  return null;
}

/** Stable, typed select values: empty string is reserved for an omitted optional prop. */
export function literalSelectOptions(control: Extract<PropControl, { kind: 'select' }>, optional: boolean): { value: string; label: string }[] {
  const values = control.options.map((option) => {
    const label = String(option);
    const ambiguous = label === '' || control.options.some((other) => other !== option && String(other) === label);
    return { value: JSON.stringify(option), label: ambiguous ? JSON.stringify(option) : label };
  });
  return optional ? [{ value: '', label: '—' }, ...values] : values;
}

export function literalSelectValue(control: Extract<PropControl, { kind: 'select' }>, value: unknown): string {
  const option = control.options.find((candidate) => Object.is(candidate, value));
  return option === undefined ? '' : JSON.stringify(option);
}

export function literalSelectRead(control: Extract<PropControl, { kind: 'select' }>, value: string): string | number | boolean | undefined {
  return control.options.find((option) => JSON.stringify(option) === value);
}

/** A `@default` value as the control holds it. */
export function parseDefault(control: PropControl, text: string | undefined): unknown {
  if (text === undefined) return undefined;
  const value = text.trim();
  switch (control.kind) {
    case 'boolean':
      return value === 'true' ? true : value === 'false' ? false : undefined;
    case 'number': {
      const n = Number(value);
      return Number.isFinite(n) ? n : undefined;
    }
    case 'select': {
      const lit = literal(value);
      return lit !== undefined && control.options.includes(lit) ? lit : control.options.includes(value) ? value : undefined;
    }
    case 'text':
      return literal(value) ?? value;
    case 'json':
      try {
        return JSON.parse(value) as unknown;
      } catch {
        return undefined;
      }
  }
}

/** The props a live preview starts with: defaults, and something to show for required text and choices. */
export function initialProps(props: readonly PropInfo[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const prop of props) {
    const control = controlFor(prop);
    if (!control) continue;
    const value = parseDefault(control, prop.defaultValue);
    if (value !== undefined) out[prop.name] = value;
    else if (prop.name === 'children' && control.kind === 'text') out.children = 'Label';
    else if (!prop.optional) {
      if (control.kind === 'select') out[prop.name] = control.options[0];
      else if (control.kind === 'text') out[prop.name] = prop.name.charAt(0).toUpperCase() + prop.name.slice(1);
      else if (control.kind === 'boolean') out[prop.name] = false;
      else if (control.kind === 'number') out[prop.name] = 0;
    }
  }
  return out;
}

/**
 * The frame's script: renders `window[namespace][component]` with the
 * props into `#root`, and again whenever its parent posts
 * `{openArtifactsProps: {...}, id, rev}` for this document's `id`. Once it
 * listens it posts `{openArtifactsLiveReady: true, id}`, so the page can
 * send props that changed while the document loaded (see `LivePropsLink`).
 * Reports failures as preview errors, saying which: React not loaded, the
 * bundle's `window[namespace]` not set, the component not on it (naming
 * what is), or an export that is not a component. A string would otherwise
 * render as a plain HTML element (`'button'`, a native button), which looks
 * like the real component and is not. Each props change checks again.
 *
 * The component renders inside an error boundary. An ordinary props change
 * re-renders the same instance, so the component keeps its own state. A
 * render that throws is reported with the `rev` of the props that caused it
 * (the document's own props are revision 0), the boundary shows nothing, as
 * an unmounted root would, and the next props mount the component again
 * instead of leaving the frame blank.
 */
export function liveScript(namespace: string, component: string, props: Record<string, unknown>, id: string): string {
  const json = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');
  return `<script>(function(){
var ns=${json(namespace)},name=${json(component)},id=${json(id)},root=document.getElementById('root'),handle=null,Boundary=null,key=0,broken=false;
function fail(m,rev){var d={openArtifactsPreviewError:String(m).slice(0,600),id:id};if(typeof rev==='number')d.rev=rev;try{parent.postMessage(d,'*')}catch(e){}}
function boundary(R){
  if(Boundary)return Boundary;
  function B(p){R.Component.call(this,p);this.state={failed:false}}
  B.prototype=Object.create(R.Component.prototype);B.prototype.constructor=B;
  B.getDerivedStateFromError=function(){return{failed:true}};
  B.prototype.componentDidCatch=function(e){broken=true;fail(e&&e.message||e,this.props.rev)};
  B.prototype.render=function(){return this.state.failed?null:this.props.children};
  return Boundary=B;
}
function exported(){
  var lib=window[ns],C,have;
  if(!lib||typeof lib!=='object'&&typeof lib!=='function'){fail('window.'+ns+' is not set: components/bundle.js did not load, or does not assign window.'+ns+'.');return null}
  C=lib[name];
  if(C===undefined){have=Object.keys(lib).slice(0,12);fail(name+' is not on window.'+ns+(have.length?'; it has '+have.join(', '):'')+'.');return null}
  if(typeof C!=='function'&&!(C&&typeof C==='object'&&typeof C.$$typeof==='symbol')){fail('window.'+ns+'.'+name+' is not a React component: it is '+(C===null?'null':typeof C)+'.');return null}
  return C;
}
function render(p,rev){
  var R=window.React,D=window.ReactDOM,C;
  if(!R||!D){fail('React is not loaded: the system lists no React library.');return}
  if(!(C=exported()))return;
  if(broken){broken=false;key++}
  try{var el=R.createElement(boundary(R),{key:key,rev:rev},R.createElement(C,p));
    if(D.createRoot){handle=handle||D.createRoot(root);handle.render(el)}else{D.render(el,root)}
  }catch(e){fail(e&&e.message||e,rev)}
}
addEventListener('message',function(e){var d=e.data,p=d&&d.openArtifactsProps;if(e.source===parent&&d.id===id&&p&&typeof p==='object'&&!Array.isArray(p))render(p,typeof d.rev==='number'?d.rev:0)});
render(${json(props)},0);
try{parent.postMessage({openArtifactsLiveReady:true,id:id},'*')}catch(e){}
})();</script>`;
}

/** What the page posts to a live props frame. */
export interface LivePropsMessage {
  id: string;
  openArtifactsProps: Record<string, unknown>;
  /** The revision of these props: 0 is what the document was written with, and each change adds one. */
  rev: number;
}

/**
 * The page's side of a live props frame. A frame's document starts with
 * the props it was written with; props that change before its script
 * listens would be lost, so they wait until the document says it is ready
 * and only the latest is sent. Each document has its own id (a frame that
 * gets a new document keeps its window), so the ready and errors of an
 * older document are ignored. Each props change has its own revision, so
 * an error about props since replaced is ignored too; an error that names
 * no revision is about the document itself and is always shown.
 */
export class LivePropsLink {
  private id = '';
  private ready = false;
  private rev = 0;
  private latest: Record<string, unknown> = {};
  private written: Record<string, unknown> = {};
  private readonly send: (message: LivePropsMessage) => void;

  constructor(send: (message: LivePropsMessage) => void) {
    this.send = send;
  }

  /** The frame is loading a new document `id`, written with `props`. */
  load(id: string, props: Record<string, unknown>): void {
    this.id = id;
    this.ready = false;
    this.rev = 0;
    this.latest = this.written = props;
  }

  /** The props changed: sent now if the document listens, else once it does. The same props again are no change. */
  update(props: Record<string, unknown>): void {
    if (props === this.latest) return;
    this.latest = props;
    this.rev++;
    if (this.ready) this.send({ id: this.id, openArtifactsProps: props, rev: this.rev });
  }

  /** A message from the frame's window: handles its ready, returns its error, ignores anything else. */
  receive(data: unknown): { error: string } | null {
    if (!data || typeof data !== 'object') return null;
    const message = data as { id?: unknown; rev?: unknown; openArtifactsLiveReady?: unknown; openArtifactsPreviewError?: unknown };
    if (message.id !== this.id || !this.id) return null;
    if (typeof message.openArtifactsPreviewError === 'string') {
      if (typeof message.rev === 'number' && message.rev < this.rev) return null;
      return { error: message.openArtifactsPreviewError };
    }
    if (message.openArtifactsLiveReady === true && !this.ready) {
      this.ready = true;
      if (this.latest !== this.written) this.send({ id: this.id, openArtifactsProps: this.latest, rev: this.rev });
    }
    return null;
  }
}
