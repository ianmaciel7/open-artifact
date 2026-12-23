/**
 * `Artifact empty_trash` over remote MCP: listed only where the host deletes for good, a preview that deletes nothing,
 * a confirmation that needs the preview's plan and `confirm: true` and the `artifacts.write` scope, a result per
 * artifact, and never another person's or a live artifact.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { makeMcpHost, type McpHost } from './mcp-fixture.ts';

const idOf = (url: unknown): string => String(url).replace('open-artifacts://artifact/', '');

describe('Artifact empty_trash', () => {
  let host: McpHost;
  let adaToken: string;
  let boToken: string;
  let readToken: string;
  const removed: string[] = [];

  before(async () => {
    host = await makeMcpHost();
    const a = await host.person('Ada');
    const b = await host.person('Bo');
    adaToken = (await host.connect(a.cookie)).access_token;
    boToken = (await host.connect(b.cookie)).access_token;
    readToken = (await host.connect(a.cookie, { scope: 'artifacts.read' })).access_token;
  });
  after(() => host.close());

  const publish = async (token: string, title: string): Promise<string> => {
    const made = await host.tool(token, 'Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title });
    return made.url as string;
  };

  it('is not offered, and refused, where the host cannot delete for good', async () => {
    const listed = await host.rpc(adaToken, 'tools/list');
    const tools = (listed.body.result as { tools: Array<{ name: string; inputSchema: { properties: { action: { enum: string[] } } } }> }).tools;
    assert.ok(!tools.find((t) => t.name === 'Artifact')!.inputSchema.properties.action.enum.includes('empty_trash'));
  });

  it('previews, then deletes exactly the previewed trashed artifacts of the person, each with its result', async () => {
    host.services.removeArtifact = async (id) => {
      removed.push(id);
    };
    const listed = await host.rpc(adaToken, 'tools/list');
    const tools = (listed.body.result as { tools: Array<{ name: string; inputSchema: { properties: { action: { enum: string[] } } } }> }).tools;
    assert.ok(tools.find((t) => t.name === 'Artifact')!.inputSchema.properties.action.enum.includes('empty_trash'));

    const live = await publish(adaToken, 'Live');
    const old = await publish(adaToken, 'Old');
    const bos = await publish(boToken, 'Bo’s');
    assert.ok(!(await host.tool(adaToken, 'Artifact', { action: 'delete', url: old })).error);
    assert.ok(!(await host.tool(boToken, 'Artifact', { action: 'delete', url: bos })).error);

    const preview = await host.tool(adaToken, 'Artifact', { action: 'empty_trash' });
    assert.equal(preview.dry_run, true);
    assert.equal(preview.count, 1);
    assert.deepEqual((preview.items as Array<{ url: string }>).map((i) => i.url), [old]);
    assert.match(String(preview.next), /cannot be undone/);
    assert.equal(removed.length, 0);

    // Refused: no confirm, confirm with no plan, a read-only token, another person's plan.
    assert.equal(((await host.tool(adaToken, 'Artifact', { action: 'empty_trash', plan: preview.plan })).error as { code: string }).code, 'invalid_argument');
    assert.equal(((await host.tool(adaToken, 'Artifact', { action: 'empty_trash', confirm: true })).error as { code: string }).code, 'invalid_argument');
    assert.ok((await host.tool(readToken, 'Artifact', { action: 'empty_trash', plan: preview.plan, confirm: true })).error, 'needs artifacts.write');
    assert.equal(((await host.tool(boToken, 'Artifact', { action: 'empty_trash', plan: preview.plan, confirm: true })).error as { code: string }).code, 'not_granted');
    assert.ok(((await host.tool(adaToken, 'Artifact', { action: 'empty_trash', url: old })).error as { message: string }).message.includes('url'), 'takes no url');
    assert.equal(removed.length, 0);

    const done = await host.tool(adaToken, 'Artifact', { action: 'empty_trash', plan: preview.plan, confirm: true });
    assert.equal(done.dry_run, false);
    assert.equal(done.purged, 1);
    assert.deepEqual(done.results, [{ url: old, title: 'Old', status: 'purged' }]);
    assert.deepEqual(removed, [idOf(old)]);
    assert.equal(await host.catalog.getArtifact(idOf(old)), undefined);
    assert.ok(await host.catalog.getArtifact(idOf(live)));
    assert.ok(await host.catalog.getArtifact(idOf(bos)), 'never another person’s trash');

    const again = await host.tool(adaToken, 'Artifact', { action: 'empty_trash', plan: preview.plan, confirm: true });
    assert.equal(again.purged, 0);
    assert.deepEqual((again.results as Array<{ status: string }>).map((r) => r.status), ['gone']);
    const audit = await host.catalog.driver.all<{ actor_kind: string }>("SELECT actor_kind FROM audit WHERE action = 'artifact.purge'");
    assert.deepEqual(audit.map((r) => r.actor_kind), ['agent']);
  });

  it('an agent cannot restore what Empty trash is deleting', async () => {
    const url = await publish(adaToken, 'Racing');
    assert.ok(!(await host.tool(adaToken, 'Artifact', { action: 'delete', url })).error);
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const started = new Promise<void>((done) => (reached = done));
    host.services.removeArtifact = async (id) => {
      reached();
      await gate;
      removed.push(id);
    };
    const preview = await host.tool(adaToken, 'Artifact', { action: 'empty_trash' });
    const emptying = host.tool(adaToken, 'Artifact', { action: 'empty_trash', plan: preview.plan, confirm: true });
    await started;
    const restore = await host.tool(adaToken, 'Artifact', { action: 'restore', url });
    assert.equal((restore.error as { code: string }).code, 'conflict', JSON.stringify(restore));
    release();
    assert.equal((await emptying).purged, 1);
    assert.equal(await host.catalog.getArtifact(idOf(url)), undefined);
  });
});
