/**
 * The remote MCP endpoint and its OAuth, as one handler for the paths {@link isMcpPath} names:
 *
 * - `POST /mcp`: Streamable HTTP, stateless and JSON-only (no `GET` stream: 405). It needs an MCP access token
 *   (`Authorization: Bearer`) whose grant names this resource; otherwise 401 with a `WWW-Authenticate` challenge
 *   that points at the resource metadata. A browser's `Origin` must be the app origin or one of `OA_MCP_ORIGINS`;
 *   a request without `Origin` (a server or desktop client) passes. An `MCP-Protocol-Version` header must name a
 *   version this server speaks (the `initialize` era: 2025-11-25 back to 2024-11-05); a missing one is 2025-03-26.
 * - With `OA_MCP_EVENTS` on (`McpConfig.events`), revision 2026-07-28 as well: a request that names it in `_meta` is
 *   answered by that revision, one request per POST, its `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers
 *   matching its body (else 400, `-32020`); a revision named that is served nowhere here is 400, `-32022`. The Events
 *   extension comes with it (`events.ts`): `events/poll`, and `events/stream`, answered as a `text/event-stream` that
 *   stays open until the client closes it; with `webhook` in `OA_MCP_EVENTS`, `events/subscribe` and
 *   `events/unsubscribe` (`webhooks.ts`: a subscribe verifies its URL before it answers; the deliveries are made by the
 *   platform's runner, which the `outbox` event it emits wakes). A tool call of a client that declares the extension
 *   leaves feedback out of its result (the client takes it as events).
 * - The discovery documents (RFC 9728, RFC 8414) and the OAuth endpoints (`oauth.ts`).
 *
 * These are machine routes: they sit outside the app handler's same-origin rule for writes (a client posts from
 * its own origin or none), and the consent form makes its own same-origin check.
 */

import {
  cardContents,
  CARD_LISTING,
  CARD_URI,
  declaresExtension,
  eventsRequest,
  isSupportedProtocol,
  MCP_EVENTS_EXTENSION,
  MCP_META,
  MCP_MODERN_ERRORS,
  MCP_MODERN_VERSIONS,
  MCP_PROTOCOL_HEADER,
  MCP_PROTOCOL_VERSIONS,
  McpEventsError,
  mcpError,
  modernHeaderMismatch,
  modernHttpStatus,
  requestEra,
  serveMcp,
  type McpEndpoint,
  type McpMessage,
  type McpReply,
} from '@openartifactsai/protocol';
import { userPrincipal } from '../auth/session.ts';
import { LINK_SCOPE } from '../link/services.ts';
import { errorResponse, httpError, json, readBody, Router, type BaseCtx, type Handler } from '../http.ts';
import type { AgentPrincipal } from '../types.ts';
import type { HostEvents } from '../events.ts';
import { MCP_PATH, type McpConfig } from './config.ts';
import { HostFeedbackEvents, type EventStreamOptions } from './events.ts';
import { authorizationServerMetadata, bearerChallenge, MCP_SCOPES, OAUTH_PATHS, protectedResourceMetadata } from './metadata.ts';
import { MCP_HARNESS, MCP_USE_MARK_MS, mcpOAuthRoutes, type RegistrationRate } from './oauth.ts';
import type { McpServices } from './services.ts';
import { McpStore } from './store.ts';
import { HostTools } from './tools.ts';
import { McpWebhooks } from './webhooks.ts';
import { CHAT_WAKE_EVENT, CHAT_WAKE_EVENT_TYPE, ChatWakeSubscriptions } from './chat-wake.ts';

/** The largest `/mcp` request body (a publish carries files). */
export const MCP_MAX_BODY_BYTES = 32 * 1024 * 1024;

export interface McpRouteDeps {
  config: McpConfig;
  services: McpServices;
  registrationRate?: RegistrationRate;
  /** The longest `ArtifactComments wait` (at most 25 s). */
  waitCapMs?: number;
  /** How often an `ArtifactComments wait` reads the outbox again when no event came, ms (default 2 s). */
  waitPollMs?: number;
  /** The bounds of an event stream's heartbeat, ms (tests); default `HOST_EVENT_HEARTBEAT` (`events.ts`). */
  eventHeartbeat?: EventStreamOptions['heartbeat'];
}

/** Whether the MCP handler answers this path. */
export function isMcpPath(pathname: string): boolean {
  return pathname === MCP_PATH || pathname.startsWith('/.well-known/oauth-') || pathname === OAUTH_PATHS.openidConfiguration || pathname.startsWith('/oauth/');
}

/** The cross-origin answer headers for the public machine routes (no cookies are read there). */
const OPEN_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-protocol-version',
  'access-control-max-age': '600',
};

/** The request headers `/mcp` lets a browser send: revision 2026-07-28's as well while it is served. */
function mcpCors(config: McpConfig, origin: string): Record<string, string> {
  const cors: Record<string, string> = { ...OPEN_CORS, 'access-control-allow-origin': origin, vary: 'Origin' };
  if (config.events) cors['access-control-allow-headers'] = `${OPEN_CORS['access-control-allow-headers']}, mcp-method, mcp-name`;
  return cors;
}

function withHeaders(response: Response, headers: Record<string, string>): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) out.headers.set(name, value);
  return out;
}

/** Whether a browser origin may call `/mcp`. */
function originAllowed(origin: string | null, config: McpConfig): boolean {
  return origin === null || origin === config.issuer || config.origins.includes(origin);
}

/**
 * The MCP endpoint for one agent token's tools; with `feedback`, revision 2026-07-28 and the Events extension too (and
 * with `webhooks`, its subscriptions), and a tool call of a client that declares the extension leaves feedback out of
 * its result.
 */
function endpointOf(tools: HostTools, version: string, feedback?: HostFeedbackEvents, webhooks?: { agent: AgentPrincipal; webhooks: McpWebhooks; chat: ChatWakeSubscriptions }): McpEndpoint {
  return {
    version,
    apps: () => true,
    instructions: () => tools.instructions(),
    tools: () => tools.definitions(),
    call: (name, args, meta) =>
      feedback && declaresExtension((meta as Record<string, unknown>)[MCP_META.clientCapabilities], MCP_EVENTS_EXTENSION) ? tools.call(name, args, { feedback: false }) : tools.call(name, args),
    structured: (name) => name === 'ShowArtifact',
    resources: {
      list: () => [CARD_LISTING],
      read: (uri) => (uri === CARD_URI ? cardContents('the agent') : null),
    },
    ...(feedback
      ? {
          modern: true,
          events: {
            // With webhook delivery, the chat's own event too: `artifact.chat_message` (`chat-wake.ts`).
            list: () => (webhooks ? [...feedback.types(), CHAT_WAKE_EVENT_TYPE] : feedback.types()),
            poll: (request) => feedback.poll(request),
            ...(webhooks
              ? {
                  subscribe: (request) => (request.name === CHAT_WAKE_EVENT ? webhooks.chat.subscribe(webhooks.agent, request) : webhooks.webhooks.subscribe(webhooks.agent, request)),
                  unsubscribe: (request) => (request.name === CHAT_WAKE_EVENT ? webhooks.chat.unsubscribe(webhooks.agent, request) : webhooks.webhooks.unsubscribe(webhooks.agent, request)),
                }
              : {}),
          },
        }
      : {}),
  };
}

/** The agent behind a `/mcp` request's Bearer token, when it is an MCP token for this resource. */
async function mcpAgent(request: Request, ctx: BaseCtx, config: McpConfig): Promise<AgentPrincipal | null> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return null;
  const { catalog } = ctx;
  const token = await catalog.findAgentTokenByAccess(match[1]!);
  if (!token || token.harness !== MCP_HARNESS) return null;
  const grant = await new McpStore(catalog, ctx.now).grantOf(token.id);
  if (!grant || grant.resource !== config.resource || grant.userId !== token.userId) return null;
  const user = await catalog.getUser(token.userId);
  if (!user || user.disabledAt) return null;
  const now = ctx.now().getTime();
  if (!token.usedAt || now - Date.parse(token.usedAt) >= MCP_USE_MARK_MS) await catalog.markAgentTokenUsedBestEffort(token.id);
  return { kind: 'agent', id: token.id, user: await userPrincipal(user, ctx), label: token.label, harness: MCP_HARNESS, scopes: token.scopes, accessExpiresAt: token.accessExpiresAt };
}

/** Why `/mcp` refused the Bearer token sent: a Link token is named as one (it works on the Link API only). */
async function refusedTokenDescription(request: Request, ctx: BaseCtx): Promise<string> {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '');
  const token = match ? await ctx.catalog.findAgentTokenByAccess(match[1]!).catch(() => undefined) : undefined;
  if (token && token.harness !== MCP_HARNESS && token.scopes.includes(LINK_SCOPE)) {
    return 'This is a Link token (a computer linked with `open-artifacts remote add`): it works only on the Link API. /mcp takes an MCP token: connect the MCP client to /mcp and it signs in with OAuth.';
  }
  return 'The access token is expired, revoked or not for this server.';
}

/** What answers a `/mcp` POST: the settings, the host's events, and the endpoint (absent: event streams only). */
interface McpPostDeps {
  config: McpConfig;
  events: HostEvents;
  /** The endpoint of everything but an event stream for one agent; absent, only `events/stream` is answered. */
  endpoint?: (agent: AgentPrincipal, ctx: BaseCtx, feedback: HostFeedbackEvents | undefined) => McpEndpoint;
  heartbeat?: EventStreamOptions['heartbeat'];
}

async function serveMcpPost(request: Request, ctx: BaseCtx, deps: McpPostDeps): Promise<Response> {
  const { config } = deps;
  const header = request.headers.get(MCP_PROTOCOL_HEADER);
  const modernHeader = header !== null && !!config.events && MCP_MODERN_VERSIONS.includes(header.trim());
  if (header !== null && !isSupportedProtocol(header.trim()) && !modernHeader) {
    if (config.events) {
      const supported = [...MCP_MODERN_VERSIONS, ...MCP_PROTOCOL_VERSIONS];
      return json(mcpError(MCP_MODERN_ERRORS.unsupportedVersion, `Unsupported protocol version ${header}. This server speaks ${supported.join(', ')}.`, null, { supported, requested: header }), { status: 400 });
    }
    return json(mcpError(-32600, `Unsupported MCP-Protocol-Version ${header}. This server speaks ${MCP_PROTOCOL_VERSIONS.join(', ')}; start with initialize.`, null, { supported: MCP_PROTOCOL_VERSIONS }), { status: 400 });
  }
  const agent = await mcpAgent(request, ctx, config);
  if (!agent) {
    const carried = request.headers.has('authorization');
    const description = carried ? await refusedTokenDescription(request, ctx) : 'Sign in: this server needs an OAuth access token.';
    return json(
      { error: carried ? 'invalid_token' : 'unauthorized', error_description: description },
      {
        status: 401,
        headers: { 'www-authenticate': bearerChallenge(config, carried ? { error: 'invalid_token', description } : undefined) },
      },
    );
  }
  if (!MCP_SCOPES.some((scope) => agent.scopes.includes(scope))) {
    return json(
      { error: 'insufficient_scope', error_description: 'This token allows nothing here.' },
      { status: 403, headers: { 'www-authenticate': bearerChallenge(config, { error: 'insufficient_scope', description: 'This token allows nothing here.' }) } },
    );
  }
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') return json(mcpError(-32700, 'Send JSON (Content-Type: application/json).'), { status: 415 });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBody(request, MCP_MAX_BODY_BYTES)));
  } catch (error) {
    if ((error as { code?: unknown })?.code === 'too_large') return json(mcpError(-32600, `The request is larger than ${MCP_MAX_BODY_BYTES} bytes.`), { status: 413 });
    return json(mcpError(-32700, 'The body is not JSON.'), { status: 400 });
  }
  const batch = Array.isArray(body);
  const messages = (batch ? body : [body]) as unknown[];
  if (!messages.length) return json(mcpError(-32600, 'An empty batch.'), { status: 400 });
  const feedback = config.events ? new HostFeedbackEvents({ catalog: ctx.catalog, agent, config, now: ctx.now }) : undefined;
  if (feedback) {
    // Revision 2026-07-28: one request per POST, with its headers.
    const one = batch ? null : (body as McpMessage);
    if (one && typeof one === 'object' && requestEra(one, MCP_PROTOCOL_VERSIONS).era === 'modern') return serveModernPost(request, ctx, deps, agent, one, feedback);
    if (modernHeader) return json(mcpError(MCP_MODERN_ERRORS.headerMismatch, `Header mismatch: MCP-Protocol-Version header value '${header}' does not match the body, which names no such revision in _meta`), { status: 400 });
  }
  if (!deps.endpoint) return json(mcpError(-32600, 'This address answers events/stream only.'), { status: 400 });
  const endpoint = deps.endpoint(agent, ctx, feedback);
  const replies: McpReply[] = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || (message as McpMessage).jsonrpc !== '2.0') {
      replies.push(mcpError(-32600, 'Not a JSON-RPC 2.0 message.'));
      continue;
    }
    // A client's answers to requests this server never sends are accepted and dropped.
    if (typeof (message as McpMessage).method !== 'string') continue;
    let reply: McpReply | null;
    try {
      reply = await serveMcp(message as McpMessage, endpoint);
    } catch (error) {
      ctx.log(`mcp: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      const id = (message as McpMessage).id;
      reply = id === undefined ? null : mcpError(-32603, 'The server failed to answer.', id);
    }
    if (reply) replies.push(reply);
  }
  if (!replies.length) return new Response(null, { status: 202 });
  return json(batch ? replies : replies[0]);
}

/**
 * A request of revision 2026-07-28: its headers must match its body (400, `-32020`); an `events/stream` is answered
 * with a stream of its own; everything else as one JSON answer, whose HTTP status the revision sets.
 */
async function serveModernPost(request: Request, ctx: BaseCtx, deps: McpPostDeps, agent: AgentPrincipal, message: McpMessage, feedback: HostFeedbackEvents): Promise<Response> {
  const id = message.id ?? null;
  if (message.jsonrpc !== '2.0') return json(mcpError(-32600, 'Not a JSON-RPC 2.0 message.', id), { status: 400 });
  const mismatch = modernHeaderMismatch(message, (name) => request.headers.get(name) ?? undefined);
  if (mismatch) return json(mcpError(MCP_MODERN_ERRORS.headerMismatch, mismatch, id), { status: 400 });
  const era = requestEra(message, MCP_PROTOCOL_VERSIONS);
  if (message.method === 'events/stream' && id !== null && era.era === 'modern' && era.supported) {
    try {
      const params = eventsRequest(message.params, feedback.types(), 'push');
      return await feedback.stream(id, params, { events: deps.events, signal: request.signal, log: ctx.log, ...(deps.heartbeat ? { heartbeat: deps.heartbeat } : {}) });
    } catch (error) {
      if (!(error instanceof McpEventsError)) throw error;
      const refused = mcpError(error.code, error.message, id, error.data);
      return json(refused, { status: modernHttpStatus(refused) });
    }
  }
  if (!deps.endpoint) return json(mcpError(-32600, 'This address answers events/stream only.', id), { status: 400 });
  let reply: McpReply | null;
  try {
    reply = await serveMcp(message, deps.endpoint(agent, ctx, feedback));
  } catch (error) {
    ctx.log(`mcp: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    reply = message.id === undefined ? null : mcpError(-32603, 'The server failed to answer.', id);
  }
  if (!reply) return new Response(null, { status: 202 });
  return json(reply, { status: modernHttpStatus(reply) });
}

/** `POST /mcp` with its origin rule and cross-origin headers (see the module comment). */
async function mcpRoute(request: Request, ctx: BaseCtx, deps: McpPostDeps): Promise<Response> {
  const { config } = deps;
  const origin = request.headers.get('origin');
  if (!originAllowed(origin, config)) return errorResponse(httpError('not_granted', `Requests from ${origin} may not use this server.`, { status: 403 }));
  const cors: Record<string, string> = origin === null ? {} : mcpCors(config, origin);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') {
    return withHeaders(json(mcpError(-32600, 'This server answers POST only: it opens no event stream.'), { status: 405 }), { ...cors, allow: 'POST' });
  }
  try {
    return withHeaders(await serveMcpPost(request, ctx, deps), cors);
  } catch (error) {
    return withHeaders(errorResponse(error, ctx.log), cors);
  }
}

/**
 * `/mcp` for event streams only, where a platform answers them apart from the rest (the Cloudflare hub, which hears
 * the host's `outbox` events): the same checks as {@link mcpHandler}, then an `events/stream` of revision 2026-07-28;
 * any other request is refused.
 */
export function mcpEventStreamHandler(deps: { config: McpConfig; events: HostEvents; heartbeat?: EventStreamOptions['heartbeat'] }): Handler<BaseCtx> {
  return (request, ctx) => mcpRoute(request, ctx, deps);
}

/** Whether a request is an `events/stream` by its `Mcp-Method` header (revision 2026-07-28 mirrors the method there). */
export function isEventStreamRequest(request: Request, config: McpConfig): boolean {
  return !!config.events && request.method === 'POST' && new URL(request.url).pathname === MCP_PATH && request.headers.get('mcp-method')?.trim() === 'events/stream';
}

/** The handler for `/mcp`, the discovery documents and the OAuth endpoints (see the module comment). */
export function mcpHandler(deps: McpRouteDeps): Handler<BaseCtx> {
  const { config } = deps;
  const oauth = mcpOAuthRoutes(new Router<BaseCtx>(), { config, cimd: deps.services.cimd, ...(deps.registrationRate ? { registrationRate: deps.registrationRate } : {}) });
  const resourceDoc = async (): Promise<Response> => json(protectedResourceMetadata(config));
  const serverDoc = async (): Promise<Response> => json(authorizationServerMetadata(config));
  const discovery = new Router<BaseCtx>()
    .get(OAUTH_PATHS.resourceMetadata, resourceDoc)
    .get(`${OAUTH_PATHS.resourceMetadata}${MCP_PATH}`, resourceDoc)
    .get(OAUTH_PATHS.serverMetadata, serverDoc)
    .get(`${OAUTH_PATHS.serverMetadata}${MCP_PATH}`, serverDoc)
    .get(OAUTH_PATHS.openidConfiguration, serverDoc);

  const post: McpPostDeps = {
    config,
    events: deps.services.events,
    endpoint: (agent, ctx, feedback) =>
      endpointOf(
        new HostTools({ ctx, services: deps.services, config, agent, waitCapMs: deps.waitCapMs, ...(deps.waitPollMs ? { waitPollMs: deps.waitPollMs } : {}) }),
        deps.services.version,
        feedback,
        feedback && config.events?.delivery.includes('webhook')
          ? {
              agent,
              webhooks: new McpWebhooks({
                catalog: ctx.catalog,
                config,
                signingKeys: ctx.config.signingKeys,
                events: deps.services.events,
                deps: deps.services.webhooks ?? deps.services.cimd,
                now: ctx.now,
                log: ctx.log,
              }),
              chat: new ChatWakeSubscriptions({
                catalog: ctx.catalog,
                webhook: { signingKeys: ctx.config.signingKeys, local: config.local, deps: deps.services.webhooks ?? deps.services.cimd },
                now: ctx.now,
              }),
            }
          : undefined,
      ),
    ...(deps.eventHeartbeat ? { heartbeat: deps.eventHeartbeat } : {}),
  };

  return async (request, ctx) => {
    const { pathname } = new URL(request.url);

    if (pathname === MCP_PATH) return mcpRoute(request, ctx, post);

    // The consent page is a page of the app: no cross-origin access.
    if (pathname === OAUTH_PATHS.authorize) return oauth.handle(request, ctx);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: OPEN_CORS });
    const found = discovery.match(request.method, pathname);
    const response = found && !('allow' in found) ? await discovery.handle(request, ctx) : await oauth.handle(request, ctx);
    return withHeaders(response, OPEN_CORS);
  };
}
