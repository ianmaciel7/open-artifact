/**
 * The decision table of the hosted MCP's access rule: a call needs both the connection's scope and the person's role
 * on the artifact. The expected values are written out here, not derived from the code under test.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import type { UserRecord } from '../src/core/types.ts';
import { CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

type Role = 'viewer' | 'commenter' | 'editor' | 'owner';
type Scope = 'artifacts.read' | 'artifacts.write' | 'comments' | 'share.read';

const ALL: Scope[] = ['artifacts.read', 'artifacts.write', 'comments', 'share.read'];
const CONNECTIONS: Scope[][] = [['artifacts.read'], ['artifacts.write'], ['comments'], ['share.read'], ALL];

interface Operation {
  name: string;
  tool: 'Artifact' | 'ArtifactComments';
  args: Record<string, unknown>;
  scope: Scope;
  /** The roles that are enough, given the scope. */
  roles: Role[];
}

const EVERY_ROLE: Role[] = ['viewer', 'commenter', 'editor', 'owner'];

// `delete` stays last: when it is allowed it trashes the artifact.
const OPERATIONS: Operation[] = [
  { name: 'read', tool: 'Artifact', args: { action: 'read' }, scope: 'artifacts.read', roles: EVERY_ROLE },
  { name: 'publish files', tool: 'Artifact', args: { action: 'publish', files: { 'note.txt': 'x' } }, scope: 'artifacts.write', roles: ['editor', 'owner'] },
  { name: 'read sharing', tool: 'Artifact', args: { action: 'share' }, scope: 'share.read', roles: EVERY_ROLE },
  { name: 'read comments', tool: 'ArtifactComments', args: { action: 'read' }, scope: 'comments', roles: ['commenter', 'editor', 'owner'] },
  { name: 'list tasks', tool: 'ArtifactComments', args: { action: 'task_list' }, scope: 'comments', roles: ['commenter', 'editor', 'owner'] },
  { name: 'delete', tool: 'Artifact', args: { action: 'delete' }, scope: 'artifacts.write', roles: ['owner'] },
];

const urlOf = (id: string): string => `open-artifacts://artifact/${id}`;
const errorOf = (result: Record<string, unknown>): { code: string; message: string } | undefined =>
  result.error as { code: string; message: string } | undefined;

async function connectWith(host: McpHost, cookie: string, scopes: Scope[]): Promise<string> {
  const token = await host.connect(cookie, { scope: scopes.join(' ') });
  assert.deepEqual(token.scope.split(' ').sort(), [...scopes].sort());
  return token.access_token;
}

const grant = (host: McpHost, artifactId: string, to: UserRecord, role: 'viewer' | 'commenter' | 'editor', by: UserRecord) =>
  host.catalog.upsertGrant({ artifactId, subjectKind: 'user', subject: to.id, role, createdBy: by.id });

test('decision table: role floor and scope are both required', async () => {
  const host = await makeMcpHost();
  try {
    const bo = await host.person('Bo');
    const ada = await host.person('Ada');
    for (const scopes of CONNECTIONS) {
      const tokens = { owner: await connectWith(host, bo.cookie, scopes), other: await connectWith(host, ada.cookie, scopes) };
      for (const role of EVERY_ROLE) {
        const artifact = await host.artifact(bo.user);
        if (role !== 'owner') await grant(host, artifact.id, ada.user, role, bo.user);
        const token = role === 'owner' ? tokens.owner : tokens.other;
        for (const op of OPERATIONS) {
          const cell = `${op.name} as ${role} with ${scopes.join(' ')}`;
          const error = errorOf(await host.tool(token, op.tool, { ...op.args, url: urlOf(artifact.id) }));
          if (scopes.includes(op.scope) && op.roles.includes(role)) {
            assert.equal(error, undefined, `${cell}: ${JSON.stringify(error)}`);
            continue;
          }
          assert.equal(error?.code, 'not_granted', cell);
          // The scope is checked first; the message tells which of the two gates refused.
          assert.match(error!.message, scopes.includes(op.scope) ? /they must be/ : new RegExp(`lacks the ${op.scope} scope`), cell);
        }
      }
      // Listing has no role floor: only the scope.
      const listed = await host.tool(tokens.other, 'Artifact', { action: 'list' });
      if (scopes.includes('artifacts.read')) assert.ok(Array.isArray(listed.artifacts), JSON.stringify(listed));
      else assert.equal(errorOf(listed)?.code, 'not_granted', `list with ${scopes.join(' ')}`);
    }
  } finally {
    await host.close();
  }
});

test('a task is changed by who may edit, with both scopes, as the connection it is and not as who it says', async () => {
  const host = await makeMcpHost();
  try {
    const bo = await host.person('Bo');
    const ada = await host.person('Ada');
    const artifact = await host.artifact(bo.user);
    const url = urlOf(artifact.id);
    const create = { action: 'task_create', url, title: 'A', as: 'Bo' };
    await grant(host, artifact.id, ada.user, 'commenter', bo.user);
    const both = await connectWith(host, ada.cookie, ['artifacts.write', 'comments']);
    for (const action of ['task_create', 'task_comment', 'task_finish', 'task_reopen']) {
      const args = action === 'task_create' ? create : { action, url, task: 'T-1', ...(action === 'task_comment' ? { text: 'x' } : {}) };
      assert.equal(errorOf(await host.tool(both, 'ArtifactComments', args))?.code, 'not_granted', `${action} as a commenter`);
    }
    await grant(host, artifact.id, ada.user, 'editor', bo.user);
    for (const scopes of [['artifacts.write'], ['comments']] as Scope[][]) {
      assert.equal(errorOf(await host.tool(await connectWith(host, ada.cookie, scopes), 'ArtifactComments', create))?.code, 'not_granted', scopes.join());
    }
    assert.equal(host.actions.some((a) => a.name.startsWith('open-artifacts.tasks.')), false, 'no refusal reached the artifact');
    assert.equal(errorOf(await host.tool(both, 'ArtifactComments', create)), undefined);
    const { args } = host.actions.at(-1)!;
    assert.deepEqual({ ...(args.by as object), id: 'x' }, { kind: 'agent', id: 'x', name: 'Client <b>Example</b>', via: 'site', user: 'Ada' });
    assert.equal(args.declared, 'Bo');
    // An actor is no argument of the tool.
    assert.equal(errorOf(await host.tool(both, 'ArtifactComments', { ...create, by: { kind: 'owner', id: 'u', name: 'Bo', via: 'site' } }))?.code, 'invalid_argument');
  } finally {
    await host.close();
  }
});

test('no existence leak: private, trashed and missing artifacts answer the same', async () => {
  const host = await makeMcpHost();
  try {
    const bo = await host.person('Bo');
    const ada = await host.person('Ada');
    const hidden = await host.artifact(bo.user);
    const trashed = await host.artifact(bo.user);
    // A share does not keep a trashed artifact reachable.
    await grant(host, trashed.id, ada.user, 'editor', bo.user);
    await host.catalog.trashArtifact(trashed.id);
    const missing = hidden.id.slice(0, -1) + (hidden.id.endsWith('a') ? 'b' : 'a');
    assert.equal(await host.catalog.getArtifact(missing), undefined);

    for (const scopes of CONNECTIONS) {
      const token = await connectWith(host, ada.cookie, scopes);
      for (const op of OPERATIONS) {
        const cell = `${op.name} with ${scopes.join(' ')}`;
        const call = async (id: string) => errorOf(await host.tool(token, op.tool, { ...op.args, url: urlOf(id) }));
        const expected = await call(missing);
        assert.equal(expected?.code, 'not_found', cell);
        assert.deepEqual(await call(hidden.id), expected, `private: ${cell}`);
        assert.deepEqual(await call(trashed.id), expected, `trashed: ${cell}`);
      }
    }
  } finally {
    await host.close();
  }
});

test('a chat-only connection cannot read files', async () => {
  const host = await makeMcpHost();
  try {
    // The owner, so only the scope stands between this connection and the files.
    const owner = await host.person('Bo');
    const artifact = await host.artifact(owner.user);
    const url = urlOf(artifact.id);
    const chat = await connectWith(host, owner.cookie, ['comments']);
    const app = (await new McpStore(host.catalog, host.ctx.now).connectedApps(owner.user.id)).find((a) => a.clientId === CIMD_ID)!;
    await host.catalog.driver.run(
      'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [artifact.id, 'helper', 'Helper', 'Helper', owner.user.id, CIMD_ID, app.tokenId],
    );
    const full = (await host.connect(owner.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT })).access_token;
    const file = async () => {
      const read = await host.tool(full, 'Artifact', { action: 'read', url, path: 'project/board.json' });
      assert.equal(errorOf(read), undefined, JSON.stringify(read));
      return { content: read.content, sha256: read.sha256 };
    };
    const before = await file();

    const room = await host.tool(chat, 'ArtifactChat', { action: 'participants', url });
    assert.equal(room.self, 'helper', JSON.stringify(room));

    for (const args of [
      { action: 'read', url },
      { action: 'read', url, path: 'project/board.json' },
      { action: 'list' },
      { action: 'publish', url, files: { 'project/board.json': '{"title":"Changed"}' } },
      { action: 'delete', url },
      { action: 'share', url },
    ]) {
      const refused = await host.tool(chat, 'Artifact', args);
      assert.equal(errorOf(refused)?.code, 'not_granted', JSON.stringify(args));
    }

    assert.deepEqual(await file(), before);
    assert.equal((await host.catalog.getArtifact(artifact.id))?.trashedAt, null);
  } finally {
    await host.close();
  }
});
