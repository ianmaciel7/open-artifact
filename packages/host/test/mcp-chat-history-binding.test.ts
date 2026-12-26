/** Regression for read-only ArtifactChat history binding fence. Synthetic local SQLite only. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { directedChat } from '../src/core/mcp/chat.ts';
import type { SqlDriver, SqlValue, AgentPrincipal } from '../src/core/types.ts';
import type { McpStore } from '../src/core/mcp/store.ts';

type Phase = 'body' | 'receipts' | 'afterReceipts' | 'afterSnapshot' | 'final';
function fixture(empty = false) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agent_tokens (id TEXT, user_id TEXT, revoked_at TEXT);
    CREATE TABLE artifact_chat_members (artifact_id TEXT NOT NULL, participant_id TEXT NOT NULL, alias TEXT NOT NULL, label TEXT NOT NULL, user_id TEXT NOT NULL, client_id TEXT NOT NULL, grant_id TEXT NOT NULL, disabled_at TEXT, PRIMARY KEY (artifact_id, participant_id));
    CREATE TABLE artifact_chat_messages (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, thread_id TEXT NOT NULL, reply_to TEXT, sender_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, text TEXT NOT NULL, sent_at TEXT NOT NULL);
    CREATE TABLE artifact_chat_deliveries (message_id TEXT NOT NULL, recipient_id TEXT NOT NULL, ack_at TEXT, PRIMARY KEY (message_id, recipient_id));
    CREATE TABLE artifact_chat_images (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, sender_id TEXT NOT NULL, message_id TEXT, type TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, data TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE artifact_chat_reactions (message_id TEXT NOT NULL, participant_id TEXT NOT NULL, emoji TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (message_id, participant_id, emoji));
    CREATE TABLE artifact_chat_marks (message_id TEXT PRIMARY KEY, edited_at TEXT, deleted_at TEXT, pinned_at TEXT, pinned_by TEXT);
    INSERT INTO agent_tokens VALUES ('g','u',NULL),('new-g','u',NULL),('other-g','u',NULL);
    INSERT INTO artifact_chat_members VALUES
      ('a','owner','Owner','Owner','u','','',NULL),('a','agent','Agent','Agent','u','c','g',NULL),
      ('a','other','Other','Other','u','other-c','other-g',NULL),('b','agent','Agent','Agent','u','c','g',NULL);
  `);
  if (!empty) db.exec(`
    INSERT INTO artifact_chat_messages VALUES
      ('z','a','z',NULL,'owner','z','p','first','same'),
      ('a','a','a',NULL,'agent','a','p','second','same'),
      ('b','b','b',NULL,'agent','b','p','outside','same'),
      ('private','a','private',NULL,'owner','private','p','other only','same');
    INSERT INTO artifact_chat_deliveries VALUES ('z','agent',NULL),('z','other','seen'),('a','owner','seen'),('a','other',NULL),('private','other',NULL);
  `);
  let hook: { phase: Phase; run: () => void } | null = null;
  const fire = (phase: Phase) => { if (hook?.phase === phase) { const run = hook.run; hook = null; run(); } };
  const driver: SqlDriver = {
    async all<T>(q: string, p: SqlValue[] = []) {
      const snapshot = q.startsWith('WITH bound AS (');
      const body = snapshot || q.startsWith('SELECT m.id, m.thread_id');
      const receipt = q.startsWith('SELECT d.message_id,');
      if (body) fire('body');
      if (receipt) fire('receipts');
      const rows = db.prepare(q).all(...p) as T[];
      if (receipt || snapshot) fire('afterReceipts');
      if (snapshot) fire('afterSnapshot');
      return rows;
    },
    async get<T>(q: string, p: SqlValue[] = []) { if (q.startsWith('SELECT 1 AS ok')) fire('final'); return db.prepare(q).get(...p) as T | undefined; },
    async run() { throw new Error('History must not write'); },
    async batch() { throw new Error('History must not write'); },
  };
  const store = { chatParticipantForCaller: async (caller: { tokenId: string }, _resource: string, roster: Array<{ grantId: string; participantId: string }>) =>
    roster.find(x => x.grantId === caller.tokenId)?.participantId ?? null } as unknown as McpStore;
  const call = (owner = false) => directedChat(driver, owner ? { kind: 'owner', userId: 'u' } :
    { kind: 'agent', agent: { id: 'g', user: { id: 'u' } } as AgentPrincipal, store, resource: 'resource' },
    'a', { action: 'history' }, () => new Date('2026-12-24'));
  return { db, call, before: (phase: Phase, run: () => void) => { hook = { phase, run }; } };
}

test('history keeps sent/received scope, rowid order, and receipt visibility', async () => {
  const f = fixture();
  try {
    const result = await f.call();
    const items = result.items as { receipts: { recipient_id: string }[] }[];
    for (const item of items) item.receipts.sort((a, b) => a.recipient_id.localeCompare(b.recipient_id));
    assert.deepEqual(items, [
      { id: 'z', thread_id: 'z', reply_to: null, sender_id: 'owner', sender_label: 'Owner', text: 'first', sent_at: 'same', receipts: [{ recipient_id: 'agent', ack_at: null }] },
      { id: 'a', thread_id: 'a', reply_to: null, sender_id: 'agent', sender_label: 'Agent', text: 'second', sent_at: 'same', receipts: [{ recipient_id: 'other', ack_at: null }, { recipient_id: 'owner', ack_at: 'seen' }] },
    ]);
    assert.deepEqual(((await f.call(true)).items as { id: string }[]).map(x => x.id), ['z', 'a', 'private']);
  } finally { f.db.close(); }
});

for (const [name, phase, sql, owner, empty] of [
  ['agent disabled before reading', 'body', "UPDATE artifact_chat_members SET disabled_at='now' WHERE artifact_id='a' AND participant_id='agent'", false, false],
  ['agent revoked before reading snapshot', 'body', "UPDATE agent_tokens SET revoked_at='now' WHERE id='g'", false, false],
  ['binding replaced after the read snapshot', 'afterReceipts', "UPDATE artifact_chat_members SET grant_id='new-g' WHERE artifact_id='a' AND participant_id='agent'", false, false],
  ['agent revoked after reading receipts', 'afterReceipts', "UPDATE agent_tokens SET revoked_at='now' WHERE id='g'", false, false],
  ['owner disabled after reading receipts', 'afterReceipts', "UPDATE artifact_chat_members SET disabled_at='now' WHERE artifact_id='a' AND participant_id='owner'", true, false],
  ['client binding changed before body', 'body', "UPDATE artifact_chat_members SET client_id='new-c' WHERE artifact_id='a' AND participant_id='agent'", false, false],
  ['user binding changed after receipts', 'afterReceipts', "UPDATE artifact_chat_members SET user_id='new-u' WHERE artifact_id='a' AND participant_id='owner'", true, false],
  ['token revoked immediately before final check', 'final', "UPDATE agent_tokens SET revoked_at='now' WHERE id='g'", false, false],
  ['empty history loses binding before response', 'body', "UPDATE agent_tokens SET revoked_at='now' WHERE id='g'", false, true],
] as const) test(name, async () => {
  const f = fixture(empty);
  try {
    f.before(phase, () => f.db.exec(sql));
    await assert.rejects(f.call(owner), { code: 'not_granted' });
  } finally { f.db.close(); }
});
test('active empty history remains an empty success', async () => {
  const f = fixture(true);
  try { assert.deepEqual(await f.call(), { items: [] }); } finally { f.db.close(); }
});

test('history keeps the 80 message limit and chronological order at equal timestamps', async () => {
  const f = fixture(true);
  try {
    const put = f.db.prepare("INSERT INTO artifact_chat_messages VALUES (?, 'a', ?, NULL, 'owner', ?, 'p', 'fixture', 'same')");
    const receipt = f.db.prepare("INSERT INTO artifact_chat_deliveries VALUES (?, 'agent', NULL)");
    for (let i = 0; i < 82; i++) { const id = String(i); put.run(id,id,id); receipt.run(id); }
    const items = (await f.call()).items as { id: string; receipts: unknown[] }[];
    assert.deepEqual(items.map(x => x.id), Array.from({length: 80}, (_,i) => String(i+2)));
    assert.ok(items.every(x => x.receipts.length === 1));
  } finally { f.db.close(); }
});

test('a disable/re-enable between old receipt and body reads cannot silently omit receipts', async () => {
  const f = fixture();
  try {
    f.before('receipts', () => {
      f.db.exec("UPDATE artifact_chat_members SET disabled_at='now' WHERE artifact_id='a' AND participant_id='agent'");
      f.before('afterReceipts', () => f.db.exec("UPDATE artifact_chat_members SET disabled_at=NULL WHERE artifact_id='a' AND participant_id='agent'"));
    });
    const items = (await f.call()).items as { receipts: unknown[] }[];
    assert.deepEqual(items.map(x => x.receipts.length), [1, 2]);
  } finally { f.db.close(); }
});

test('an unauthorized snapshot cannot become a false empty success after re-enable', async () => {
  const f = fixture();
  try {
    f.before('body', () => {
      f.db.exec("UPDATE artifact_chat_members SET disabled_at='now' WHERE artifact_id='a' AND participant_id='agent'");
      f.before('afterSnapshot', () => f.db.exec("UPDATE artifact_chat_members SET disabled_at=NULL WHERE artifact_id='a' AND participant_id='agent'"));
    });
    await assert.rejects(f.call(), { code: 'not_granted' });
  } finally { f.db.close(); }
});

test('sender history with no receipts still yields an item, not a sentinel', async () => {
  const f = fixture(true);
  try {
    f.db.prepare("INSERT INTO artifact_chat_messages VALUES ('sent','a','sent',NULL,'agent','key','p',?,'same')").run('quoted "text" and \n newline');
    const items = (await f.call()).items as { id: string; text: string; receipts: unknown[] }[];
    assert.deepEqual(items.map(x => ({ id: x.id, text: x.text, receipts: x.receipts })), [{ id: 'sent', text: 'quoted "text" and \n newline', receipts: [] }]);
  } finally { f.db.close(); }
});
