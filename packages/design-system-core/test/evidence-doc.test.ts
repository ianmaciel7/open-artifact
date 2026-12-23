/**
 * The Design System evidence baseline (docs/references/design-system-evidence.md, issue #55) is an audit, so its
 * shape is checked here: every vendor claim cites an official source listed with its revision and the day it was
 * read, every capability carries one status from a fixed set (present, partial, absent, not verified) and the scope
 * of its evidence, a status of present links a test, the standalone product is never a source, every scenario of the
 * test matrix has a result from a fixed set, and every link into the repository resolves (anchors included).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const FILE = 'docs/references/design-system-evidence.md';
const doc = readFileSync(join(repo, FILE), 'utf8').replace(/\r\n/g, '\n');

const OFFICIAL_HOSTS = new Set(['support.claude.com', 'academy.claude.com', 'docs.claude.com', 'www.anthropic.com', 'anthropic.com']);
const STATUSES = new Set(['Present', 'Partial', 'Absent', 'Not verified']);
const SCOPES = new Set(['static', 'local', 'host', 'production']);
const RESULTS = new Set(['passed', 'failed', 'blocked', 'not run']);
const SCENARIOS = ['T55-1', 'T55-2', 'T55-3', 'T55-4', 'T55-5', 'T55-6'];

/** The section under a `## ` heading, up to the next one. */
function section(title: string): string {
  const start = doc.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `${FILE} has a "## ${title}" section`);
  const rest = doc.slice(start + title.length + 5);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}

/** Splits a Markdown table row into its cells; a `|` inside a link or code is not expected here. */
const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

/** The first table of a section, as header names and rows keyed by them. */
function table(text: string): { header: string[]; rows: Record<string, string>[] } {
  const lines = text.split('\n').filter((line) => line.trim().startsWith('|'));
  assert.ok(lines.length >= 3, 'the section has a table with at least one row');
  const header = cells(lines[0]!);
  const rows = lines.slice(2).map((line) => {
    const values = cells(line);
    assert.equal(values.length, header.length, `row has ${header.length} cells: ${line.slice(0, 80)}`);
    return Object.fromEntries(header.map((name, i) => [name, values[i]!]));
  });
  return { header, rows };
}

const links = (text: string): string[] => [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);

/** One key per official page: a Help Center article by its number, whatever its slug or locale; others by path. */
function sourceKey(url: string): string {
  const parsed = new URL(url);
  const article = parsed.hostname === 'support.claude.com' ? /\/articles\/(\d+)/.exec(parsed.pathname) : null;
  return article ? `support:${article[1]}` : `${parsed.hostname}${parsed.pathname.replace(/\/$/, '')}`;
}

/** GitHub's heading anchor, for the headings these docs use. */
const slug = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');

const sources = () => table(section('Sources'));
const capabilities = () => table(section('Capabilities'));

describe('Design System evidence baseline', () => {
  it('names the Open Artifacts revision it was taken at', () => {
    assert.match(doc, /Baseline: Open Artifacts `[0-9a-f]{7,40}`/);
  });

  it('lists each official source with its revision and the day it was read', () => {
    const { header, rows } = sources();
    assert.deepEqual(header, ['ID', 'Source', 'Product', 'Revision', 'Read']);
    const ids = new Set<string>();
    for (const row of rows) {
      assert.match(row.ID!, /^S\d+$/);
      assert.ok(!ids.has(row.ID!), `${row.ID} is listed once`);
      ids.add(row.ID!);
      const [url, ...more] = links(row.Source!);
      assert.ok(url && more.length === 0, `${row.ID} links one page`);
      const parsed = new URL(url);
      assert.equal(parsed.protocol, 'https:', `${row.ID} is https`);
      assert.ok(OFFICIAL_HOSTS.has(parsed.hostname), `${row.ID} is on an official Anthropic domain, not ${parsed.hostname}`);
      assert.equal(row.Product, 'native', `${row.ID} documents the native product; the standalone one is not a source`);
      assert.match(row.Revision!, /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z|not stated)$/, `${row.ID} revision is the page's dateModified or "not stated"`);
      assert.match(row.Read!, /^\d{4}-\d{2}-\d{2}$/, `${row.ID} read date`);
      if (row.Revision !== 'not stated') assert.ok(row.Revision!.slice(0, 10) <= row.Read!, `${row.ID} was read after its revision`);
    }
    const keys = rows.map((row) => sourceKey(links(row.Source!)[0]!));
    assert.equal(new Set(keys).size, keys.length, 'each page is listed once');
  });

  it('gives every capability one status and the scope of its evidence', () => {
    const { header, rows } = capabilities();
    assert.deepEqual(header, ['Capability', 'Claude (native)', 'Status', 'Scope', 'Open Artifacts evidence', 'Missing comparison evidence']);
    for (const row of rows) {
      const name = row.Capability!;
      assert.ok(STATUSES.has(row.Status!), `${name}: status "${row.Status}" is one of ${[...STATUSES].join(', ')}`);
      const scope = row.Scope!.split(/,\s*/);
      assert.ok(scope.length > 0 && scope.every((item) => SCOPES.has(item)), `${name}: scope "${row.Scope}" is drawn from ${[...SCOPES].join(', ')}`);
      if (row.Status === 'Present') {
        assert.ok(links(row['Open Artifacts evidence']!).some((link) => /\/test\/|\.test\./.test(link)), `${name}: present links the test that shows it`);
        assert.ok(scope.some((item) => item !== 'static'), `${name}: present needs more than reading the source`);
      }
      const cited = links(row['Claude (native)']!).filter((link) => /^https?:/.test(link));
      if (cited.length === 0) assert.equal(row.Status, 'Not verified', `${name}: a behavior no official source documents is not verified`);
    }
  });

  it('cites only listed official sources, and never the standalone product', () => {
    const listed = new Set(sources().rows.map((row) => sourceKey(links(row.Source!)[0]!)));
    const used = new Set<string>();
    for (const link of links(doc)) {
      if (!/^https?:/.test(link)) continue;
      const url = new URL(link);
      assert.ok(!(url.hostname === 'claude.ai' && url.pathname.startsWith('/design')), `${link}: the standalone product is not a source`);
      if (!OFFICIAL_HOSTS.has(url.hostname)) continue;
      const key = sourceKey(link);
      assert.ok(listed.has(key), `${link} is listed under Sources`);
      used.add(key);
    }
    for (const key of listed) assert.ok(used.has(key), `${key} is cited by a capability`);
  });

  it('records a result for every scenario of the test matrix', () => {
    const { header, rows } = table(section('Test scenarios'));
    assert.deepEqual(header.slice(0, 2), ['ID', 'Scenario']);
    assert.ok(header.includes('Result'));
    assert.deepEqual(rows.map((row) => row.ID), SCENARIOS);
    for (const row of rows) assert.ok(RESULTS.has(row.Result!), `${row.ID}: result "${row.Result}" is one of ${[...RESULTS].join(', ')}`);
  });

  it('links only files and headings that exist in the repository', () => {
    const base = dirname(join(repo, FILE));
    for (const link of links(doc)) {
      if (/^[a-z]+:/.test(link) || link.startsWith('#')) continue;
      const [path, anchor] = link.split('#') as [string, string | undefined];
      const target = resolve(base, path);
      assert.ok(existsSync(target), `${link} exists`);
      if (anchor && target.endsWith('.md')) {
        const headings = readFileSync(target, 'utf8').split(/\r?\n/).filter((line) => /^#{1,6} /.test(line)).map((line) => slug(line.replace(/^#+ /, '')));
        assert.ok(headings.includes(anchor), `${link}: the heading exists`);
      }
    }
  });
});
