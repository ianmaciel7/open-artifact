/**
 * Optional declarative fidelity contract. Never imports/evaluates artifact code.
 * These are bounded source-level checks, not DOM, visual, or interaction proof.
 */
export const FIDELITY_FILE = 'fidelity-contract.json';
const STAGES = ['Blockframe', 'LoFi', 'MidFi', 'HiFi'] as const;
const LIMIT = 1024 * 1024;
const utf8Encoder = new TextEncoder();
const utf8Bytes = (text: string): number => utf8Encoder.encode(text).byteLength;
type RecordValue = Record<string, unknown>;
type Stage = typeof STAGES[number];
type Rule = { id: string; scope: string; anchors: Partial<Record<Stage, string[]>>; kind?: string; kindByStage?: Partial<Record<Stage, string>> };
type Screen = { requirements: Rule[]; ordered: string[]; sameFrame: boolean; dialogState?: 'open' | 'closed' };
type Contract = { screens: Record<string, Screen>; enforceOnWrite: boolean };
export type FidelityFinding = { file: string; level: 'error'; message: string };
const record = (v: unknown): v is RecordValue => v !== null && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v);
const kinds = new Set(['button', 'input', 'select', 'textarea', 'a']);
const scopes = new Set(['main', 'dialog', 'variant', 'empty']);
const fail = (message: string): never => { throw new Error(message); };

export function parseFidelityContract(text: string): Contract {
  if (utf8Bytes(text) > LIMIT) fail('Fidelity contract exceeds 1 MiB of text.');
  const raw: unknown = JSON.parse(text);
  if (!record(raw) || raw.id !== 'FID-003' || ![1, 2, 3].includes(Number(raw.version))) return fail('Expected a supported FID-003 contract.');
  if (!Array.isArray(raw.stages) || raw.stages.join(',') !== STAGES.join(',')) return fail('Expected Blockframe, LoFi, MidFi, HiFi stages.');
  if (!record(raw.screens) || Object.keys(raw.screens).length < 1 || Object.keys(raw.screens).length > 32) return fail('Expected 1–32 screens.');
  if (raw.enforceOnWrite !== undefined && typeof raw.enforceOnWrite !== 'boolean') return fail('enforceOnWrite must be boolean.');
  const screens: Record<string, Screen> = Object.create(null) as Record<string, Screen>;
  for (const [name, s] of Object.entries(raw.screens)) {
    if (!identifier(name) || !record(s) || !Array.isArray(s.requirements) || s.requirements.length < 1 || s.requirements.length > 64) return fail('Invalid screen or requirements: ' + name);
    const ids = new Set<string>();
    const requirements: Rule[] = [];
    for (const q of s.requirements as unknown[]) {
      if (!record(q) || !identifier(q.id) || ids.has(q.id) || typeof q.scope !== 'string' || !scopes.has(q.scope) || !record(q.anchors)) return fail('Invalid or duplicate rule in ' + name);
      ids.add(q.id);
      const anchors: Rule['anchors'] = {};
      for (const stage of STAGES) {
        const value = q.anchors[stage];
        if (value === undefined) continue;
        if (!Array.isArray(value) || value.length < 1 || value.length > 32 || !value.every((a: unknown) => typeof a === 'string' && a.trim().length > 0 && a.length <= 500)) return fail('Invalid anchors for ' + q.id);
        anchors[stage] = value as string[];
      }
      if (!Object.keys(anchors).length || Object.keys(q.anchors).some(s => !STAGES.includes(s as Stage))) return fail('Invalid stages for ' + q.id);
      const rule: Rule = { id: q.id, scope: q.scope, anchors };
      if (q.kind !== undefined) {
        if (typeof q.kind !== 'string' || !kinds.has(q.kind)) return fail('Unsupported control kind.');
        rule.kind = q.kind;
      }
      if (q.kindByStage !== undefined) {
        if (!record(q.kindByStage)) return fail('Invalid kindByStage.');
        const by: NonNullable<Rule['kindByStage']> = {};
        for (const [stage, kind] of Object.entries(q.kindByStage)) {
          if (!STAGES.includes(stage as Stage) || typeof kind !== 'string' || !kinds.has(kind)) return fail('Unsupported stage/control kind.');
          by[stage as Stage] = kind;
        }
        rule.kindByStage = by;
      }
      requirements.push(rule);
    }
    const ordered = s.ordered ?? [];
    if (!Array.isArray(ordered) || ordered.length > 64 || !ordered.every((id: unknown) => typeof id === 'string' && ids.has(id))) return fail('Invalid ordered rules for ' + name);
    if (s.dialogState !== undefined && s.dialogState !== 'open' && s.dialogState !== 'closed') return fail('Invalid dialog state.');
    screens[name] = { requirements, ordered: ordered as string[], sameFrame: s.sameFrame === true, ...(s.dialogState ? { dialogState: s.dialogState } : {}) };
  }
  return { screens, enforceOnWrite: raw.enforceOnWrite === true };
}

const norm = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();
const textOf = (s: string): string => norm(s.replace(/<[^>]+>/g, tag => {
  const m = tag.match(/\baria-label\s*=\s*(["'])(.*?)\1/i);
  return m ? ' ' + m[2] + ' ' : ' ';
}));
const section = (s: string, pattern: RegExp): string => [...s.matchAll(/<section\b[^>]*>[\s\S]*?<\/section>/gi)].find(m => pattern.test(m[0].split('>')[0] ?? ''))?.[0] ?? '';

export function fidelityPaths(contract: Contract): string[] {
  return ['canvas.json', ...Object.keys(contract.screens).flatMap(name => STAGES.map(stage => name + '-' + stage + '.dc.html'))];
}

export function checkFidelityContract(files: ReadonlyMap<string, string>): FidelityFinding[] {
  const text = files.get(FIDELITY_FILE);
  if (text === undefined) return [];
  const findings: FidelityFinding[] = [];
  const add = (file: string, message: string): void => { findings.push({ file, level: 'error', message: 'FID-003: ' + message }); };
  let contract: Contract;
  try { contract = parseFidelityContract(text); } catch (error) {
    add(FIDELITY_FILE, error instanceof Error ? error.message : 'Invalid contract.');
    return findings;
  }
  const canvasText = files.get('canvas.json');
  const canvasSize = canvasText === undefined ? 0 : utf8Bytes(canvasText);
  if (canvasSize > LIMIT) { add('canvas.json', 'Fidelity input exceeds bounded size limits.'); return findings; }
  let canvas: unknown;
  try { canvas = JSON.parse(canvasText ?? 'null'); } catch { canvas = null; }
  if (!record(canvas) || !record(canvas.boards)) { add('canvas.json', 'Missing or invalid board index.'); return findings; }
  const boards = canvas.boards;
  let total = utf8Bytes(text) + canvasSize;
  for (const [name, spec] of Object.entries(contract.screens)) {
    const dims = new Set<string>();
    for (const stage of STAGES) {
      const file = name + '-' + stage + '.dc.html';
      const raw = files.get(file);
      if (raw === undefined) { add(file, 'Required artboard missing.'); continue; }
      const size = utf8Bytes(raw);
      total += size;
      if (size > LIMIT || total > 16 * LIMIT) { add(file, 'Fidelity input exceeds bounded size limits.'); return findings; }
      const board = boards[file];
      const preview = raw.match(/"\$preview"\s*:\s*\{\s*"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/);
      if (!record(board) || !preview || Number(preview[1]) !== board.w || Number(preview[2]) !== board.h) add(file, 'Preview and canvas dimensions differ or are missing.');
      else dims.add(String(board.w) + 'x' + String(board.h));
      const source = raw.replace(/<!--[\s\S]*?-->|<(?:script|style|helmet)\b[^>]*>[\s\S]*?<\/(?:script|style|helmet)>/gi, '');
      const main = source.match(/<main\b[^>]*>[\s\S]*?<\/main>/i)?.[0] ?? '';
      const dialog = main.match(/<div\b[^>]*data-dialog-state=["'](?:open|closed)["'][^>]*>/i);
      const tag = dialog?.[0] ?? '';
      if (spec.dialogState && (!tag.includes('data-dialog-state="' + spec.dialogState + '"') || /\bhidden(?:\s|=|>)/i.test(tag) !== (spec.dialogState === 'closed'))) add(file, 'Wrong open/closed dialog state.');
      const scope: Record<string, string> = { main: spec.dialogState === 'closed' && dialog ? main.slice(0, dialog.index) : main, dialog: dialog ? main.slice(dialog.index) : '', variant: stage === 'Blockframe' ? main : section(source, /aria-label=["']Variante/i), empty: stage === 'Blockframe' ? main : section(source, /aria-label=["']Estado vazio/i) };
      const first = new Map<string, number>();
      for (const q of spec.requirements) {
        const anchors = q.anchors[stage];
        if (!anchors) continue;
        const markup = scope[q.scope] ?? '';
        const hay = textOf(markup);
        const kind = q.kindByStage?.[stage] ?? q.kind;
        // Only fixed, allowlisted tag names form regexes; no artifact-supplied expressions.
        const target = kind ? textOf([...markup.matchAll(new RegExp('<' + kind + '\\b[^>]*>' + (kind === 'input' ? '' : '[\\s\\S]*?<\\/' + kind + '>'), 'gi'))].map(m => m[0]).join(' ')) : hay;
        const missing = anchors.filter(a => !target.includes(norm(a)));
        if (missing.length) add(file, q.id + ': missing required evidence (' + missing.join(', ') + ').');
        else first.set(q.id, hay.indexOf(norm(anchors[0]!)));
      }
      let previous = -1;
      for (const id of spec.ordered) {
        const pos = first.get(id);
        if (pos === undefined) continue;
        if (pos < previous) add(file, id + ': required region out of order.');
        previous = pos;
      }
    }
    if (spec.sameFrame && dims.size > 1) add(FIDELITY_FILE, name + ': frame dimensions differ between fidelities.');
  }
  return findings;
}
