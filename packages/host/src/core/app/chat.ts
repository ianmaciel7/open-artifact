/**
 * A person's browser session enters the same artifact chat the agent MCP tool uses: the owner, and anyone signed in
 * who may comment on the artifact. Only the owner manages who takes part.
 */
import { authenticate } from '../auth/session.ts';
import { assertSameOrigin, httpError, json, readJson, type BaseCtx, type Router } from '../http.ts';
import type { AccessCache } from '../authz/access.ts';
import type { HostEvents } from '../events.ts';
import { roleAtLeast } from '../authz/roles.ts';
import { chatWakeRoutes, joinChatAsPerson, manageChatRoster } from './chat-roster.ts';
import { MCP_PATH } from '../mcp/config.ts';
import { directedChat } from '../mcp/chat.ts';
import { CHAT_IMAGE_MAX_BYTES } from '../mcp/chat-images.ts';

/** One image as base64 inside its JSON. */
const CHAT_IMAGE_BODY_BYTES = Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4 + 4096;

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
    // An image upload is the one body that is large: it says so in the address, before anything is read.
    const upload = new URL(request.url).searchParams.get('upload') === 'image';
    const body = await readJson<Record<string, unknown>>(request, upload ? CHAT_IMAGE_BODY_BYTES : 16 * 1024);
    if (body && upload !== (body.action === 'upload_image')) throw httpError('invalid_argument', 'Upload an image at ?upload=image only.', { status: 400 });
    if (!body || typeof body.id !== 'string') {
      throw httpError('invalid_argument', 'Choose an artifact.', { status: 400 });
    }
    const access = await ctx.access.role(body.id, { kind: 'user', id: userId });
    // The floor is the comments' own: a person who may only view, by a link or a share, reads the artifact and
    // neither reads nor writes its chat. No access and too little access answer the same, so neither is told apart.
    if (!access || !roleAtLeast(access.role, 'commenter') || access.artifact.trashedAt !== null) {
      throw httpError('not_found', 'No such artifact chat.', { status: 404 });
    }
    const owner = access.role === 'owner';
    if (!owner) {
      if (['roster_options', 'enable_chat', 'enroll_member', 'disable_member', 'set_wake'].includes(String(body.action))) {
        throw httpError('not_granted', 'Only the owner manages who takes part in the chat.', { status: 403 });
      }
      // Once the owner has turned the chat on, a person who may comment takes part under their own name.
      await joinChatAsPerson(ctx.catalog.driver, access.artifact.id, userId, auth.principal.name, ctx.now().toISOString());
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
