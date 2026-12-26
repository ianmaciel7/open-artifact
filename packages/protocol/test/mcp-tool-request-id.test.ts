/**
 * Tools/call is a request, not a notification, in both MCP eras.
 * Invalid request IDs must never dispatch a tool: dropping its answer after
 * the call would hide any side effects from the client.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serveMcp, type McpEndpoint, type McpMessage } from '../src/mcp.ts';
import { MCP_META } from '../src/mcp-modern.ts';

const meta = {
  [MCP_META.protocolVersion]: '2026-07-28',
  [MCP_META.clientCapabilities]: {},
};

function fixture() {
  const calls: Array<{ name: string; args: Record<string, unknown>; meta: unknown }> = [];
  const endpoint: McpEndpoint = {
    version: 'test',
    modern: true,
    apps: () => false,
    instructions: () => '',
    tools: () => [],
    call: async (name, args, metadata) => {
      calls.push({ name, args, meta: metadata });
      return { fixture: true };
    },
  };
  return { calls, endpoint };
}

for (const modern of [false, true]) {
  const era = modern ? 'modern' : 'legacy';
  const request = (id: unknown): McpMessage => ({
    jsonrpc: '2.0',
    ...(id === undefined ? {} : { id }),
    method: 'tools/call',
    params: {
      name: 'Fixture',
      arguments: { action: 'example' },
      ...(modern ? { _meta: meta } : {}),
    },
  }) as unknown as McpMessage;

  for (const [label, id] of [
    ['missing', undefined], ['null', null], ['fractional', 1.25],
    ['boolean', true], ['object', { bad: 'id' }], ['array', []],
  ] as const) {
    test(era + ' tools/call refuses ' + label + ' request ID without dispatch', async () => {
      const { calls, endpoint } = fixture();
      const reply = await serveMcp(request(id), endpoint);
      assert.equal(calls.length, 0);
      if (id === undefined) assert.equal(reply, null);
      else {
        assert.deepEqual(reply, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'tools/call requires a string or integer request id.' },
        });
      }
    });
  }

  for (const [label, id] of [
    ['zero', 0], ['negative', -4], ['integer', 123],
    ['string', 'request-id'], ['empty-string', ''],
  ] as const) {
    test(era + ' tools/call dispatches with a valid ' + label + ' request ID', async () => {
      const { calls, endpoint } = fixture();
      const reply = await serveMcp(request(id), endpoint);
      assert.equal(calls.length, 1);
      assert.equal(reply?.id, id);
      assert.equal(reply?.jsonrpc, '2.0');
      const result = reply?.result as { content: Array<{ text: string }>; isError: boolean; resultType?: string };
      assert.deepEqual(JSON.parse(result.content[0]!.text), { fixture: true });
      assert.equal(result.isError, false);
      assert.deepEqual(calls[0], { name: 'Fixture', args: { action: 'example' }, meta: modern ? meta : {} });
      assert.equal(result.resultType, modern ? 'complete' : undefined);
    });
  }

  test(era + ' no-ID initialized notification remains unanswered', async () => {
    const { calls, endpoint } = fixture();
    const message = {
      jsonrpc: '2.0',
      method: 'notifications/initialized',
      ...(modern ? { params: { _meta: meta } } : {}),
    } as unknown as McpMessage;
    assert.equal(await serveMcp(message, endpoint), null);
    assert.equal(calls.length, 0);
  });

  test(era + ' ping remains answered without dispatching a tool', async () => {
    const { calls, endpoint } = fixture();
    const message = {
      jsonrpc: '2.0', id: 1, method: 'ping',
      ...(modern ? { params: { _meta: meta } } : {}),
    } as unknown as McpMessage;
    assert.equal((await serveMcp(message, endpoint))?.id, 1);
    assert.equal(calls.length, 0);
  });
}
