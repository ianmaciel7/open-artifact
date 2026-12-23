/**
 * docs/references/design-system-evidence.md is the versioned comparison of Claude's native Design System artifact
 * and this type (#106, under the audit #55). It is hand-written, so this test keeps its claims checkable: every row
 * has one of four statuses and a kind of evidence, every Claude behavior names a first-party source listed with the
 * date it was reviewed, a "present" row points at a test, and every file it links to exists.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const FILE = 'docs/references/design-system-evidence.md';
const STATUSES = new Set(['present', 'partial', 'missing', 'not verified']);
const EVIDENCE = new Set(['source only', 'editor mock', 'local', 'hosted', 'production', 'none']);
const SCOPES = new Set(['native', 'Claude Code', 'standalone', 'artifacts']);
const FIRST_PARTY = /^https:\/\/(support\.claude\.com|docs\.claude\.com|academy\.claude\.com|www\.anthropic\.com|anthropic\.com)\//;
const ISSUE = /\(https:\/\/github\.com\/ianmaciel7\/open-artifact\/issues\/(\d+)\)/g;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const text = (): string => readFileSync(resolve(repo, FILE), 'utf8').replace(/\r\n/g, '\n');

/** The section under a `## ` heading, up to the next one. */
const section = (doc: string, heading: string): string => {
  const start = doc.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `${FILE} has a "## ${heading}" section`);
  const rest = doc.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
};

/** The first Markdown table of a section, as rows of trimmed cells keyed by header. */
const table = (body: string): Record<string, string>[] => {
  const lines = body.split('\n').filter((line) => line.startsWith('|'));
  assert.ok(lines.length >= 3, 'the section has a table with at least one row');
  // Split on pipes that are not escaped (`\|` inside a cell).
  const cells = (line: string) => line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim());
  const header = cells(lines[0]!);
  assert.match(lines[1]!, /^\|[-| :]+\|$/, 'the second line is the header rule');
  return lines.slice(2).map((line) => {
    const row = cells(line);
    assert.equal(row.length, header.length, `row has ${header.length} cells: ${line.slice(0, 80)}`);
    return Object.fromEntries(header.map((name, i) => [name, row[i]!]));
  });
};

const links = (cell: string): string[] => [...cell.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
const withoutFragment = (url: string) => url.split('#')[0]!;

describe('design system evidence matrix', () => {
  it('names its version, the date its sources were reviewed, the revision audited and the audit it serves', () => {
    const doc = text();
    const version = doc.match(/^\*\*Matrix version:\*\* (\d+)$/m);
    assert.ok(version, 'a "**Matrix version:** N" line');
    const reviewed = doc.match(/^\*\*Sources reviewed:\*\* (\S+)$/m);
    assert.ok(reviewed && ISO_DATE.test(reviewed[1]!), 'a "**Sources reviewed:** YYYY-MM-DD" line');
    assert.match(doc, /^\*\*Revision audited:\*\* `[0-9a-f]{40}`/m, 'the full commit audited');
    assert.match(doc, /\(https:\/\/github\.com\/ianmaciel7\/open-artifact\/issues\/55\)/, 'links the parity audit #55');
    const history = table(section(doc, 'Version history'));
    assert.ok(history.some((row) => row['Version'] === version[1]), 'the version history lists the current version');
  });

  it('lists each first-party source with its scope and the date it was reviewed', () => {
    const doc = text();
    const sources = table(section(doc, 'Sources'));
    const ids = new Set<string>();
    for (const row of sources) {
      assert.match(row['ID']!, /^S\d+$/, `source id ${row['ID']}`);
      assert.ok(!ids.has(row['ID']!), `source id ${row['ID']} is unique`);
      ids.add(row['ID']!);
      const [url, ...more] = links(row['Source']!);
      assert.ok(url && more.length === 0, `${row['ID']} links one page`);
      assert.match(url, FIRST_PARTY, `${row['ID']} is a first-party Anthropic page`);
      for (const scope of row['Scope']!.split(', ')) assert.ok(SCOPES.has(scope), `${row['ID']} scope "${scope}"`);
      assert.match(row['Reviewed']!, ISO_DATE, `${row['ID']} reviewed date`);
    }
  });

  it('gives every row a status, a kind of evidence, a scope and a tracking issue or next action', () => {
    const rows = table(section(text(), 'Matrix'));
    assert.ok(rows.length >= 15, 'one row per documented workflow');
    const ids = new Set<string>();
    for (const row of rows) {
      const id = row['ID']!;
      assert.match(id, /^DS-\d{2}$/, `row id ${id}`);
      assert.ok(!ids.has(id), `row id ${id} is unique`);
      ids.add(id);
      assert.ok(STATUSES.has(row['Status']!), `${id} status "${row['Status']}" is present, partial, missing or not verified`);
      for (const kind of row['Evidence']!.split(', ')) assert.ok(EVIDENCE.has(kind), `${id} evidence "${kind}"`);
      for (const scope of row['Scope']!.split(', ')) assert.ok(SCOPES.has(scope), `${id} scope "${scope}"`);
      const tracking = row['Tracking / next action']!;
      assert.ok([...tracking.matchAll(ISSUE)].length > 0 || /^(Proposed|None):/.test(tracking), `${id} names an issue, or says "Proposed:" or "None:"`);
    }
  });

  it('bases every Claude behavior on a source it lists, unless the row says it is not verified', () => {
    const doc = text();
    const listed = new Set(table(section(doc, 'Sources')).map((row) => withoutFragment(links(row['Source']!)[0]!)));
    for (const row of table(section(doc, 'Matrix'))) {
      const urls = links(row['Claude behavior and source']!).filter((url) => /^https?:/.test(url));
      for (const url of urls) {
        assert.match(url, FIRST_PARTY, `${row['ID']} cites only first-party pages for Claude: ${url}`);
        assert.ok(listed.has(withoutFragment(url)), `${row['ID']} cites ${withoutFragment(url)}, which Sources lists with its review date`);
      }
      if (row['Status'] !== 'not verified') assert.ok(urls.length > 0, `${row['ID']} cites the source of the Claude behavior it compares`);
    }
  });

  it('points a present row at a test, and never calls source alone present', () => {
    for (const row of table(section(text(), 'Matrix'))) {
      if (row['Status'] !== 'present') continue;
      const kinds = row['Evidence']!.split(', ');
      assert.ok(!kinds.every((kind) => kind === 'source only' || kind === 'none'), `${row['ID']} is present on more than source`);
      const tests = links(row['Open Artifacts entry point and evidence']!).filter((url) => /(^|\/)(e2e|test)\//.test(url));
      assert.ok(tests.length > 0, `${row['ID']} links the test that shows it`);
    }
  });

  it('lists the remaining work by row, and only rows that are not present', () => {
    const doc = text();
    const status = new Map(table(section(doc, 'Matrix')).map((row) => [row['ID']!, row['Status']!]));
    const items = section(doc, 'Priorities').split('\n').filter((line) => /^\d+\. /.test(line));
    assert.ok(items.length > 0, 'a numbered priority list');
    for (const item of items) {
      const named = [...item.matchAll(/\bDS-\d{2}\b/g)].map((m) => m[0]);
      assert.ok(named.length > 0, `priority names its rows: ${item.slice(0, 60)}`);
      for (const id of named) {
        assert.ok(status.has(id), `priority names a row of the matrix: ${id}`);
        assert.notEqual(status.get(id), 'present', `${id} is already present`);
      }
    }
  });

  it('links only files that exist in this repository', () => {
    const doc = text();
    const base = dirname(resolve(repo, FILE));
    for (const url of links(doc)) {
      if (/^(https?:|mailto:|#)/.test(url)) continue;
      const path = resolve(base, decodeURI(withoutFragment(url)));
      assert.ok(path.startsWith(repo), `${url} stays inside the repository`);
      assert.ok(existsSync(path), `${url} exists`);
    }
  });
});
