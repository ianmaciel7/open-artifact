import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createHostComments } from '../src/comments/agent-ai-comments.ts';
import { commentCardViewPlacement, sheetCommentStateNote } from '../src/comments/comment-card-placement.ts';
import type { CommentsUiPatch, CommentsUiState, CommentsUiListener } from '../src/comments/page-comments.ts';
import type { PageApi } from '../src/host/sheets-host.ts';

const first = { x: 10, y: 20 };
const second = { x: 30, y: 40 };
const empty = { ofComments: {}, ofBox: null };

async function fixture(expanded: boolean) {
  let state: CommentsUiState = {
    comments: {
      thread: { anchor: 'cells:s/r.0/c.0:r.1/c.1', resolved: false, display: expanded ? { type: 'card', expanded: true } : null, hovered: false, messageCount: 1 },
      other: { anchor: 'cells:s/r.2/c.0', resolved: false, display: null, hovered: false, messageCount: 1 },
    },
    composer: null,
  };
  const patches: CommentsUiPatch[] = [];
  const faults: unknown[] = [];
  const ui = {
    async set(patch: CommentsUiPatch) {
      patches.push(structuredClone(patch));
      const comments = structuredClone(state.comments);
      // The receiver's contract: only an explicit null removes its old position.
      for (const [handle, change] of Object.entries(patch.comments ?? {})) {
        const entry = comments[handle];
        if (!entry) continue;
        if (change.at === null) delete entry.at;
        else if (change.at !== undefined) entry.at = change.at;
        if (change.display !== undefined) entry.display = change.display;
      }
      state = { ...state, comments };
      return structuredClone(state);
    },
  };
  const agent = {
    use: async () => ({
      available: true,
      ui: async (listen: CommentsUiListener) => {
        listen.change(structuredClone(state));
        return ui;
      },
    }),
  } as unknown as PageApi;
  const host = createHostComments(() => agent, (fault) => faults.push(fault));
  const stop = host.start({ told() {}, picked() {}, pointedAt() {} });
  await nextTurn();
  assert.deepEqual(faults, []);
  return { host, stop, patches, state: () => state };
}

test('a removed mark clears its old location while other marks move and may later return', async () => {
  const f = await fixture(false);
  try {
    f.host.tellPlaces({ ofComments: { thread: first, other: second }, ofBox: null });
    await nextTurn();
    assert.deepEqual(f.state().comments.thread?.at, first);
    const newOther = { x: 31, y: 41 };
    f.host.tellPlaces({ ofComments: { other: newOther }, ofBox: null });
    await nextTurn();
    assert.deepEqual(f.patches.at(-1)?.comments, { thread: { at: null }, other: { at: newOther } });
    assert.equal(f.state().comments.thread?.at, undefined);
    assert.deepEqual(f.state().comments.other?.at, newOther);
    f.host.tellPlaces(empty);
    await nextTurn();
    const count = f.patches.length;
    f.host.tellPlaces(empty);
    await nextTurn();
    assert.equal(f.patches.length, count, 'do not repeatedly send empty locations');
    f.host.tellPlaces({ ofComments: { thread: second }, ofBox: null });
    await nextTurn();
    assert.deepEqual(f.state().comments.thread?.at, second);
    assert.equal(f.state().comments.thread?.anchor, 'cells:s/r.0/c.0:r.1/c.1');
  } finally { f.stop(); }
});

test('an expanded card loses its display and old location in the same patch', async () => {
  const f = await fixture(true);
  try {
    f.host.tellPlaces({ ofComments: { thread: first }, ofBox: null });
    await nextTurn();
    f.host.tellPlaces(empty);
    await nextTurn();
    assert.deepEqual(f.patches.at(-1)?.comments?.thread, { at: null, display: null });
    assert.equal(f.state().comments.thread?.at, undefined);
    assert.equal(f.state().comments.thread?.display, null);
  } finally { f.stop(); }
});

test('a list-opened unlocatable thread uses the viewport center and a truthful note, not a stale cell', () => {
  const frame = { width: 1000, height: 800, scrollX: 75, scrollY: 125 };
  assert.deepEqual(commentCardViewPlacement({ x: 75, y: 125 }, frame), { corner: { x: 0, y: 0 }, state: 'ok' });
  assert.deepEqual(commentCardViewPlacement(undefined, frame), { corner: { x: 500, y: 400 }, state: 'detached' });
  assert.deepEqual(commentCardViewPlacement(undefined, { ...frame, width: 400, height: 700, scrollY: 800 }), { corner: { x: 200, y: 350 }, state: 'detached' });
  assert.match(sheetCommentStateNote('detached') ?? '', /cannot currently be located/);
  assert.doesNotMatch(sheetCommentStateNote('detached') ?? '', /deleted/);
  assert.equal(sheetCommentStateNote('ok'), null);
  assert.deepEqual(commentCardViewPlacement({ x: 90, y: 150 }, frame), { corner: { x: 15, y: 25 }, state: 'ok' });
});
