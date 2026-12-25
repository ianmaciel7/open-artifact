import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveChatRecipients } from '@openartifactsai/protocol';
import { artifactChatTool } from '../src/core/mcp/chat.ts';
import { makeMcpHost } from './mcp-fixture.ts';

test('ArtifactChat describes to as roster aliases and preserves the recipient contract', () => {
  const schema = artifactChatTool.inputSchema.properties.to;
  assert.deepEqual(schema, {
    type: 'array', items: { type: 'string' }, maxItems: 16,
    description: 'Recipient aliases from participants (e.g. Claude or @Claude), not participant IDs. Use only the owner-approved roster.',
  });
  const roster = [
    { id: 'owner_1', alias: 'Ian', label: 'Ian' },
    { id: 'member_2', alias: 'Claude', label: 'Claude' },
  ];
  for (const alias of ['Claude', '@Claude', 'CLAUDE']) {
    assert.deepEqual(resolveChatRecipients(roster, 'owner_1', [alias]), { ok: true, ids: ['member_2'] });
  }
  assert.deepEqual(resolveChatRecipients(roster, 'owner_1', ['member_2']), { ok: false, reason: 'unknown' });
  assert.deepEqual(resolveChatRecipients(roster, 'owner_1', ['@Ian']), { ok: false, reason: 'self' });
});

test('hosted MCP tools/list tells clients how to address ArtifactChat recipients', async () => {
  const host = await makeMcpHost();
  try {
    const { cookie } = await host.person('SchemaFixture');
    const token = (await host.connect(cookie)).access_token;
    const { status, body } = await host.rpc(token, 'tools/list');
    assert.equal(status, 200);
    const result = body.result as { tools: Array<{ name: string; inputSchema: typeof artifactChatTool.inputSchema }> };
    const tool = result.tools.find((entry) => entry.name === 'ArtifactChat');
    assert.ok(tool, 'ArtifactChat is missing from discovery');
    assert.deepEqual(tool.inputSchema.properties.to, artifactChatTool.inputSchema.properties.to);
    assert.equal(tool.inputSchema.properties.to.description, 'Recipient aliases from participants (e.g. Claude or @Claude), not participant IDs. Use only the owner-approved roster.');
  } finally {
    await host.close();
  }
});
