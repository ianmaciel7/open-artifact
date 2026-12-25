/** Owner-local visual sample of an explicitly picked Page element. No source edits or network. */
import { openStaticDraftPreview } from './static-draft-preview.ts';
const TAGS = new Set(['P','SPAN','LABEL','BUTTON','H1','H2','H3','H4','H5','H6','DIV','SMALL','STRONG','EM']);
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
export interface DraftElement { id: string; tag: string; text: string; color: string }
export function readDraftElement(raw: unknown): DraftElement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Partial<DraftElement>;
  if (typeof e.id !== 'string' || !ID.test(e.id) || typeof e.tag !== 'string' || !TAGS.has(e.tag) ||
      typeof e.text !== 'string' || e.text.length > 4096 || !e.text ||
      typeof e.color !== 'string' || !COLOR.test(e.color)) return null;
  return { id: e.id, tag: e.tag, text: e.text, color: e.color };
}
/** Uses only literal text and a validated hex color, never the page's markup. */
export function elementDraftSource(doc: Document, e: DraftElement): string {
  const node = doc.createElement(e.tag.toLowerCase());
  node.setAttribute('data-oa-edit-id', e.id);
  node.style.color = e.color;
  node.textContent = e.text;
  return node.outerHTML;
}
export function openElementDraft(raw: unknown, base: string, session: string, current: () => boolean, done: () => void) {
  const e = readDraftElement(raw);
  if (!e || !current()) throw new Error('Unsupported selection');
  const dialog = document.createElement('dialog');
  dialog.lang = 'pt-BR';
  dialog.setAttribute('aria-label', 'Prévia de edição');
  dialog.style.cssText = 'max-width:min(92vw,560px);width:100%;border:1px solid var(--line);border-radius:12px;padding:20px;color:var(--fg);background:var(--card);box-sizing:border-box';
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag); node.textContent = text; return node;
  }
  const heading = el('h2', 'Prévia de edição');
  const help = el('p','Amostra do elemento selecionado. Nenhuma alteração será gravada na página.');
  const sample = el('div'); sample.style.cssText='height:180px;border:1px solid var(--line);border-radius:8px;overflow:hidden';
  const form = el('form'); form.style.cssText='display:grid;gap:8px;margin-top:12px';
  const label = el('label','Texto'); const text=el('textarea'); text.value=e.text; text.maxLength=4096; text.rows=3; label.append(text);
  const colorLabel=el('label','Cor do texto '); const color=el('input'); color.type='color'; color.value=e.color; colorLabel.append(color);
  const say=el('p'); say.setAttribute('role','status'); say.textContent='Carregando a amostra…';
  const apply=el('button','Aplicar na prévia'); apply.type='submit'; apply.disabled=true;
  const close=el('button','Descartar prévia'); close.type='button';
  form.append(label,colorLabel,apply,close,say); dialog.append(heading,help,sample,form); document.body.append(dialog);
  let preview: Awaited<ReturnType<typeof openStaticDraftPreview>> | null = null;
  let disposed=false, seq=0;
  function dispose(): void {
    if(disposed)return; disposed=true; preview?.dispose(); dialog.remove(); done();
  }
  close.addEventListener('click',dispose);
  dialog.addEventListener('cancel',ev=>{ev.preventDefault();dispose()});
  form.addEventListener('submit',ev=>{
    ev.preventDefault();
    if(!preview || !current()) return dispose();
    if(text.value.length>4096 || !COLOR.test(color.value)) {say.textContent='Texto ou cor não suportados.';return;}
    // One field at a time: report each real operation without pretending atomicity.
    const fields=[{kind:'text',target:e.id,value:text.value},{kind:'color',target:e.id,property:'color',value:color.value}];
    for (const operation of fields) {
      const result=preview.apply({session,base,seq:seq+1,opId:'op'+(seq+1),operation});
      if(result!=='applied'){say.textContent='Prévia incompleta. Descarte e selecione o elemento novamente.';apply.disabled=true;return;}
      seq++;
    }
    say.textContent='Alterações visíveis só nesta prévia.';
  });
  try { dialog.showModal(); } catch(error) {dispose();throw error;}
  void openStaticDraftPreview(sample,{source:elementDraftSource(document,e),session,base}).then(p=>{
    if(disposed || !current()){p.dispose();dispose();return;}
    preview=p; apply.disabled=false; say.textContent='Edite e aplique na prévia.'; text.focus();
  }).catch(()=>{if(!disposed){say.textContent='A prévia não abriu. A página continua intacta.';apply.disabled=true;}});
  return {dispose};
}
