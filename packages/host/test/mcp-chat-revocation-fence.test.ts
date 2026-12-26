/** #126: a roster decision must still hold when the directed chat mutates. No real artifacts or credentials. */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { directedChat } from '../src/core/mcp/chat.ts';
import type { SqlDriver, SqlValue, AgentPrincipal } from '../src/core/types.ts';
import type { McpStore } from '../src/core/mcp/store.ts';

const schema = [
  "CREATE TABLE artifact_chat_members (artifact_id TEXT NOT NULL, participant_id TEXT NOT NULL, alias TEXT NOT NULL, label TEXT NOT NULL, user_id TEXT NOT NULL, client_id TEXT NOT NULL, grant_id TEXT NOT NULL, disabled_at TEXT, PRIMARY KEY (artifact_id, participant_id), UNIQUE (artifact_id, user_id, grant_id))",
  "CREATE UNIQUE INDEX artifact_chat_alias ON artifact_chat_members (artifact_id, alias COLLATE NOCASE) WHERE disabled_at IS NULL",
  "CREATE TABLE artifact_chat_messages (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, thread_id TEXT NOT NULL, reply_to TEXT, sender_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, text TEXT NOT NULL, sent_at TEXT NOT NULL, UNIQUE (artifact_id, sender_id, request_id))",
  "CREATE TABLE artifact_chat_deliveries (message_id TEXT NOT NULL, recipient_id TEXT NOT NULL, ack_at TEXT, PRIMARY KEY (message_id, recipient_id))"
];
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE agent_tokens (id TEXT, user_id TEXT, revoked_at TEXT); " + schema.join(';'));
  db.exec("INSERT INTO agent_tokens VALUES ('sender','u',NULL),('rec1','u',NULL),('rec2','u',NULL); INSERT INTO artifact_chat_members VALUES ('a','s','S','S','u','client','sender',NULL),('a','r1','R1','R1','u','client2','rec1',NULL),('a','r2','R2','R2','u','client3','rec2',NULL)");
  let hook: (() => void) | null = null;
  function beforeMutation() { const h = hook; hook = null; h?.(); }
  const driver: SqlDriver = {
    async all<T>(q: string, p: SqlValue[] = []) { return db.prepare(q).all(...p) as T[]; },
    async get<T>(q: string, p: SqlValue[] = []) { return db.prepare(q).get(...p) as T | undefined; },
    async run(q,p=[]) { beforeMutation(); return {changes:Number(db.prepare(q).run(...p).changes)}; },
    async batch(rows) {
      beforeMutation(); db.exec('BEGIN');
      try { for (const r of rows) db.prepare(r.sql).run(...(r.params ?? [])); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  const store = { chatParticipantForCaller: async (caller: {tokenId:string}, _resource:string, roster: Array<{grantId:string;participantId:string}>) =>
    roster.find(x=>x.grantId===caller.tokenId)?.participantId ?? null } as unknown as McpStore;
  const call = (id:string,args:Record<string,unknown>) => directedChat(driver,
    {kind:'agent',agent:{id,user:{id:'u'}} as AgentPrincipal,store,resource:'resource'},'a',args,()=>new Date('2026-12-24'));
  return { db, call, before: (h:()=>void)=>{hook=h;},
    revoke: (id:string)=>{db.prepare("UPDATE agent_tokens SET revoked_at='now' WHERE id=?").run(id);},
    counts: ()=>[db.prepare('SELECT COUNT(*) AS n FROM artifact_chat_messages').get()?.n,db.prepare('SELECT COUNT(*) AS n FROM artifact_chat_deliveries').get()?.n],
  };
}
const send={action:'send',request_id:'request_1',to:['@R1','@R2'],text:'Fixture'};
for(const id of ['sender','rec1']) test('revoked '+id+' after roster lookup cannot create a message or deliveries',async()=>{
  const f=fixture();try{
    f.before(()=>f.revoke(id));
    await assert.rejects(f.call('sender',send), {code:'not_granted'});
    assert.deepEqual(f.counts(),[0,0]);
  }finally{f.db.close();}
});
test('disable after caller auth but before acknowledgement is rejected',async()=>{
  const f=fixture();try{
    const first=await f.call('sender',send);
    f.before(()=>f.db.exec("UPDATE artifact_chat_members SET disabled_at='now' WHERE participant_id='r1'"));
    await assert.rejects(f.call('rec1',{action:'ack',message_id:first.id}),{code:'not_found'});
    assert.equal(f.db.prepare("SELECT ack_at FROM artifact_chat_deliveries WHERE recipient_id='r1'").get()?.ack_at,null);
  }finally{f.db.close();}
});
test('unchanged authorized send, retry and ACK keep existing behavior',async()=>{
  const f=fixture();try{
    const first=await f.call('sender',send),retry=await f.call('sender',send);
    assert.equal(first.id,retry.id);assert.equal(retry.replayed,true);
    await f.call('rec1',{action:'ack',message_id:first.id});
    assert.deepEqual(f.counts(),[1,2]);
  }finally{f.db.close();}
});
