/**
 * Project folder source matching (`sourceMatcher` in `folder-shares.ts`): an explicit `record.project` is
 * authoritative, matching `Tools.projectScope`; only records without one fall back to physical folder location.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ArtifactRecord, FolderSource } from '@openartifactsai/protocol';
import { FolderShares, sourceMatcher } from '../src/folder-shares.ts';
import { FolderStore } from '../src/folders.ts';
import { ArtifactStore } from '../src/store.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function makeRecord(overrides: Partial<ArtifactRecord> & Pick<ArtifactRecord, 'id' | 'root'>): ArtifactRecord {
  return {
    type: 'slides',
    typeSource: null,
    typeRelease: null,
    owner: null,
    createdBy: null,
    title: overrides.id,
    createdAt: NOW,
    updatedAt: NOW,
    pinnedAt: null,
    agentSeenAt: NOW,
    lastUserEditAt: null,
    ...overrides,
  };
}

test('sourceMatcher: explicit record.project overrides physical folder location', () => {
  const projA = tempDir('oa-fsm-proj-a-');
  const projB = tempDir('oa-fsm-proj-b-');
  const home = tempDir('oa-fsm-home-');
  const matchA = sourceMatcher({ kind: 'project', project: projA });
  const matchB = sourceMatcher({ kind: 'project', project: projB });

  // Physically inside projA/sub, but explicitly owned by projB.
  const inSubOfAButProjB = makeRecord({ id: 'art_sub_b', root: join(projA, 'sub', 'item'), project: projB });
  assert.equal(matchA(inSubOfAButProjB), false);
  assert.equal(matchB(inSubOfAButProjB), true);

  // Physically outside projA (e.g. home artifacts dir), but explicitly owned by projA.
  const outsideAButProjA = makeRecord({ id: 'art_home_a', root: join(home, 'item'), project: projA });
  assert.equal(matchA(outsideAButProjA), true);
  assert.equal(matchB(outsideAButProjA), false);
});

test('sourceMatcher: legacy records without project fall back to physical folder location', () => {
  const projA = tempDir('oa-fsm-legacy-a-');
  const outside = tempDir('oa-fsm-legacy-out-');
  const matchA = sourceMatcher({ kind: 'project', project: projA });

  const insideUndefined = makeRecord({ id: 'art_leg_in', root: join(projA, 'nested', 'item'), project: undefined });
  const outsideUndefined = makeRecord({ id: 'art_leg_out', root: join(outside, 'item'), project: undefined });
  const insideNull = makeRecord({ id: 'art_null_in', root: join(projA, 'item'), project: null });

  assert.equal(matchA(insideUndefined), true);
  assert.equal(matchA(outsideUndefined), false);
  assert.equal(matchA(insideNull), true);
});

test('sourceMatcher: allows child directories starting with two dots while rejecting parent escapes', () => {
  const projA = tempDir('oa-fsm-dotdot-a-');
  const matchA = sourceMatcher({ kind: 'project', project: projA });

  const dotdotChild = makeRecord({ id: 'art_dotdot_child', root: join(projA, '..foo', 'art'), project: undefined });
  const parentItself = makeRecord({ id: 'art_parent', root: join(projA, '..'), project: undefined });
  const siblingEscape = makeRecord({ id: 'art_sibling', root: join(projA, '..', 'other'), project: undefined });

  assert.equal(matchA(dotdotChild), true);
  assert.equal(matchA(parentItself), false);
  assert.equal(matchA(siblingEscape), false);
});

test('sourceMatcher: session source matches createdBy or owner and rejects others', () => {
  const matchSession = sourceMatcher({ kind: 'session', harness: 'claude-code', session: 'sess-1' });

  const byCreatedBy = makeRecord({
    id: 'art_cb',
    root: '/tmp/cb',
    createdBy: { harness: 'claude-code', session: 'sess-1' },
  });
  const byOwner = makeRecord({
    id: 'art_own',
    root: '/tmp/own',
    owner: { harness: 'claude-code', session: 'sess-1', workspace: null },
  });
  const wrongSession = makeRecord({
    id: 'art_ws',
    root: '/tmp/ws',
    createdBy: { harness: 'claude-code', session: 'sess-2' },
    owner: { harness: 'claude-code', session: 'sess-2', workspace: null },
  });
  const wrongHarness = makeRecord({
    id: 'art_wh',
    root: '/tmp/wh',
    createdBy: { harness: 'codex', session: 'sess-1' },
    owner: { harness: 'codex', session: 'sess-1', workspace: null },
  });
  const noSession = makeRecord({ id: 'art_none', root: '/tmp/none' });

  assert.equal(matchSession(byCreatedBy), true);
  assert.equal(matchSession(byOwner), true);
  assert.equal(matchSession(wrongSession), false);
  assert.equal(matchSession(wrongHarness), false);
  assert.equal(matchSession(noSession), false);
});

test('FolderShares: suggestions and initial folder fill exclude artifacts explicitly belonging to another project', () => {
  const projA = tempDir('oa-fsm-int-a-');
  const projB = tempDir('oa-fsm-int-b-');
  const home = tempDir('oa-fsm-int-home-');
  const foldersFile = join(tempDir('oa-fsm-int-folders-'), 'folders.json');
  const store = new ArtifactStore();
  const folders = new FolderStore(store, foldersFile);
  const folderShares = new FolderShares({
    store,
    folders,
    sites: {} as never,
    webShare: {} as never,
    changed: () => undefined,
    log: () => undefined,
  });

  const created: ArtifactRecord[] = [];
  const createArtifact = (title: string, root: string, project?: string): ArtifactRecord => {
    const rec = store.create({ root, type: 'slides', title, ...(project ? { project } : {}) });
    created.push(rec);
    return rec;
  };

  try {
    const sourceA: FolderSource = { kind: 'project', project: projA };
    const folderA = folders.create('Project A', null, { source: sourceA, follow: 'suggest' });

    const inSubAButProjB = createArtifact('Belongs to B inside A', join(projA, 'sub', 'item-b'), projB);
    const outsideAButProjA = createArtifact('Belongs to A at home', join(home, 'item-a'), projA);
    const legacyInA = createArtifact('Legacy inside A', join(projA, 'legacy-in-a'));
    const legacyOutside = createArtifact('Legacy outside', join(home, 'legacy-out'));

    const expected = [outsideAButProjA.id, legacyInA.id].sort();

    const suggested = folderShares.suggestions(folderA.id).suggestions.map((s) => s.id).sort();
    assert.deepEqual(suggested, expected);

    const toFile = folderShares.artifactsToFile(undefined, sourceA).sort();
    assert.deepEqual(toFile, expected);

    folderShares.fileInto(folderA.id, toFile);
    assert.equal(store.require(inSubAButProjB.id).folderId ?? null, null);
    assert.equal(store.require(legacyOutside.id).folderId ?? null, null);
    assert.equal(store.require(outsideAButProjA.id).folderId, folderA.id);
    assert.equal(store.require(legacyInA.id).folderId, folderA.id);
  } finally {
    folderShares.close();
    for (const rec of created) store.remove(rec.id);
  }
});
