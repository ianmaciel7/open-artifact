// Shadow validation only. Identify exactly the local Worker bundle, assets and
// deployment inputs from the checked-out commit; no token, network or upload.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const required = ['package-lock.json', 'deploy/cloudflare/package-lock.json',
  'deploy/cloudflare/wrangler.jsonc', 'deploy/cloudflare/dist/site/worker.js',
  'deploy/cloudflare/dist/site/sheets.wasm', 'deploy/cloudflare/dist/assets/_headers'];

export function releaseManifest(root, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('Expected exact Git commit SHA');
  const files = new Map();
  function safeStat(path) {
    let abs = root;
    let st;
    for (const part of path.split('/')) {
      abs = join(abs, part);
      st = lstatSync(abs);
      if (st.isSymbolicLink()) throw new Error('Unexpected symbolic link: ' + path);
    }
    return { abs, st };
  }
  function add(path) {
    const { abs, st } = safeStat(path);
    if (st.isDirectory()) {
      for (const name of readdirSync(abs).sort()) add(path + '/' + name);
    } else if (st.isFile()) {
      const bytes = readFileSync(abs);
      files.set(path, { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    } else throw new Error('Unexpected non-file: ' + path);
  }
  for (const file of required) {
    if (!safeStat(file).st.isFile()) throw new Error('Missing regular file: ' + file);
    add(file);
  }
  add('deploy/cloudflare/dist/site');
  add('deploy/cloudflare/dist/assets');
  const entries = [...files.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!entries.some(f => f.path.startsWith('deploy/cloudflare/dist/assets/_open-artifacts/'))) throw new Error('Missing application assets');
  const body = { schema: 1, commit: sha, entries };
  return { ...body, sha256: createHash('sha256').update(JSON.stringify(body)).digest('hex') };
}

export function verifyManifest(root, sha, expected) {
  const actual = releaseManifest(root, sha);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Release manifest mismatch');
  return actual;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, filename] = process.argv.slice(2);
  if (!filename || !['create', 'verify'].includes(action)) throw new Error('Usage: node deploy/cloudflare/release-manifest.mjs create|verify MANIFEST');
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== sha) throw new Error('Checkout SHA does not match GitHub run');
  const result = action === 'create' ? releaseManifest(root, sha) : verifyManifest(root, sha, JSON.parse(readFileSync(filename, 'utf8')));
  if (action === 'create') writeFileSync(filename, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log('Release manifest ' + result.sha256 + ' (' + result.entries.length + ' files), commit ' + sha);
}
