import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serveMcp, type McpEndpoint, type McpMessage } from '../src/mcp.ts';
import { MCP_META } from '../src/mcp-modern.ts';

const meta = { [MCP_META.protocolVersion]: '2026-07-28', [MCP_META.clientCapabilities]: {} };
const message = (params: unknown, modern: boolean, id: unknown = 7): McpMessage => ({
  jsonrpc: '2.0', id, method: 'tools/call',
  params: modern ? { ...(params as object), _meta: meta } : params,
}) as unknown as McpMessage;

function fixture() {
  const calls: unknown[] = [];
  const endpoint: McpEndpoint = {
    version: 'test', modern: true, apps: () => false, instructions: () => '', tools: () => [],
    call: async (name, args, meta) => { calls.push({ name, args, meta }); return { fixture: true }; },
  };
  return { endpoint, calls };
}

for (const modern of [false, true]) {
  const era = modern ? 'modern' : 'legacy';
  test(era + ' malformed tools/call parameters never dispatch', async () => {
    const { endpoint, calls } = fixture();
    for (const params of [
      {}, { name: '' }, { name: 4 }, { name: ['Fixture'] }, { name: {} },
      { name: 'Fixture', arguments: null }, { name: 'Fixture', arguments: [] },
      { name: 'Fixture', arguments: 'x' }, { name: 'Fixture', arguments: 1 },
      { name: 'Fixture', arguments: false },
    ]) {
      const reply = await serveMcp(message(params, modern), endpoint);
      assert.equal(reply?.id, 7);
      assert.equal(reply?.error?.code, -32602);
      assert.equal(calls.length, 0);
    }
  });

  test(era + ' valid object or absent arguments dispatch unchanged', async () => {
    const { endpoint, calls } = fixture();
    for (const args of [undefined, {}, { action: 'read', nested: [1, null] }]) {
      const reply = await serveMcp(message({ name: 'Fixture', ...(args === undefined ? {} : { arguments: args }) }, modern), endpoint);
      assert.equal(reply?.id, 7);
      assert.equal(reply?.error, undefined);
      assert.equal((reply?.result as { isError: boolean }).isError, false);
      assert.deepEqual(calls.at(-1), { name: 'Fixture', args: args ?? {}, meta: modern ? meta : {} });
    }
    assert.equal(calls.length, 3);
  });
}

test('legacy non-object params are refused and notifications never dispatch', async () => {
  const { endpoint, calls } = fixture();
  for (const params of [undefined, null, [], 'Fixture']) {
    const reply = await serveMcp(message(params, false), endpoint);
    assert.equal(reply?.error?.code, -32602);
  }
  const notification = message({ name: 'Fixture', arguments: {} }, false);
  delete notification.id;
  assert.equal(await serveMcp(notification, endpoint), null);
  assert.equal(calls.length, 0);
});
