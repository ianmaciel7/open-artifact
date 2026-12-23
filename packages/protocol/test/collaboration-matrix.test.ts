/**
 * docs/references/collaboration-matrix.md is the comments and version history part of the per-type parity audit #135.
 * This test keeps its rows in step with `artifact-types/`: one row per type in each table, the comments column equal to
 * the manifest's `openArtifacts.comments`, every cited code file holding the text cited for it, and every Claude claim
 * backed by a listed first-party source with its page date. It does not check that a Claude claim is true, and it does
 * not run the editors.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const FILE = 'docs/references/collaboration-matrix.md';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_UPDATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FIRST_PARTY = /^https:\/\/(support\.claude\.com|docs\.claude\.com|www\.anthropic\.com|anthropic\.com)\//;
const STATUSES = new Set(['present', 'partial', 'missing', 'not verified']);
/** A Claude cell: `present (E1, E2)`, `missing (E2)` or `not verified (not stated in E1 or E2)`. */
const CLAIM = /^(?:(?:present|partial|missing) \(E\d+(?:, E\d+)*\)|not verified \(not stated in E\d+(?: or E\d+)*\))$/;

const read = (path: string): string => readFileSync(join(repo, path), 'utf8').replace(/\r\n/g, '\n');

const types = (): Record<string, { comments?: boolean }> => {
  const out: Record<string, { comments?: boolean }> = {};
  for (const dir of readdirSync(join(repo, 'artifact-types'))) {
    const file = join(repo, 'artifact-types', dir, 'artifact-type.json');
    if (existsSync(file)) out[dir] = JSON.parse(readFileSync(file, 'utf8')).openArtifacts ?? {};
  }
  return out;
};

const section = (doc: string, heading: string): string => {
  const start = doc.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `a "## ${heading}" section`);
  const rest = doc.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
};

const table = (body: string): Record<string, string>[] => {
  const lines = body.split('\n').filter((line) => line.startsWith('|'));
  assert.ok(lines.length >= 3, 'the section has a table with at least one row');
  const cells = (line: string) => line.slice(1, -1).split('|').map((cell) => cell.trim());
  const header = cells(lines[0]!);
  return lines.slice(2).map((line) => {
    const row = cells(line);
    assert.equal(row.length, header.length, `row has ${header.length} cells: ${line.slice(0, 80)}`);
    return Object.fromEntries(header.map((name, i) => [name, row[i]!]));
  });
};

const typeOf = (row: Record<string, string>): string => row['Type']!.replaceAll('`', '');

/** The rows of a table, after checking it has exactly one per artifact type. */
const rowsByType = (heading: string): Record<string, string>[] => {
  const rows = table(section(read(FILE), heading));
  assert.deepEqual(rows.map(typeOf).sort(), Object.keys(types()).sort(), `${heading}: one row per artifact type`);
  return rows;
};

/** The `[name](path) `marker`` pairs of a code cell. */
const citations = (cell: string): { path: string; marker: string }[] =>
  [...cell.matchAll(/\]\(([^)\s]+)\) `([^`]+)`/g)].map((m) => ({ path: resolve(repo, dirname(FILE), m[1]!), marker: m[2]! }));

describe('collaboration matrix', () => {
  it('names its version, review date, revision and the audit it serves', () => {
    const doc = read(FILE);
    assert.match(doc, /^\*\*Matrix version:\*\* \d+$/m);
    assert.match(doc, /^\*\*Sources reviewed:\*\* \d{4}-\d{2}-\d{2}$/m);
    assert.match(doc, /^\*\*Revision audited:\*\* `[0-9a-f]{40}`/m);
    assert.match(doc, /\(https:\/\/github\.com\/ianmaciel7\/open-artifact\/issues\/135\)/);
  });

  it('gives each type the comments its manifest declares', () => {
    const manifests = types();
    for (const row of rowsByType('By type')) {
      const id = typeOf(row);
      assert.equal(row['Comments'], manifests[id]!.comments === true ? 'true' : 'not declared', `${id}: Comments`);
    }
  });

  it('cites, for every history view and restore that exists, a file holding the marker', () => {
    for (const row of rowsByType('By type')) {
      const id = typeOf(row);
      for (const [status, code] of [['History view', 'View code'], ['Restore', 'Restore code']] as const) {
        assert.ok(STATUSES.has(row[status]!), `${id}: ${status} "${row[status]}"`);
        const cited = citations(row[code]!);
        if (row[status] === 'present' || row[status] === 'partial') assert.ok(cited.length, `${id}: ${code} cites a file and marker`);
        else assert.equal(row[code], '—', `${id}: ${code} is empty`);
        for (const { path, marker } of cited) {
          assert.ok(existsSync(path), `${id}: ${path} exists`);
          assert.ok(readFileSync(path, 'utf8').includes(marker), `${id}: ${path} contains ${marker}`);
        }
        if (row[status] === 'partial') assert.ok(row['Note'], `${id}: a partial row says what exists`);
      }
    }
  });

  it('does not call a history view missing where the editor asks for the history capability', () => {
    for (const row of rowsByType('By type')) {
      const src = join(repo, 'packages', `${typeOf(row)}-editor`, 'src');
      if (row['History view'] !== 'missing' || !existsSync(src)) continue;
      for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(file)) continue;
        assert.doesNotMatch(readFileSync(join(src, file), 'utf8'), /useCapability\('history'\)|wireVersionHistory/, `${typeOf(row)}: ${file}`);
      }
    }
  });

  it('backs every Claude claim with a listed, dated first-party source', () => {
    const sources = new Map(table(section(read(FILE), 'Sources')).map((row) => [row['ID']!, row]));
    for (const [id, row] of sources) {
      const url = /\]\(([^)\s]+)\)/.exec(row['Source']!)?.[1];
      assert.ok(url && FIRST_PARTY.test(url), `${id} is a first-party page`);
      assert.match(row['Page updated']!, PAGE_UPDATED, `${id}: the page's dateModified`);
      assert.match(row['Reviewed']!, ISO_DATE, `${id}: when it was read`);
    }
    for (const row of rowsByType('Claude comparison')) {
      for (const column of ['Claude comments', 'Claude history view', 'Claude restore']) {
        const cell = row[column]!;
        assert.match(cell, CLAIM, `${typeOf(row)}: ${column}`);
        for (const [ref] of cell.matchAll(/E\d+/g)) assert.ok(sources.has(ref), `${typeOf(row)}: ${ref} is listed under Sources`);
      }
    }
  });
});
