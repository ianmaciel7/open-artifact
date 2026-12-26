import { parse, defaultTreeAdapter, type DefaultTreeAdapterTypes, type Token } from 'parse5';
import { createHash } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const LEAF = new Set('p span label button h1 h2 h3 h4 h5 h6 div small strong em'.split(' '));
const STATIC = new Set('html head body title meta style main section article aside header footer nav div p span label button h1 h2 h3 h4 h5 h6 small strong em ul ol li table thead tbody tr th td br hr input'.split(' '));
const ATTR = new Set('class id lang dir title role aria-label aria-hidden aria-describedby aria-labelledby data-oa-edit-id style type value placeholder charset'.split(' '));
const VOID = new Set(['meta','br','hr','input']);
const NS = 'http://www.w3.org/1999/xhtml';
const MAX = 256*1024;
const codec = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function refused(reason: string): never { throw new Error('unsupported: '+reason); }
const range = (loc: Token.Location | null | undefined): loc is Token.Location => !!loc && Number.isSafeInteger(loc.startOffset) && Number.isSafeInteger(loc.endOffset) && loc.startOffset>=0 && loc.endOffset>loc.startOffset;

/** Private pilot for fully explicit static HTML only. Caller must obtain current
 * authenticated source bytes. This function never evaluates HTML and never writes.
 * The selected ID is only a lookup request, never evidence. */
export interface PageTextWitness {
  readonly path: 'index.html';
  readonly sourceSha: string;
  readonly target: string;
  readonly tag: string;
  readonly uniqueLeaf: true;
  readonly start: number;
  readonly end: number;
  readonly oldText: string;
}

export function attestPageText(source: Uint8Array, target: string): PageTextWitness {
  if (!(source instanceof Uint8Array)||source.length===0||source.length>MAX||
      typeof target!=='string'||!ID.test(target)) refused('input');
  const bytes=Buffer.from(source);
  let decoded: string;
  try { decoded=codec.decode(bytes); } catch { refused('invalid UTF-8'); }
  // A UTF-8 BOM is consumed by the browser's encoding layer. parse5 expects
  // a decoded string and otherwise interprets this as pre-doctype content.
  const bom=decoded.startsWith('\ufeff')?3:0;
  const html=bom?decoded.slice(1):decoded;
  if (!Buffer.from(html,'utf8').equals(bytes.subarray(bom))) refused('lossy decode');
  const errors: string[]=[];
  const doc=parse(html,{sourceCodeLocationInfo:true,scriptingEnabled:false,onParseError:e=>errors.push(e.code)});
  if (errors.length) refused('parse error');
  if (doc.mode!=='no-quirks') refused('quirks');
  const found: Array<{node: DefaultTreeAdapterTypes.Element; ancestors: string[]}>=[];
  const ids=new Set<string>();
  let count=0;
  function walk(children: DefaultTreeAdapterTypes.ChildNode[], lo: number, hi: number, ancestors: string[]) {
    let prev=lo;
    for (const node of children??[]) {
      if (++count>4000) refused('node count');
      const nodeLoc=node.sourceCodeLocation;
      if (!range(nodeLoc)||nodeLoc.startOffset<prev||nodeLoc.endOffset>hi) refused('implicit, moved or overlapping node');
      if (/[^\t\n\f\r ]/.test(html.slice(prev,nodeLoc.startOffset))) refused('unrepresented source token');
      prev=nodeLoc.endOffset;
      if (!defaultTreeAdapter.isElementNode(node)) continue;
      const loc=node.sourceCodeLocation;
      if (!range(loc)) refused('missing element location');
      if (node.namespaceURI!==NS||!STATIC.has(node.tagName)) refused('unsupported element');
      if (!range(loc.startTag)||loc.startTag.startOffset!==loc.startOffset) refused('missing start tag');
      const attrs=node.attrs??[];
      // Disallow active content and mutable form/visibility contexts throughout.
      for (const a of attrs) {
        if (!ATTR.has(a.name)||a.namespace||a.prefix||/^on/i.test(a.name)||['src','srcset','href','action','formaction','contenteditable','hidden','inert','data-oa-draft-changed'].includes(a.name)||
            (a.name==='aria-hidden'&&a.value.toLowerCase()==='true')) refused('unsupported attribute');
        if (a.name==='style'&&(/@import|url\s*\(|image-set\s*\(|\\/i.test(a.value))) refused('external CSS');
      }
      if (node.tagName==='input' && attrs.some(a=>a.name==='type'&&a.value.toLowerCase()!=='text')) refused('input type');
      if (node.tagName==='button' && attrs.some(a=>a.name==='type'&&a.value.toLowerCase()!=='button')) refused('button type');
      if (node.tagName==='meta' && !(attrs.length===1&&attrs[0].name==='charset'&&attrs[0].value.toLowerCase()==='utf-8')) refused('meta');
      if (node.tagName==='style' && (node.childNodes??[]).some(n=>defaultTreeAdapter.isTextNode(n)&&/@import|url\s*\(|image-set\s*\(|\\/i.test(n.value))) refused('external CSS');
      const id=attrs.find(a=>a.name==='data-oa-edit-id')?.value;
      if (id!==undefined) {
        if (!ID.test(id)||ids.has(id)) refused('ambiguous ID');
        ids.add(id);
        if(id===target) found.push({node,ancestors});
      }
      if (VOID.has(node.tagName)) {
        if ((node.childNodes??[]).length||loc.endTag||loc.endOffset!==loc.startTag.endOffset) refused('void node');
        continue;
      }
      if (!range(loc.endTag)||loc.endTag.endOffset!==loc.endOffset||loc.startTag.endOffset>loc.endTag.startOffset) refused('missing explicit end tag');
      walk(node.childNodes,loc.startTag.endOffset,loc.endTag.startOffset,[...ancestors,node.tagName]);
    }
    if (/[^\t\n\f\r ]/.test(html.slice(prev,hi))) refused('unrepresented source token');
  }
  walk(doc.childNodes,0,html.length,[]);
  if (found.length!==1) refused('missing target');
  const {node,ancestors}=found[0];
  if (!LEAF.has(node.tagName)||!ancestors.includes('body')||
      ancestors.some(a=>['head','title','style','input','button'].includes(a))) refused('unsupported target context');
  if (node.childNodes.length!==1||!defaultTreeAdapter.isTextNode(node.childNodes[0]!)) refused('not a text leaf');
  const text=node.childNodes[0] as DefaultTreeAdapterTypes.TextNode,loc=text.sourceCodeLocation,outer=node.sourceCodeLocation;
  if (!range(loc)||!outer?.startTag||!outer.endTag||loc.startOffset!==outer.startTag.endOffset||loc.endOffset!==outer.endTag.startOffset) refused('non-contiguous literal');
  const raw=html.slice(loc.startOffset,loc.endOffset);
  if (!raw||raw.length>4096||/[&<\u0000\r]/.test(raw)||raw!==text.value) refused('nonliteral text');
  const start=bom+Buffer.byteLength(html.slice(0,loc.startOffset),'utf8');
  const end=bom+Buffer.byteLength(html.slice(0,loc.endOffset),'utf8');
  if (codec.decode(bytes.subarray(start,end))!==raw) refused('byte offset mismatch');
  return {path:'index.html',sourceSha:createHash('sha256').update(bytes).digest('hex'),target,tag:node.tagName.toUpperCase(),uniqueLeaf:true,start,end,oldText:raw};
}

/** Not an externally accepted witness: always derived from this source, on
 * this invocation. The host must still bind approval to the artifact, principal,
 * session and expiry and check fresh CAS/ACL in the common writer queue. */
export interface PageTextPlan {
  readonly path: 'index.html';
  readonly target: string;
  readonly if_match: string;
  readonly candidateSha: string;
  readonly bytes: Uint8Array;
}
export type PageTextApproval = Pick<PageTextPlan, 'path' | 'target' | 'if_match' | 'candidateSha'>;

export function planPageText(source: Uint8Array, target: string, replacement: string): PageTextPlan {
  // Snapshot once so the same input bytes are used for attestation and writing.
  if (!(source instanceof Uint8Array) || source.length > MAX) refused('source');
  const bytes=Buffer.from(source);
  const witness=attestPageText(bytes,target);
  if (typeof replacement!=='string' || replacement.length>4096 || /[\u0000\r]/.test(replacement) ||
      codec.decode(Buffer.from(replacement,'utf8'))!==replacement) refused('replacement');
  const escaped=replacement.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const edited=Buffer.from(escaped,'utf8');
  const size=bytes.length-(witness.end-witness.start)+edited.length;
  if (size>MAX) refused('output size');
  const output=Buffer.concat([bytes.subarray(0,witness.start),edited,bytes.subarray(witness.end)],size);
  return {path:'index.html',target,if_match:witness.sourceSha,
    candidateSha:createHash('sha256').update(output).digest('hex'),bytes:output};
}

/** Caller supplies only the approved values; rebuild using fresh source. No
 * arbitrary source range, saved witness or caller-supplied codec is accepted. */
export function verifyPageTextPlan(current: Uint8Array, target: string, replacement: string, approved: PageTextApproval): PageTextPlan {
  const plan=planPageText(current,target,replacement);
  if (!approved || approved.path!==plan.path || approved.target!==plan.target ||
      approved.if_match!==plan.if_match || approved.candidateSha!==plan.candidateSha)
    throw new Error('approval_mismatch');
  return plan;
}
