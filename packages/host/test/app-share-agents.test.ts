/**
 * The Share view's agent apps: the owner's connections to this host's MCP endpoint, one entry for each app, told to the
 * owner only. An app reaches the artifact as its owner, so no list of people holds it.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { shareViewOf, type ShareCtx } from '../src/core/app/share.ts';
import { CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost, type McpHost } from './mcp-fixture.ts';

describe('share view: the owner\'s agent apps', () => {
  let host: McpHost;
  beforeEach(async () => {
    host = await makeMcpHost({ env: { OA_OAUTH_CLIENTS: JSON.stringify([
      { client_id: CONFIG_CLIENT, client_name: 'Desk App', redirect_uris: [CONFIG_REDIRECT] },
      { client_id: 'dot-fixture-client', client_name: 'Dot', redirect_uris: [CONFIG_REDIRECT] },
    ]) } });
  });
  afterEach(() => host.close());
  const ctx = (): ShareCtx => ({ ...host.ctx, events: host.events, connected: async () => [], refreshAccess: async () => undefined }) as unknown as ShareCtx;

  it('lists each connected app once, with its connections and its names in the chat, and names no credential', async () => {
    const ada = await host.person('Ada');
    const board = await host.artifact(ada.user);
    const desk = await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    const dot = await host.connect(ada.cookie, { clientId: 'dot-fixture-client', redirectUri: CONFIG_REDIRECT });
    const chat = (body: Record<string, unknown>) => host.fetch('/api/open-artifacts.artifacts.chat', { cookie: ada.cookie, origin: host.config.appOrigin, body: { ...body, id: board.id } });
    assert.equal((await chat({ action: 'enable_chat', alias: 'Ada' })).status, 200);
    const options = (await (await chat({ action: 'roster_options' })).json()) as { candidates: Array<{ ref: string; label: string }> };
    const pick = options.candidates.find((c) => c.label === 'Dot');
    assert.ok(pick);
    assert.equal((await chat({ action: 'enroll_member', connection: pick.ref, alias: 'Dot' })).status, 200);

    const view = await shareViewOf(ctx(), board, { role: 'owner', manager: true });
    const agents = view.cloud?.agents;
    assert.deepEqual(agents?.map((a) => [a.label, a.connections, a.aliases]), [['Desk App', 2, undefined], ['Dot', 1, ['Dot']]]);
    const said = JSON.stringify(view);
    for (const secret of [desk.access_token, desk.refresh_token, dot.access_token, CONFIG_CLIENT, 'dot-fixture-client']) assert.ok(!said.includes(secret), secret);
    assert.match(agents![0]!.id, /^[0-9a-f]{16}$/);
    assert.notEqual(agents![0]!.id, agents![1]!.id);
  });

  it('counts a connection whose access token ran out but that can still refresh, and drops a revoked one', async () => {
    const ada = await host.person('Ada');
    const board = await host.artifact(ada.user);
    const desk = await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    host.advance((desk.expires_in + 60) * 1000);
    assert.deepEqual((await shareViewOf(ctx(), board, { role: 'owner', manager: true })).cloud?.agents?.map((a) => a.label), ['Desk App']);
    await host.catalog.driver.run('UPDATE agent_tokens SET revoked_at = ? WHERE user_id = ?', [host.ctx.now().toISOString(), ada.user.id]);
    assert.deepEqual((await shareViewOf(ctx(), board, { role: 'owner', manager: true })).cloud?.agents, []);
  });

  it('tells nobody but the owner, and lists only the owner\'s own connections', async () => {
    const ada = await host.person('Ada');
    const eve = await host.person('Eve');
    const board = await host.artifact(ada.user);
    await host.connect(eve.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT });
    assert.deepEqual((await shareViewOf(ctx(), board, { role: 'owner', manager: true })).cloud?.agents, []);
    for (const role of ['editor', 'commenter', 'viewer'] as const) {
      const view = await shareViewOf(ctx(), board, { role, manager: role === 'editor' });
      assert.equal(view.cloud && 'agents' in view.cloud, false, role);
    }
  });
});
