/**
 * docs/references/export-matrix.md is the export part of the per-type parity audit #135: what each type's Export tab
 * offers, what its manifest (`openArtifacts.exports`) tells agents, and what Claude's Help Center says the matching
 * Claude artifact exports. The formats an agent is told about come from the manifest (`typeLine`'s "Exports:"), and
 * the summary tables people read are written by hand, so both drift from the editors. This test reads the Export tab
 * lists from the editors' code and keeps the manifest, the agent's line, the summary tables and the matrix in step
 * with them. It also keeps the matrix's Claude claims checkable: a first-party source with its page revision behind
 * each, one of four statuses, and an Open Artifacts format behind every "present" row. It does not check that a
 * Claude claim is true.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { boardExportFormats } from '../../whiteboard-editor/src/services/export-formats.ts';
import { exportFormats as designExportFormats } from '../../design-editor/src/lib/export-formats.ts';
import { DASHBOARD_EXPORT_FORMATS } from '../../data-editor/src/export/formats.ts';
import { EXPORT_FORMATS as MOTION_EXPORT_FORMATS } from '../../motion-editor/src/export/options.ts';
import { typeLine } from '../src/index.ts';

const repo = resolve(import.meta.dirname, '..', '..', '..');
const FILE = 'docs/references/export-matrix.md';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_UPDATED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FIRST_PARTY = /^https:\/\/(support\.claude\.com|docs\.claude\.com|www\.anthropic\.com|anthropic\.com)\//;
const STATUSES = new Set(['present', 'partial', 'missing', 'not verified']);

/** An Export tab id that names its file differently in the manifest. */
const MANIFEST_NAME: Record<string, string> = { video: 'mp4', markdown: 'md' };
/** Export tab rows that make no file, so no manifest names them. */
const NO_FILE = new Set(['print']);
/** How the summary tables write each manifest format. */
const SHOWN_AS: Record<string, string> = {
  png: 'PNG', gif: 'GIF', mp4: 'MP4', mov: 'MOV', json: 'JSON', html: 'HTML', zip: 'ZIP', pdf: 'PDF', pptx: 'PPTX',
  jpeg: 'JPEG', xlsx: 'XLSX', csv: 'CSV', md: 'Markdown', docx: 'Word', svg: 'SVG',
};

const read = (path: string): string => readFileSync(join(repo, path), 'utf8').replace(/\r\n/g, '\n');

/** The ids in the body of `export function <name>(`, up to its closing brace at the start of a line. */
const formatsInFunction = (path: string, name: string): string[] => {
  const source = read(path);
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${path} has ${name}()`);
  const body = source.slice(start, source.indexOf('\n}\n', start));
  return [...body.matchAll(/format: '(\w+)'/g)].map((m) => m[1]!);
};

/**
 * Each type's Export tab, from its editor. Four lists are imported; Slides, Docs and Sheets build theirs inside
 * modules that need a browser session, so their ids are read from the source that lists them.
 */
const exportTab = (): Record<string, string[]> => {
  const docs = read('packages/docs-editor/src/app/shell.ts');
  const labels = /const labels: Record<DocExportFormat, string> = \{([^}]*)\}/.exec(docs);
  assert.ok(labels, 'docs-editor/src/app/shell.ts lists its export labels');
  const sheets = ['file-export.ts', 'xlsx-download.ts']
    .flatMap((file) => [...read(`packages/sheets-editor/src/export/${file}`).matchAll(/createFileExport\('(\w+)'/g)].map((m) => m[1]!));
  const scene = { artboard: null, pageArtboards: 1, canvasArtboards: 1 } as unknown as Parameters<typeof designExportFormats>[0];
  return {
    slides: formatsInFunction('packages/slides-editor/src/services/shell.ts', 'exportFormats'),
    design: designExportFormats(scene).map((f) => f.format),
    'design-system': [],
    whiteboard: boardExportFormats({ empty: false, flows: true, video: 'yes' }).map((f) => f.format),
    sheets,
    data: [...DASHBOARD_EXPORT_FORMATS],
    docs: [...labels[1]!.matchAll(/(\w+):/g)].map((m) => m[1]!),
    motion: [...MOTION_EXPORT_FORMATS],
    page: [],
  };
};

const manifests = (): Record<string, { title: string; when?: string; description: string; exports: string[] }> => {
  const out: Record<string, { title: string; when?: string; description: string; exports: string[] }> = {};
  for (const dir of readdirSync(join(repo, 'artifact-types'))) {
    const file = join(repo, 'artifact-types', dir, 'artifact-type.json');
    if (!existsSync(file)) continue;
    const m = JSON.parse(readFileSync(file, 'utf8'));
    out[dir] = { title: m.title, when: m.when, description: m.description, exports: m.openArtifacts?.exports ?? [] };
  }
  return out;
};

/** The manifest names of the files a type's Export tab makes. */
const fileFormats = (ids: readonly string[]): string[] =>
  [...new Set(ids.filter((id) => !NO_FILE.has(id)).map((id) => MANIFEST_NAME[id] ?? id))];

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
  const cells = (line: string) => line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim());
  const header = cells(lines[0]!);
  assert.match(lines[1]!, /^\|[-| :]+\|$/);
  return lines.slice(2).map((line) => {
    const row = cells(line);
    assert.equal(row.length, header.length, `row has ${header.length} cells: ${line.slice(0, 80)}`);
    return Object.fromEntries(header.map((name, i) => [name, row[i]!]));
  });
};

const ids = (cell: string): string[] => [...cell.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]!);
const links = (cell: string): string[] => [...cell.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);

/** Source paths that establish each type's export list (both files for Sheets). */
const CODE_EVIDENCE: Record<string, readonly string[]> = {
  slides: ['packages/slides-editor/src/services/shell.ts'],
  design: ['packages/design-editor/src/lib/export-formats.ts'],
  'design-system': ['artifact-types/design-system/artifact-type.json'],
  whiteboard: ['packages/whiteboard-editor/src/services/export-formats.ts'],
  sheets: ['packages/sheets-editor/src/export/file-export.ts', 'packages/sheets-editor/src/export/xlsx-download.ts'],
  data: ['packages/data-editor/src/export/formats.ts'],
  docs: ['packages/docs-editor/src/app/shell.ts'],
  motion: ['packages/motion-editor/src/export/options.ts'],
  page: ['artifact-types/page/artifact-type.json'],
};

const assertCodeReferences = (id: string, cell: string): void => {
  const expected = CODE_EVIDENCE[id];
  assert.ok(expected, `${id}: the test knows its export evidence paths`);
  const referenced = new Set(links(cell).map((link) => resolve(repo, dirname(FILE), link)));
  for (const path of expected) {
    assert.ok(referenced.has(resolve(repo, path)), `${id}: Code cites ${path}`);
  }
  for (const path of referenced) assert.ok(existsSync(path), `${id}: ${path} exists`);
};

/** A summary table's Exports cell for each type, keyed by the type id or name in its first cell. */
const summaryExports = (path: string, column: number, keyOf: (cell: string) => string | null): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const line of read(path).split('\n')) {
    if (!line.startsWith('| ')) continue;
    const cells = line.slice(1, -1).split('|').map((c) => c.trim());
    const key = keyOf(cells[0]!);
    if (key && !(key in out) && cells[column] !== undefined) out[key] = cells[column]!;
  }
  return out;
};

/** README summaries contain only declared formats, unlike the longer guides which also describe ZIP archives. */
const assertReadmeExports = (cell: string, formats: readonly string[], where: string): void => {
  const listed = cell === '—' ? [] : cell.split(/[,、]/).map((format) => format.trim());
  const expected = formats.map((format) => {
    const label = SHOWN_AS[format];
    assert.ok(label, `${where}: the test knows the display name of ${format}`);
    return label;
  });
  assert.deepEqual([...listed].sort(), [...expected].sort(), `${where}: README exports match the manifest`);
};

const README_NAMES: Record<string, string> = {
  Slides: 'slides', Design: 'design', 'Design System': 'design-system', Whiteboard: 'whiteboard', Sheets: 'sheets',
  Data: 'data', Docs: 'docs', Motion: 'motion', Page: 'page',
};

const parseSources = (rows: readonly Record<string, string>[]): Map<string, Record<string, string>> => {
  const sources = new Map<string, Record<string, string>>();
  for (const row of rows) {
    const id = row['ID'] ?? '';
    assert.match(id, /^E\d+$/);
    assert.ok(!sources.has(id), `${id}: duplicate source ID`);
    sources.set(id, row);
  }
  for (const [id, row] of sources) {
    const source = row['Source'] ?? '';
    const stripped = source.replace(/\[[^\]]*\]\([^)]*\)/g, '');
    assert.doesNotMatch(stripped, /https?:\/\//i, `${id} contains no bare URL`);
    const urls = links(source);
    assert.equal(urls.length, 1, `${id} cites exactly one source link`);
    assert.ok(FIRST_PARTY.test(urls[0]!), `${id} is a first-party page`);
    assert.match(row['Page updated'] ?? '', PAGE_UPDATED, `${id}: the page's dateModified`);
    assert.match(row['Reviewed'] ?? '', ISO_DATE, `${id}: when it was read`);
  }
  return sources;
};

describe('export matrix', () => {
  it('every format an Export tab makes is declared in the type manifest agents read', () => {
    const tab = exportTab();
    const types = manifests();
    assert.deepEqual(Object.keys(tab).sort(), Object.keys(types).sort(), 'the test knows every artifact type');
    for (const [id, offered] of Object.entries(tab)) {
      const declared = types[id]!.exports;
      assert.deepEqual([...declared].sort(), fileFormats(offered).sort(), `${id}: openArtifacts.exports matches its Export tab (${offered.join(', ')})`);
    }
  });

  it("the agent's line for each type names every file its Export tab makes", () => {
    const types = manifests();
    for (const [id, offered] of Object.entries(exportTab())) {
      const line = typeLine({ id, ...types[id]! });
      for (const format of fileFormats(offered)) assert.ok(line.includes(format.toUpperCase()), `${id}: "${line.slice(-80)}" names ${format}`);
    }
  });

  it('the summary tables list every declared format', () => {
    const types = manifests();
    const tables: [string, Record<string, string>][] = [
      ['docs/artifact-types.md', summaryExports('docs/artifact-types.md', 5, (c) => /^`([a-z-]+)`$/.exec(c)?.[1] ?? null)],
      ['docs/artifact-types.zh-CN.md', summaryExports('docs/artifact-types.zh-CN.md', 5, (c) => /^`([a-z-]+)`$/.exec(c)?.[1] ?? null)],
      ...['README.md', 'README.zh-CN.md', 'README.ja.md'].map((path): [string, Record<string, string>] =>
        [path, summaryExports(path, 3, (c) => README_NAMES[/^\*\*(.+)\*\*$/.exec(c)?.[1] ?? ''] ?? null)]),
    ];
    for (const [path, rows] of tables) {
      for (const [id, type] of Object.entries(types)) {
        const cell = rows[id];
        assert.ok(cell !== undefined, `${path} has a row for ${id}`);
        if (path.startsWith('README')) assertReadmeExports(cell, type.exports, `${path}: ${id}`);
        else for (const format of type.exports) assert.ok(cell.includes(SHOWN_AS[format]!), `${path}: ${id} lists ${SHOWN_AS[format]} (${cell})`);
      }
    }
  });

  it('rejects stale, partial-token, duplicate and invented README export labels', () => {
    assert.doesNotThrow(() => assertReadmeExports('PNG, JPEG', ['png', 'jpeg'], 'design'));
    assert.doesNotThrow(() => assertReadmeExports('JPEG、PNG', ['png', 'jpeg'], 'design'));
    assert.doesNotThrow(() => assertReadmeExports('—', [], 'page'));
    assert.throws(() => assertReadmeExports('APNG, JPEG', ['png', 'jpeg'], 'design'), /README exports match/);
    assert.throws(() => assertReadmeExports('PNG, JPEG, PDF', ['png', 'jpeg'], 'design'), /README exports match/);
    assert.throws(() => assertReadmeExports('PNG, JPEG, PNG', ['png', 'jpeg'], 'design'), /README exports match/);
    assert.throws(() => assertReadmeExports('PNG, JPEG,', ['png', 'jpeg'], 'design'), /README exports match/);
    assert.throws(() => assertReadmeExports('PDF', [], 'page'), /README exports match/);
  });

  it('names its version, review date, revision and the audits it serves', () => {
    const doc = read(FILE);
    assert.match(doc, /^\*\*Matrix version:\*\* \d+$/m);
    const reviewed = /^\*\*Sources reviewed:\*\* (\S+)$/m.exec(doc);
    assert.ok(reviewed && ISO_DATE.test(reviewed[1]!), 'a "**Sources reviewed:** YYYY-MM-DD" line');
    assert.match(doc, /^\*\*Revision audited:\*\* `[0-9a-f]{40}`/m);
    assert.match(doc, /\(https:\/\/github\.com\/ianmaciel7\/open-artifact\/issues\/135\)/, 'links the parity audit #135');
    assert.match(doc, /\]\(design-system-evidence\.md\)/, 'links the Design System matrix instead of repeating it');
    assert.match(doc, /\]\(mcp-action-matrix\.md\)/, 'links the agent action matrix');
  });

  it('lists the Export tab and the declared formats of every type as the code has them', () => {
    const tab = exportTab();
    const types = manifests();
    const rows = table(section(read(FILE), 'Formats by type'));
    assert.deepEqual(rows.map((r) => ids(r['Type']!)[0]), Object.keys(tab), 'one row per type, in the summary order');
    for (const row of rows) {
      const id = ids(row['Type']!)[0]!;
      assert.deepEqual(ids(row['Export tab']!), tab[id], `${id}: the Export tab column`);
      assert.deepEqual(ids(row['Declared to agents']!), types[id]!.exports, `${id}: the declared column`);
      assertCodeReferences(id, row['Code']!);
    }
  });

  it('requires the real export source in every Code cell, not just an existing link', () => {
    const rows = table(section(read(FILE), 'Formats by type'));
    for (const row of rows) assertCodeReferences(ids(row['Type']!)[0]!, row['Code']!);
    const sheet = rows.find((r) => ids(r['Type']!)[0] === 'sheets')!;
    const whiteboard = rows.find((r) => ids(r['Type']!)[0] === 'whiteboard')!;
    const sheetLinks = links(sheet['Code']!);
    assert.equal(sheetLinks.length, 2);
    assert.throws(() => assertCodeReferences('whiteboard', '—'), /Code cites/);
    assert.throws(() => assertCodeReferences('whiteboard', sheet['Code']!), /Code cites/);
    assert.throws(() => assertCodeReferences('sheets', `[CSV](${sheetLinks[0]})`), /xlsx-download/);
    assert.throws(() => assertCodeReferences('sheets', `[CSV](${sheetLinks[0]}), [CSV again](${sheetLinks[0]})`), /xlsx-download/);
    assert.throws(() => assertCodeReferences('whiteboard', whiteboard['Code']! + ', [missing](../../no-such-export-evidence.ts)'), /exists/);
  });

  it('backs every Claude claim with a listed first-party source, a status and, when present, an Export tab format', () => {
    const doc = read(FILE);
    const sources = parseSources(table(section(doc, 'Sources')));
    const tab = exportTab();
    const rows = table(section(doc, 'Claude comparison'));
    for (const row of rows) {
      const type = ids(row['Type']!)[0]!;
      assert.ok(type in tab, `${type} is a type`);
      const status = row['Status']!;
      assert.ok(STATUSES.has(status), `${type}: status "${status}"`);
      const cited = [...row['Source']!.matchAll(/\bE\d+\b/g)].map((m) => m[0]);
      assert.ok(cited.length, `${type}: names a source`);
      for (const ref of cited) assert.ok(sources.has(ref), `${type}: ${ref} is listed under Sources`);
      const formats = ids(row['Open Artifacts']!);
      if (status === 'present' || status === 'partial') {
        assert.ok(formats.length, `${type} ${row['Claude export']}: a ${status} row names the Export tab format`);
        for (const f of formats) assert.ok(tab[type]!.includes(f), `${type}: \`${f}\` is in its Export tab`);
      } else {
        assert.equal(formats.length, 0, `${type} ${row['Claude export']}: a ${status} row names no format`);
      }
      if (status === 'not verified') assert.match(row['Source']!, /not stated/, `${type}: says what the source leaves out`);
    }
    for (const type of Object.keys(tab)) assert.ok(rows.some((r) => ids(r['Type']!)[0] === type), `${type} has a Claude row`);
  });

  it('rejects duplicate source IDs and multi-link or non-first-party source rows', () => {
    const valid = {
      ID: 'E1',
      Source: '[Claude Help](https://support.claude.com/en/articles/1)',
      'Page updated': '2026-01-01T00:00:00Z',
      Reviewed: '2026-01-02',
    };
    assert.equal(parseSources([valid]).size, 1);
    assert.ok(parseSources(table(section(read(FILE), 'Sources'))).size > 0);
    assert.throws(() => parseSources([valid, { ...valid }]), /duplicate source ID/);
    assert.throws(
      () => parseSources([{ ...valid, Source: '[External](https://example.com/a)' }, valid]),
      /duplicate source ID/,
    );
    assert.throws(() => parseSources([{ ...valid, Source: 'plain text' }]), /exactly one source link/);
    assert.throws(
      () => parseSources([{ ...valid, Source: `${valid.Source} https://example.com/extra` }]),
      /bare URL/,
    );
    assert.throws(
      () => parseSources([{ ...valid, Source: 'https://support.claude.com/en/articles/1' }]),
      /bare URL/,
    );
    assert.throws(
      () => parseSources([{ ...valid, Source: `${valid.Source}, [Docs](https://docs.claude.com/en/a)` }]),
      /exactly one source link/,
    );
    assert.throws(
      () => parseSources([{ ...valid, Source: `${valid.Source}, [External](https://example.com/a)` }]),
      /exactly one source link/,
    );
    assert.throws(
      () => parseSources([{ ...valid, Source: '[External](https://example.com/a)' }]),
      /first-party page/,
    );
    assert.throws(() => parseSources([{ ...valid, 'Page updated': '2026-01-01' }]), /dateModified/);
    assert.throws(() => parseSources([{ ...valid, Reviewed: '01/02/2026' }]), /when it was read/);
  });
});
