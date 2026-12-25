import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpStore } from '../src/core/mcp/store.ts';
import { CIMD_ID, CONFIG_CLIENT, CONFIG_REDIRECT, makeMcpHost } from './mcp-fixture.ts';

test('chat identity binds to the OAuth grant and explicit roster, not the MCP display name', async () => {
  const host = await makeMcpHost();
  try {
    const ada = await host.person('Ada');
    const grace = await host.person('Grace');
    await host.connect(ada.cookie, { scope: 'comments' });
    await host.connect(ada.cookie, { clientId: CONFIG_CLIENT, redirectUri: CONFIG_REDIRECT, scope: 'comments' });
    await host.connect(grace.cookie, { scope: 'comments' });
    const store = new McpStore(host.catalog, host.ctx.now);
    const adaApps = await store.connectedApps(ada.user.id);
    const graceApps = await store.connectedApps(grace.user.id);
    const claude = adaApps.find((app) => app.clientId === CIMD_ID)!;
    const chatgpt = adaApps.find((app) => app.clientId === CONFIG_CLIENT)!;
    const roster = [
      { clientId: CIMD_ID, userId: ada.user.id, grantId: claude.tokenId, participantId: 'claude-fixture' },
      { clientId: CONFIG_CLIENT, userId: ada.user.id, grantId: chatgpt.tokenId, participantId: 'chatgpt-fixture' },
    ];
    const resource = host.mcp.resource;
    assert.equal(await store.chatParticipantForCaller({ tokenId: claude.tokenId, userId: ada.user.id }, resource, roster), 'claude-fixture');
    assert.equal(await store.chatParticipantForCaller({ tokenId: chatgpt.tokenId, userId: ada.user.id }, resource, roster), 'chatgpt-fixture');
    assert.equal(await store.chatParticipantForCaller({ tokenId: graceApps[0]!.tokenId, userId: grace.user.id }, resource, roster), null);
    assert.equal(await store.chatParticipantForCaller({ tokenId: claude.tokenId, userId: grace.user.id }, resource, roster), null);
    assert.equal(await store.chatParticipantForCaller({ tokenId: claude.tokenId, userId: ada.user.id }, resource + '/wrong', roster), null);
    assert.equal(await store.chatParticipantForCaller({ tokenId: claude.tokenId, userId: ada.user.id }, resource, [...roster, { ...roster[0]!, participantId: 'different' }]), null);
    await host.catalog.revokeAgentToken(claude.tokenId);
    assert.equal(await store.chatParticipantForCaller({ tokenId: claude.tokenId, userId: ada.user.id }, resource, roster), null);
    host.advance(3_700_000);
    assert.equal(await store.chatParticipantForCaller({ tokenId: chatgpt.tokenId, userId: ada.user.id }, resource, roster), null);
  } finally {
    await host.close();
  }
});
