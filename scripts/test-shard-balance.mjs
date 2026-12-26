import { globSync, statSync } from 'node:fs';
import { sep, resolve } from 'node:path';

// Deterministic, platform-independent ordering. Historical measurements guide
// scheduling only; current npm test discovery remains the source of coverage.
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export function discoverTests(globs, cwd = process.cwd()) {
  const paths = [...new Set(globs.flatMap(glob => globSync(glob, { cwd })).map(path => path.split(sep).join('/')))].sort(cmp);
  if (!paths.length || paths.some(path => !/^(packages|plugins|examples|scripts|deploy)\/[A-Za-z0-9_./-]+\.test\.(?:ts|mjs)$/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..') || !statSync(resolve(cwd,path), { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Unexpected test discovery; keep native glob sharding until reviewed');
  }
  return paths;
}

export function balancedPlan(files, total, history, fixedCosts = []) {
  if (!Number.isSafeInteger(total) || total < 1 || total > files.length || new Set(files).size !== files.length) throw new Error('Invalid exhaustive shard inventory');
  if (!history || typeof history !== 'object' || Array.isArray(history) || !/^[0-9a-f]{40}$/.test(history.sha ?? '') ||
      !history.files || typeof history.files !== 'object' || Array.isArray(history.files)) return null;
  const valid = Object.entries(history.files);
  if (valid.some(([path, ms]) => !/^(packages|plugins|examples|scripts|deploy)\/[A-Za-z0-9_./-]+\.test\.(?:ts|mjs)$/.test(path) ||
    !Number.isSafeInteger(ms) || ms < 1 || ms > 1_800_000)) return null;
  const weights = new Map(valid);
  const measured = files.filter(file => weights.has(file)).map(file => weights.get(file)).sort((a,b) => a-b);
  if (measured.length < Math.ceil(files.length * .8)) return null;
  const defaultMs = measured[Math.floor((measured.length-1)*.95)];
  const bins = Array.from({length:total}, (_,index) => ({ index, files:[], ms:fixedCosts[index] ?? 0 }));
  if (bins.some(bin => !Number.isSafeInteger(bin.ms) || bin.ms < 0 || bin.ms > 1_800_000)) return null;
  const order = files.map(file => ({file, ms:weights.get(file) ?? defaultMs})).sort((a,b) => b.ms-a.ms || cmp(a.file,b.file));
  for (const item of order) {
    bins.sort((a,b) => a.ms-b.ms || a.index-b.index);
    bins[0].files.push(item.file);
    bins[0].ms += item.ms;
  }
  bins.sort((a,b)=>a.index-b.index);
  // All runners independently make the same plan. If any shard would be
  // empty or exceed the conservative Windows command-line budget, all fall
  // back to the same native shard partition (never a per-shard fallback).
  if (bins.some(bin => !bin.files.length || bin.files.reduce((n,path)=>n+path.length+3,0)>24_000)) return null;
  const expected = [...files].sort(cmp);
  const all = bins.flatMap(bin=>bin.files).sort(cmp);
  if (all.length !== files.length || all.some((file,i)=>file!==expected[i])) throw new Error('Shard coverage mismatch');
  return bins.map(bin=>({files:bin.files.sort(cmp),estimatedMs:bin.ms}));
}
