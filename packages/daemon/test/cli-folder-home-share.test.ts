/**
 * `open-artifacts folder home|share --exclude|--include`: the CLI trims whitespace and strips both current and legacy
 * artifact URI prefixes (including malformed fallback URIs) before sending IDs to the daemon. Also exercises
 * `looksLikeArtifact` via `folder create --project` so padded legacy URIs are not mistaken for project paths.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBRARY_ROUTES, type FolderShareStatus, type FolderSiteShare, type FolderView } from '@openartifactsai/protocol';
import { folderCommand } from '../src/cli-folders.ts';
import { projectOf } from '../src/project.ts';

const R = LIBRARY_ROUTES;
const ID = 'fld_0000000000home01';
const SUB = 'fld_0000000000sub001';
const A = 'art_0000000000aaaaaa';
const B = 'art_0000000000bbbbbb';

const siteShare = (site: string): FolderSiteShare => ({
  id: `shr_${site}01`,
  url: `https://${site}.example/f/shr_${site}01`,
  endpoint: `https://${site}.example`,
  auto: false,
  allow_copy: true,
  updated_at: '2026-12-23T10:00:00.000Z',
  members: {},
});

function view(shares?: Record<string, FolderSiteShare>): FolderView {
  return { id: ID, name: 'Overview', parentId: null, path: [], createdAt: '', updatedAt: '', pinned: false, etag: '5', shared: Boolean(shares), can: [], ...(shares ? { shares } : {}) };
}

interface RecordedCall {
  route: string;
  body: unknown;
}

async function run(sub: string, args: string[], current: FolderView = view()): Promise<{ sent: RecordedCall[]; printed: unknown[] }> {
  const sent: RecordedCall[] = [];
  const printed: unknown[] = [];
  await folderCommand(sub, {
    args,
    out: (value) => printed.push(value),
    say: () => {},
    personOnly: () => {},
    interactive: false,
    ask: async () => '',
    agent: null,
    cwd: process.cwd(),
    call: async <T>(name: string, body?: unknown): Promise<T> => {
      if (name === R.folders) return { folders: [current] } as T;
      if (name === R.foldersUpdate || name === R.foldersCreate) {
        sent.push({ route: name, body });
        return { folder: current } as T;
      }
      if (name === R.foldersShareExclude) {
        sent.push({ route: name, body });
        return { folder: current, progress: {} } as FolderShareStatus as T;
      }
      throw new Error(`unexpected ${name}`);
    },
  });
  return { sent, printed };
}

test('folder home: normalizes bare, current URI, legacy URI, query/hash, padded spellings, and malformed fallback URIs', async () => {
  const normalizedToA = [
    A,
    `  ${A}  `,
    `open-artifacts://artifact/${A}`,
    `open-artifact://artifact/${A}`,
    `open-artifacts://artifact/${A}?tab=1#top`,
    `  open-artifact://artifact/${A}?x=1#y  `,
  ];
  for (const spelling of normalizedToA) {
    const { sent, printed } = await run('home', [ID, spelling]);
    assert.deepEqual(sent, [{ route: R.foldersUpdate, body: { id: ID, home: A } }], `home normalizes ${JSON.stringify(spelling)}`);
    assert.match(String(printed[0]), new RegExp(`^${A} is its home page\\.`));
  }

  const malformedCases: Array<[string, string]> = [
    ['open-artifact://artifact/bad', 'bad'],
    ['  open-artifact://artifact/bad  ', 'bad'],
    ['open-artifacts://artifact/bad', 'bad'],
    ['  open-artifacts://artifact/bad  ', 'bad'],
    ['  not-an-artifact  ', 'not-an-artifact'],
  ];
  for (const [input, expected] of malformedCases) {
    const { sent, printed } = await run('home', [ID, input]);
    assert.deepEqual(sent, [{ route: R.foldersUpdate, body: { id: ID, home: expected } }], `home strips fallback ${JSON.stringify(input)}`);
    assert.match(String(printed[0]), new RegExp(`^${expected} is its home page\\.`));
  }

  const cleared = await run('home', [ID, 'none']);
  assert.deepEqual(cleared.sent, [{ route: R.foldersUpdate, body: { id: ID, home: null } }]);
  assert.match(String(cleared.printed[0]), /^No home page\./);

  await assert.rejects(run('home', [ID]), { code: 'invalid_argument' });
  await assert.rejects(run('home', [ID, A, B]), { code: 'invalid_argument' });
});

test('folder share --exclude/--include: trims and strips current, legacy, and malformed legacy URIs', async () => {
  const shared = view({ team: siteShare('team') });
  const items = [
    A,
    `  ${B}  `,
    `open-artifacts://artifact/${A}`,
    `open-artifact://artifact/${B}`,
    `  open-artifact://artifact/${A}?tab=1#top  `,
    'open-artifact://artifact/bad',
    '  open-artifact://artifact/bad2  ',
    '  open-artifacts://artifact/bad3  ',
    SUB,
  ];
  const expected = [A, B, A, B, A, 'bad', 'bad2', 'bad3', SUB];

  const excluded = await run('share', [ID, '--exclude', ...items], shared);
  assert.deepEqual(excluded.sent, [{ route: R.foldersShareExclude, body: { id: ID, site: 'team', exclude: expected } }]);
  assert.match(String(excluded.printed[0]), /^Left out of the share from the next send\./);

  const included = await run('share', [ID, '--include', ...items, '--site', 'team'], shared);
  assert.deepEqual(included.sent, [{ route: R.foldersShareExclude, body: { id: ID, site: 'team', include: expected } }]);
  assert.match(String(included.printed[0]), /^In the share again from the next send\./);

  const multi = view({ team: siteShare('team'), public: siteShare('public') });
  await assert.rejects(run('share', [ID, '--exclude', `open-artifact://artifact/${A}`], multi), { code: 'invalid_argument' });
});

test('folder create --project: keeps whitespace-padded legacy URIs as artifacts rather than project paths', async () => {
  const paddedMalformed = '  open-artifact://artifact/bad  ';
  const { sent } = await run('create', ['Overview', '--project', paddedMalformed]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.route, R.foldersCreate);
  const body = sent[0]!.body as { name: string; source: { kind: string; project: string }; artifacts: string[] };
  assert.equal(body.name, 'Overview');
  assert.equal(body.source.kind, 'project');
  assert.equal(body.source.project, projectOf(process.cwd()).project);
  assert.deepEqual(body.artifacts, [paddedMalformed]);
});
