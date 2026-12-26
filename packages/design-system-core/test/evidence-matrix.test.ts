/**
 * docs/references/design-system-evidence.md is the versioned comparison of Claude's native Design System artifact
 * and this type (#106, under the audit #55). It is hand-written, so this test keeps its claims checkable: every row
 * has one of four statuses and a kind of evidence, every Claude behavior names a first-party source listed with its
 * page revision and the date it was reviewed, the standalone product is never a source, a "present" row points at a
 * test, every scenario of the #55 test matrix has a result, the test run it reports names the version and commit it
 * was made at, the commands of that run cover every test a row cites, every runtime observation records its revision,
 * environment, fixture and result, a hosted or production row and a paired scenario rest on such observations, and every
 * file and heading it links to exists.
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
/** A page's published `dateModified`, or "not stated" when it publishes none. */
const PAGE_UPDATED = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z|not stated)$/;
/** A UTC timestamp the calendar and the clock have (`YYYY-MM-DDTHH:MM:SSZ`): the pattern alone takes hour 24 or minute 60. */
const isTimestamp = (value: string): boolean =>
  PAGE_UPDATED.test(value) && value !== 'not stated' && /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value.slice(11, 19)) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === `${value.slice(0, 19)}.000Z`;
/** A day the calendar has (`YYYY-MM-DD`): the pattern alone takes 2026-02-30 or month 13. */
const isDate = (value: string): boolean => ISO_DATE.test(value) && isTimestamp(`${value}T00:00:00Z`);
const RESULTS = new Set(['passed', 'failed', 'blocked', 'not run']);
const SCENARIOS = ['T55-1', 'T55-2', 'T55-3', 'T55-4', 'T55-5', 'T55-6'];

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

/** A section's table that may have no rows yet: its header cells and its rows keyed by header. */
const tableMaybeEmpty = (body: string): { header: string[]; rows: Record<string, string>[] } => {
  const lines = body.split('\n').filter((line) => line.startsWith('|'));
  assert.ok(lines.length >= 2, 'the section has a table with a header and its rule');
  const cells = (line: string) => line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim());
  const header = cells(lines[0]!);
  assert.match(lines[1]!, /^\|[-| :]+\|$/, 'the second line is the header rule');
  const rows = lines.slice(2).map((line) => {
    const row = cells(line);
    assert.equal(row.length, header.length, `row has ${header.length} cells: ${line.slice(0, 80)}`);
    return Object.fromEntries(header.map((name, i) => [name, row[i]!]));
  });
  return { header, rows };
};

/** What a runtime observation records (#55: SHA, environment, fixture, expected and obtained). */
const OBSERVATION_COLUMNS = ['ID', 'Rows', 'Product', 'Version or revision', 'Environment', 'Fixture', 'Expected', 'Observed', 'Date'];
/** Each product an observation can be of, and the kind of evidence it backs in the matrix (local rows rest on E2E tests). */
const OBSERVED_PRODUCTS = new Map([['Claude', 'production'], ['Open Artifacts host', 'hosted'], ['Open Artifacts local', 'local']]);
/** Scenarios that compare both products at run time, so they pass only with observations of both. */
const PAIRED_SCENARIOS = new Set(['T55-2', 'T55-3', 'T55-4']);

/**
 * The paired scenarios marked passed without observations of their own: among the observations a scenario's Evidence
 * cites, one of Claude and one of Open Artifacts on the same fixture. A pair recorded for another flow does not count.
 */
const unpairedPasses = (scenarios: Record<string, string>[], observations: Record<string, string>[]): string[] =>
  scenarios
    .filter((row) => PAIRED_SCENARIOS.has(row['ID']!) && row['Result'] === 'passed')
    .filter((row) => {
      const cited = new Set([...row['Evidence']!.matchAll(/\[(O-\d+)\]\(#observations\)/g)].map((m) => m[1]!));
      const own = observations.filter((o) => cited.has(o['ID']!));
      const fixtures = (pick: (product: string) => boolean) => new Set(own.filter((o) => pick(o['Product']!)).map((o) => o['Fixture']!));
      const ours = fixtures((product) => product.startsWith('Open Artifacts'));
      return ![...fixtures((product) => product === 'Claude')].some((fixture) => ours.has(fixture));
    })
    .map((row) => row['ID']!);

const links = (cell: string): string[] => [...cell.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
const withoutFragment = (url: string) => url.split('#')[0]!;

/** One key per official page: a Help Center article by its number, whatever its slug or locale; others by path. */
const sourceKey = (url: string): string => {
  const parsed = new URL(url);
  const article = parsed.hostname === 'support.claude.com' ? /\/articles\/(\d+)/.exec(parsed.pathname) : null;
  return article ? `support:${article[1]}` : `${parsed.hostname}${parsed.pathname.replace(/\/$/, '')}`;
};

/** GitHub's heading anchor, for the headings these docs use. */
const slug = (heading: string): string => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');

describe('design system evidence matrix', () => {
  it('takes only dates and times the calendar has', () => {
    for (const good of ['2026-12-24', '2024-02-29', '2026-01-31']) assert.ok(isDate(good), good);
    for (const bad of ['2026-02-30', '2025-02-29', '2026-06-31', '2026-13-01', '2026-00-10', '2026-12-00', '2026-1-01']) assert.ok(!isDate(bad), bad);
    for (const good of ['2026-12-24T00:00:00Z', '2024-02-29T23:59:59Z']) assert.ok(isTimestamp(good), good);
    for (const bad of ['2026-12-24T24:00:00Z', '2026-12-24T12:60:00Z', '2026-12-24T12:00:60Z', '2026-02-30T12:00:00Z', 'not stated']) {
      assert.ok(!isTimestamp(bad), bad);
    }
  });

  it('names its version, the date its sources were reviewed, the revision audited and the audit it serves', () => {
    const doc = text();
    const version = doc.match(/^\*\*Matrix version:\*\* (\d+)$/m);
    assert.ok(version, 'a "**Matrix version:** N" line');
    const reviewed = doc.match(/^\*\*Sources reviewed:\*\* (\S+)$/m);
    assert.ok(reviewed && isDate(reviewed[1]!), 'a "**Sources reviewed:** YYYY-MM-DD" line');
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
      const scopes = row['Scope']!.split(', ');
      for (const scope of scopes) assert.ok(SCOPES.has(scope), `${row['ID']} scope "${scope}"`);
      assert.ok(scopes.includes('native'), `${row['ID']} documents the native product; the standalone one is not a source`);
      const updated = row['Page updated']!;
      assert.ok(updated === 'not stated' || isTimestamp(updated), `${row['ID']} page updated is the page's dateModified or "not stated": ${updated}`);
      assert.ok(isDate(row['Reviewed']!), `${row['ID']} reviewed date: ${row['Reviewed']}`);
      if (row['Page updated'] !== 'not stated') {
        assert.ok(row['Page updated']!.slice(0, 10) <= row['Reviewed']!, `${row['ID']} was reviewed after its revision`);
      }
    }
    const keys = sources.map((row) => sourceKey(links(row['Source']!)[0]!));
    assert.equal(new Set(keys).size, keys.length, 'each page is listed once');
  });

  it('cites only listed first-party sources, each of them, and never the standalone product', () => {
    const doc = text();
    const listed = new Set(table(section(doc, 'Sources')).map((row) => sourceKey(links(row['Source']!)[0]!)));
    for (const link of links(doc)) {
      if (!/^https?:/.test(link)) continue;
      const url = new URL(link);
      assert.ok(!(url.hostname === 'claude.ai' && url.pathname.startsWith('/design')), `${link}: the standalone product is not a source`);
      if (!FIRST_PARTY.test(link)) continue;
      const key = sourceKey(link);
      assert.ok(listed.has(key), `${link} is listed under Sources`);
    }
    // A source counts as cited only where a row bases a Claude behavior on it: its own line under Sources is not a use.
    const used = new Set(
      table(section(doc, 'Matrix')).flatMap((row) =>
        links(row['Claude behavior and source']!).filter((link) => FIRST_PARTY.test(link)).map(sourceKey),
      ),
    );
    for (const key of listed) assert.ok(used.has(key), `${key} is cited by a row`);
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

  it('backs each kind of evidence with what it names: an E2E test for local, a unit test for editor mock', () => {
    for (const row of table(section(text(), 'Matrix'))) {
      const id = row['ID']!;
      const kinds = row['Evidence']!.split(', ');
      const linked = links(row['Open Artifacts entry point and evidence']!).map(withoutFragment);
      if (kinds.includes('local')) assert.ok(linked.some((url) => /(^|\/)e2e\/[^/]+\.test\.mjs$/.test(url)), `${id} is local, so it links the E2E test`);
      if (kinds.includes('editor mock')) assert.ok(linked.some((url) => /(^|\/)packages\/[^/]+\/test\/[^/]+\.test\.ts$/.test(url)), `${id} is an editor mock, so it links the unit test`);
    }
  });

  it('records each runtime observation with its revision, environment, fixture, expected and observed result', () => {
    const doc = text();
    const { header, rows } = tableMaybeEmpty(section(doc, 'Observations'));
    assert.deepEqual(header, OBSERVATION_COLUMNS, 'the Observations table has the columns an observation needs');
    const matrix = new Set(table(section(doc, 'Matrix')).map((row) => row['ID']!));
    const reviewed = doc.match(/^\*\*Sources reviewed:\*\* (\S+)$/m)![1]!;
    const ids = new Set<string>();
    for (const row of rows) {
      const id = row['ID']!;
      assert.match(id, /^O-\d+$/, `observation id ${id}`);
      assert.ok(!ids.has(id), `observation id ${id} is unique; a contrary observation gets an id of its own`);
      ids.add(id);
      const named = row['Rows']!.split(', ');
      for (const ds of named) assert.ok(matrix.has(ds), `${id} observes a row of the matrix: ${ds}`);
      assert.ok(OBSERVED_PRODUCTS.has(row['Product']!), `${id} product "${row['Product']}" is ${[...OBSERVED_PRODUCTS.keys()].join(' or ')}`);
      for (const column of ['Version or revision', 'Environment', 'Fixture', 'Expected', 'Observed']) {
        assert.ok(row[column] && row[column] !== '-', `${id} records its ${column.toLowerCase()}`);
      }
      assert.ok(isDate(row['Date']!), `${id} date: ${row['Date']}`);
      assert.ok(row['Date']! <= reviewed, `${id} was observed by the review date`);
    }
  });

  it('calls a row hosted or production only with an observation of that product that names the row', () => {
    const doc = text();
    const observations = tableMaybeEmpty(section(doc, 'Observations')).rows;
    for (const row of table(section(doc, 'Matrix'))) {
      const id = row['ID']!;
      const kinds = row['Evidence']!.split(', ');
      const cited = [...row['Open Artifacts entry point and evidence']!.matchAll(/\[(O-\d+)\]\(#observations\)/g)].map((m) => m[1]!);
      for (const [product, kind] of OBSERVED_PRODUCTS) {
        if (kind === 'local' || !kinds.includes(kind)) continue;
        const backing = observations.filter((o) => cited.includes(o['ID']!) && o['Product'] === product && o['Rows']!.split(', ').includes(id));
        assert.ok(backing.length > 0, `${id} is ${kind}, so it links an observation of ${product} that names ${id}`);
      }
      for (const o of cited) assert.ok(observations.some((entry) => entry['ID'] === o), `${id} links ${o}, which Observations records`);
    }
  });

  it('passes a paired scenario only when it cites observations of both products on the same fixture', () => {
    // Local tests of themes, focus and editing are not an audit of Claude (#55): T55-2, -3 and -4 compare the two
    // products at run time, so each passes only when it cites observations of Claude and Open Artifacts on one fixture.
    const doc = text();
    const observations = tableMaybeEmpty(section(doc, 'Observations')).rows;
    assert.deepEqual(unpairedPasses(table(section(doc, 'Test scenarios')), observations), []);
  });

  it('pairs each passed scenario with observations of its own, not with any pair in the table', () => {
    // One Claude and one Open Artifacts observation of an unrelated flow must not let every paired scenario pass.
    const observation = (id: string, product: string, fixture: string) => ({ ID: id, Rows: 'DS-09', Product: product, Fixture: fixture });
    const observations = [observation('O-1', 'Claude', 'fixture A'), observation('O-2', 'Open Artifacts local', 'fixture A'), observation('O-3', 'Claude', 'fixture B')];
    const scenario = (id: string, evidence: string) => ({ ID: id, Result: 'passed', Evidence: evidence });
    assert.deepEqual(unpairedPasses([scenario('T55-2', '[O-1](#observations), [O-2](#observations)')], observations), [], 'its own pair on one fixture');
    assert.deepEqual(unpairedPasses([scenario('T55-3', 'Local tests only.')], observations), ['T55-3'], 'a pair it does not cite');
    assert.deepEqual(unpairedPasses([scenario('T55-4', '[O-2](#observations), [O-3](#observations)')], observations), ['T55-4'], 'two products on different fixtures');
    assert.deepEqual(unpairedPasses([scenario('T55-2', '[O-1](#observations), [O-3](#observations)')], observations), ['T55-2'], 'Claude twice, no Open Artifacts');
    assert.deepEqual(unpairedPasses([{ ...scenario('T55-3', ''), Result: 'not run' }], observations), [], 'a scenario not passed needs none');
  });

  it('names as audited the revision of its newest version', () => {
    const doc = text();
    const version = doc.match(/^\*\*Matrix version:\*\* (\d+)$/m)![1]!;
    const audited = doc.match(/^\*\*Revision audited:\*\* `([0-9a-f]{40})`/m)![1]!;
    const history = table(section(doc, 'Version history'));
    const newest = history[history.length - 1]!;
    assert.equal(newest['Version'], version, 'the last row of the version history is the current version');
    assert.equal(newest['Revision audited'], `\`${audited}\``, 'the current version audited the revision the header names');
    assert.deepEqual(history.map((row) => Number(row['Version'])), history.map((_, i) => i + 1), 'versions count up from 1');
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

  it('records a result for every scenario of the #55 test matrix', () => {
    const rows = table(section(text(), 'Test scenarios'));
    assert.deepEqual(rows.map((row) => row['ID']), SCENARIOS);
    for (const row of rows) assert.ok(RESULTS.has(row['Result']!), `${row['ID']}: result "${row['Result']}" is one of ${[...RESULTS].join(', ')}`);
  });

  it('says which version and revision its recorded test run was made at, and that they are the current ones', () => {
    // A test that exists, a test that passed once and a test run at the audited revision are three different claims
    // (#55): the run Repeatable comparison reports must name the matrix version and the commit it ran at, so a newer
    // revision does not silently inherit an older run.
    const doc = text();
    const version = doc.match(/^\*\*Matrix version:\*\* (\d+)$/m)![1];
    const audited = doc.match(/^\*\*Revision audited:\*\* `([0-9a-f]{40})`/m)![1];
    const run = section(doc, 'Repeatable comparison').match(/^At version (\d+), at `([0-9a-f]{40})`, .*?passed (\d+) tests/ms);
    assert.ok(run, 'a paragraph "At version N, at `<commit>`, ... passed M tests"');
    assert.equal(run[1], version, 'the run is recorded for the current matrix version');
    assert.equal(run[2], audited, 'the run is recorded at the revision audited');
    const history = table(section(doc, 'Version history'));
    const current = history.find((row) => row['Version'] === version)!;
    assert.equal(current['Revision audited'], `\`${audited}\``, 'the version history gives the current version the revision audited');
  });

  const assertCitedTestsRan = (doc: string): void => {
    // A run that reports "passed M tests" certifies only the files it ran (#55, #106): a row citing a test outside the
    // command would borrow a pass that never covered it, and an E2E suite outside --only was never run with the rest.
    const commands = section(doc, 'Repeatable comparison');
    const unit = commands.match(/^\s*node --import \.\/scripts\/test-env\.mjs --test (.+)$/m);
    assert.ok(unit, 'a "node --import ./scripts/test-env.mjs --test <files>" command');
    const globs = unit[1]!.trim().split(/\s+/).map((glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`));
    const e2e = commands.match(/^\s*npm run e2e -- --only (\S+)$/m);
    assert.ok(e2e, 'an "npm run e2e -- --only <suites>" command');
    const suites = new Set(e2e[1]!.split(','));
    const base = dirname(resolve(repo, FILE));
    for (const row of table(section(doc, 'Matrix'))) {
      for (const url of links(row['Open Artifacts entry point and evidence']!).map(withoutFragment)) {
        const decoded = decodeURI(url);
        // Only a test in this checkout can be evidence for the recorded command. An absolute URL
        // otherwise resolves as an unrelated path and silently escapes the suite/glob checks below.
        if (/(^|[\\/])(e2e[\\/][^\\/]+\.test\.mjs|packages[\\/][^\\/]+[\\/]test[\\/].+\.test\.ts)$/.test(decoded)) {
          assert.ok(!/^[a-z][a-z\d+.-]*:|^[\\/]/i.test(decoded), `${row['ID']} test link must be relative to the audited checkout: ${url}`);
        }
        const path = resolve(base, decoded).slice(repo.length + 1).replace(/\\/g, '/');
        if (/^packages\/[^/]+\/test\/.+\.test\.ts$/.test(path)) assert.ok(globs.some((glob) => glob.test(path)), `${row['ID']} cites ${path}, which the recorded command runs`);
        const suite = /^e2e\/([^/]+)\.test\.mjs$/.exec(path)?.[1];
        if (suite) assert.ok(suites.has(suite), `${row['ID']} cites the E2E suite ${suite}, which --only names`);
      }
    }
  };

  it('runs every test a row cites with the commands its recorded run names', () => assertCitedTestsRan(text()));

  it('does not count an absolute test link as evidence for a recorded checkout run', () => {
    const fixture = (href: string) => [
      '', '## Matrix', '| ID | Open Artifacts entry point and evidence |', '|---|---|',
      `| DS-01 | [test](${href}) |`,
      '', '## Repeatable comparison',
      'node --import ./scripts/test-env.mjs --test packages/example/test/current.test.ts',
      'npm run e2e -- --only design-system', '',
    ].join('\n');
    for (const good of [
      '../../e2e/design-system.test.mjs',
      '../../packages/example/test/current.test.ts',
    ]) assert.doesNotThrow(() => assertCitedTestsRan(fixture(good)), good);
    for (const unrun of [
      '../../e2e/shell-snapshot.test.mjs',
      '../../packages/example/test/never.test.ts',
    ]) assert.throws(() => assertCitedTestsRan(fixture(unrun)), /which (--only names|the recorded command runs)/, unrun);
    for (const absolute of [
      'https://github.com/ianmaciel7/open-artifact/blob/main/e2e/shell-snapshot.test.mjs',
      'https://github.com/ianmaciel7/open-artifact/blob/main/e2e/design-system.test.mjs',
      'https://example.invalid/e2e/shell-snapshot.test.mjs',
      '//example.invalid/e2e/shell-snapshot.test.mjs',
      '/elsewhere/e2e/shell-snapshot.test.mjs',
      'https://github.com/ianmaciel7/open-artifact/blob/main/packages/example/test/never.test.ts',
      'https://example.invalid/%65%32%65/shell-snapshot.test.mjs',
    ]) assert.throws(() => assertCitedTestsRan(fixture(absolute)), /test link must be relative/, absolute);
  });

  it('links only files and headings that exist in this repository', () => {
    const doc = text();
    const base = dirname(resolve(repo, FILE));
    const headings = (file: string) => readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => /^#{1,6} /.test(line)).map((line) => slug(line.replace(/^#+ /, '')));
    for (const url of links(doc)) {
      if (/^(https?:|mailto:)/.test(url)) continue;
      const [path, anchor] = url.split('#') as [string, string | undefined];
      const target = path ? resolve(base, decodeURI(path)) : resolve(repo, FILE);
      assert.ok(target.startsWith(repo), `${url} stays inside the repository`);
      assert.ok(existsSync(target), `${url} exists`);
      if (anchor && target.endsWith('.md')) assert.ok(headings(target).includes(anchor), `${url}: the heading exists`);
    }
  });
});
