/**
 * Isolated, static preview host for #389. This is deliberately not the live
 * Page frame: no broker, executable source, network, storage or save action.
 * A caller must already have permission to read the exact source revision.
 * Unsupported source must use an explicitly different preview path.
 */
import { createDraftPatch, DRAFT_INDICATOR_CSS } from './draft-patch.ts';
const MAX_SOURCE = 256 * 1024;
const MAX_NODES = 4000;
const ELEMENTS = new Set('MAIN SECTION ARTICLE ASIDE HEADER FOOTER NAV DIV P SPAN LABEL BUTTON H1 H2 H3 H4 H5 H6 SMALL STRONG EM UL OL LI TABLE THEAD TBODY TR TH TD BR HR INPUT'.split(' '));
const ATTRS = new Set(['class','id','role','title','data-oa-edit-id','aria-label','aria-hidden','aria-describedby','aria-labelledby','style','type','value','placeholder']);
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; connect-src 'none'";
const SHELL = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + CSP + '"></head><body><main data-oa-draft-root></main></body></html>';

/** Parse in a template (inert content). Fail on unsupported source, don't
 * silently strip it and claim the preview represents the original page. */
export function prepareStaticDraft(doc: Document, source: string): DocumentFragment {
  if (typeof source !== 'string' || source.length > MAX_SOURCE || /<!doctype|<\/?(?:html|head|body)(?:[\s>])/i.test(source)) throw new Error('Unsupported draft source size');
  const template = doc.createElement('template');
  template.innerHTML = source;
  let count = 0;
  const ids = new Set<string>();
  function copy(node: Node, output: Node): void {
    if (++count > MAX_NODES) throw new Error('Unsupported draft node count');
    if (node.nodeType === 3) { output.appendChild(doc.createTextNode(node.textContent ?? '')); return; }
    if (node.nodeType === 8) return;
    if (node.nodeType !== 1) throw new Error('Unsupported draft node');
    const el = node as HTMLElement;
    // Static inline CSS may style the preview. CSP also denies every network
    // resource; URLs and external dependencies are refused, not silently lost.
    if (el.tagName === 'STYLE') {
      const css = el.textContent ?? '';
      if (el.attributes.length || /@import|url\s*\(|image-set\s*\(|\\/i.test(css)) throw new Error('Unsupported draft stylesheet');
      const style = doc.createElement('style'); style.textContent = css; output.appendChild(style); return;
    }
    if (!ELEMENTS.has(el.tagName) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') throw new Error('Unsupported draft element: ' + el.tagName);
    const next = doc.createElement(el.tagName.toLowerCase());
    for (const attr of [...el.attributes]) {
      if (!ATTRS.has(attr.name)) throw new Error('Unsupported draft attribute: ' + attr.name);
      if (attr.name === 'style' && /@import|url\s*\(|image-set\s*\(|\\/i.test(attr.value)) throw new Error('Unsupported draft style');
      if (attr.name === 'type' && !((el.tagName === 'INPUT' && attr.value === 'text') || (el.tagName === 'BUTTON' && attr.value === 'button'))) throw new Error('Unsupported draft control');
      if (attr.name === 'data-oa-edit-id') {
        if (!ID.test(attr.value) || ids.has(attr.value)) throw new Error('Ambiguous draft target');
        ids.add(attr.value);
      }
      next.setAttribute(attr.name, attr.value);
    }
    if (el.tagName === 'INPUT') next.setAttribute('type','text');
    if (el.tagName === 'BUTTON') next.setAttribute('type','button');
    for (const child of [...el.childNodes]) copy(child,next);
    output.appendChild(next);
  }
  const fragment = doc.createDocumentFragment();
  for (const node of [...template.content.childNodes]) copy(node,fragment);
  if (!ids.size) throw new Error('No stable draft targets');
  return fragment;
}

export async function openStaticDraftPreview(
  host: HTMLElement,
  request: { source: string; session: string; base: string },
) {
  // Prepare and reject unsupported input before mounting a frame.
  if (!host.isConnected || !ID.test(request.session) || !ID.test(request.base)) throw new Error('Invalid draft scope');
  const doc = host.ownerDocument;
  const fragment = prepareStaticDraft(doc, request.source);
  const frame = doc.createElement('iframe');
  frame.title = 'Isolated draft preview — not saved';
  frame.setAttribute('sandbox','allow-same-origin'); // deliberately NO allow-scripts
  frame.referrerPolicy = 'no-referrer';
  frame.style.cssText = 'width:100%;height:100%;border:0';
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const loaded = new Promise<void>((resolve,reject)=>{
      frame.addEventListener('load',()=>resolve(),{once:true});
      frame.addEventListener('error',()=>reject(new Error('Draft frame failed')),{once:true});
      readyTimer=setTimeout(()=>reject(new Error('Draft frame timed out')),5000);
    });
    frame.srcdoc=SHELL;
    host.appendChild(frame);
    await loaded;
    const inner=frame.contentDocument;
    const root=inner?.querySelector<HTMLElement>('[data-oa-draft-root]');
    if (!inner || !root || inner.URL !== 'about:srcdoc' || !frame.isConnected) throw new Error('Draft frame identity changed');
    // All DOM came from a validated, rebuilt template, not injected source.
    root.appendChild(inner.importNode(fragment,true));
    const indicator=inner.createElement('style'); indicator.textContent=DRAFT_INDICATOR_CSS; inner.head.appendChild(indicator);
    const patch=createDraftPatch(root,request.session,request.base);
    const ownsFrame=()=>frame.isConnected && frame.contentDocument===inner && root.isConnected && frame.getAttribute('sandbox')==='allow-same-origin';
    return {
      frame,
      apply(input:unknown) { return ownsFrame()?patch.apply(input):'closed' as const; },
      cancel() { return ownsFrame()?patch.cancel():'closed' as const; },
      dispose() { patch.dispose(); frame.remove(); },
    };
  } catch (error) { frame.remove(); throw error; }
  finally { if (readyTimer!==undefined) clearTimeout(readyTimer); }
}
