/** Owner's browser session enters the same artifact chat the agent MCP tool uses. */
import { authenticate } from '../auth/session.ts';
import { assertSameOrigin, httpError, json, readJson, type BaseCtx, type Router } from '../http.ts';
import type { AccessCache } from '../authz/access.ts';
import type { HostEvents } from '../events.ts';
import { chatWakeRoutes, manageChatRoster } from './chat-roster.ts';
import { MCP_PATH } from '../mcp/config.ts';
import { directedChat } from '../mcp/chat.ts';

type ChatAppCtx = BaseCtx & { access: AccessCache; events?: Pick<HostEvents, 'emit'> };

export const artifactChatPath = '/api/open-artifacts.artifacts.chat';

export function artifactChatRoutes<C extends ChatAppCtx>(router: Router<C>): void {
  router.post(artifactChatPath, async (request, ctx) => {
    assertSameOrigin(request, ctx.config);
    const auth = await authenticate(request, ctx);
    if (auth.credential !== 'session' || auth.principal.kind !== 'user') {
      throw httpError('unauthorized', 'Sign in to use chat in the browser.', { status: 401 });
    }
    const userId = auth.principal.id;
    const body = await readJson<Record<string, unknown>>(request, 16 * 1024);
    if (!body || typeof body.id !== 'string') {
      throw httpError('invalid_argument', 'Choose an artifact.', { status: 400 });
    }
    const access = await ctx.access.role(body.id, { kind: 'user', id: userId });
    if (!access || access.role !== 'owner' || access.artifact.trashedAt !== null) {
      throw httpError('not_found', 'No such artifact chat.', { status: 404 });
    }
    if (['roster_options', 'enable_chat', 'enroll_member', 'disable_member', 'set_wake'].includes(String(body.action))) {
      return json(await manageChatRoster(ctx.catalog.driver, access.artifact.id, userId, auth.principal.name,
        ctx.config.appOrigin + MCP_PATH, ctx.now().toISOString(), body, chatWakeRoutes(ctx.config)));
    }
    const artifactId = access.artifact.id;
    return json(await directedChat(ctx.catalog.driver, { kind: 'owner', userId }, artifactId, body, ctx.now,
      chatWakeRoutes(ctx.config).length ? { queued: () => ctx.events?.emit('chat-wake', { id: artifactId }) } : undefined));
  });
}
