/**
 * Account conversations (#137, second slice): the owner's browser routes over the store
 * (`../catalog/account-conversations.ts`). A conversation belongs to the signed-in account and to no artifact.
 *
 * - `GET  /api/open-artifacts.conversations`: the account's conversations, newest first.
 * - `POST /api/open-artifacts.conversations.create` `{request_id, title?}`: 201, or 200 with `replayed` for a retry.
 * - `GET  /api/open-artifacts.conversation?id=&before=&limit=`: the conversation and a page of its messages.
 * - `POST /api/open-artifacts.conversations.send` `{id, request_id, text, reply_to?}`: 201, or 200 with `replayed`.
 * - `POST /api/open-artifacts.conversations.delete` `{id}`: deletes it for good, with its messages and receipts.
 * - `GET  /api/open-artifacts.conversation.participants?id=`: `self`, the participants, and the grants that may be added.
 * - `POST /api/open-artifacts.conversations.participants.add` `{id, connection, alias}`: 201 with the new participant.
 * - `POST /api/open-artifacts.conversations.participants.remove` `{id, participant_id}`: `{removed}`; the owner is refused.
 *
 * Like the artifact chat's route (`chat.ts`), these take a signed-in browser session only: anything else is a 401 (an
 * agent's Bearer token is refused before this, by `routes.ts`), and a write from another origin a 403. The account
 * comes from the session, never from the body. The owner's participant id in their conversations is their user id, and
 * a send's `recipients` are participant ids of the conversation's current roster: an unknown, removed or revoked one,
 * or the owner themselves, refuses the whole send (docs/references/account-conversations.md).
 */

import { authenticate } from '../auth/session.ts';
import {
  accountConversationCandidates,
  accountConversationRequestStored,
  addAccountConversationParticipant,
  appendAccountConversationMessage,
  createAccountConversation,
  deleteAccountConversation,
  getAccountConversation,
  listAccountConversationMessages,
  listAccountConversationParticipants,
  listAccountConversations,
  removeAccountConversationParticipant,
  resolveAccountConversationRecipients,
} from '../catalog/account-conversations.ts';
import { assertSameOrigin, httpError, json, readJson, type BaseCtx, type Router } from '../http.ts';
import { MCP_PATH } from '../mcp/config.ts';

export const ACCOUNT_CONVERSATION_ROUTES = {
  list: '/api/open-artifacts.conversations',
  create: '/api/open-artifacts.conversations.create',
  read: '/api/open-artifacts.conversation',
  send: '/api/open-artifacts.conversations.send',
  delete: '/api/open-artifacts.conversations.delete',
  participants: '/api/open-artifacts.conversation.participants',
  addParticipant: '/api/open-artifacts.conversations.participants.add',
  removeParticipant: '/api/open-artifacts.conversations.participants.remove',
} as const;

/** The MCP resource an agent's OAuth grant names, as the artifact chat's roster (`chat.ts`). */
const resourceOf = (ctx: BaseCtx): string => ctx.config.appOrigin + MCP_PATH;

/** A message is at most 8000 bytes (`MAX_ASK_BYTES`); the rest of a body is a few ids. */
const BODY_MAX_BYTES = 16 * 1024;

const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });

/** The signed-in account, from a browser session only. */
async function accountOf(request: Request, ctx: BaseCtx): Promise<string> {
  const auth = await authenticate(request, ctx);
  if (auth.credential !== 'session' || auth.principal.kind !== 'user') {
    throw httpError('unauthorized', 'Sign in to use conversations in the browser.', { status: 401 });
  }
  return auth.principal.id;
}

/** A write's JSON object, after the origin check and the session. */
async function writeOf(request: Request, ctx: BaseCtx): Promise<{ userId: string; body: Record<string, unknown> }> {
  assertSameOrigin(request, ctx.config);
  const userId = await accountOf(request, ctx);
  const body = await readJson<unknown>(request, BODY_MAX_BYTES);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Send a JSON object.');
  return { userId, body: body as Record<string, unknown> };
}

const conversationId = (value: unknown): string => {
  if (typeof value !== 'string' || !value) throw invalid('Choose a conversation (id).');
  return value;
};

/** A replayed send's recipients as they were sent: a list of ids, compared with the stored message by the append. */
const recipientList = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.some((r) => typeof r !== 'string')) throw invalid('Name recipients by participant id.');
  return value as string[];
};

export function accountConversationRoutes<C extends BaseCtx>(router: Router<C>): void {
  router.get(ACCOUNT_CONVERSATION_ROUTES.list, async (request, ctx) => {
    const userId = await accountOf(request, ctx);
    return json({ conversations: await listAccountConversations(ctx.catalog.driver, userId) });
  });

  router.post(ACCOUNT_CONVERSATION_ROUTES.create, async (request, ctx) => {
    const { userId, body } = await writeOf(request, ctx);
    if (body.title !== undefined && typeof body.title !== 'string') throw invalid('title is a string.');
    const created = await createAccountConversation(ctx.catalog.driver,
      { userId, requestId: body.request_id as string, ...(body.title === undefined ? {} : { title: body.title }) }, ctx.now);
    return json(created, { status: created.replayed ? 200 : 201 });
  });

  router.get(ACCOUNT_CONVERSATION_ROUTES.read, async (request, ctx) => {
    const userId = await accountOf(request, ctx);
    const query = new URL(request.url).searchParams;
    const id = conversationId(query.get('id'));
    const limit = query.get('limit');
    if (limit !== null && !/^\d{1,4}$/.test(limit)) throw invalid('Choose a whole number for limit.');
    const before = query.get('before');
    const conversation = await getAccountConversation(ctx.catalog.driver, userId, id);
    const page = await listAccountConversationMessages(ctx.catalog.driver,
      { userId, conversationId: conversation.id, ...(before === null ? {} : { before }), ...(limit === null ? {} : { limit: Number(limit) }) });
    return json({ conversation, ...page });
  });

  router.post(ACCOUNT_CONVERSATION_ROUTES.send, async (request, ctx) => {
    const { userId, body } = await writeOf(request, ctx);
    const id = conversationId(body.id);
    if (body.reply_to !== undefined && typeof body.reply_to !== 'string') throw invalid('reply_to is a message id.');
    // A retry of a send already stored is answered as its replay, also when one of its recipients has stopped taking
    // part since: only a new send is checked against the current roster. The append compares the content either way.
    const stored = body.recipients !== undefined
      && await accountConversationRequestStored(ctx.catalog.driver, { userId, conversationId: id, senderId: userId, requestId: body.request_id });
    const recipientIds = body.recipients === undefined ? undefined
      : stored ? recipientList(body.recipients)
      : await resolveAccountConversationRecipients(ctx.catalog.driver, { userId, conversationId: id, senderId: userId, recipients: body.recipients });
    const sent = await appendAccountConversationMessage(ctx.catalog.driver, {
      userId, conversationId: id, senderId: userId, requestId: body.request_id as string, text: body.text as string,
      ...(body.reply_to === undefined ? {} : { replyTo: body.reply_to }),
      ...(recipientIds === undefined ? {} : { recipientIds }),
    }, ctx.now);
    return json(sent, { status: sent.replayed ? 200 : 201 });
  });

  router.post(ACCOUNT_CONVERSATION_ROUTES.delete, async (request, ctx) => {
    const { userId, body } = await writeOf(request, ctx);
    return json(await deleteAccountConversation(ctx.catalog.driver, { userId, conversationId: conversationId(body.id) }));
  });

  router.get(ACCOUNT_CONVERSATION_ROUTES.participants, async (request, ctx) => {
    const userId = await accountOf(request, ctx);
    const id = conversationId(new URL(request.url).searchParams.get('id'));
    const participants = await listAccountConversationParticipants(ctx.catalog.driver, { userId, conversationId: id });
    const candidates = await accountConversationCandidates(ctx.catalog.driver, { userId, conversationId: id, resource: resourceOf(ctx) }, ctx.now);
    return json({ self: userId, participants, candidates });
  });

  router.post(ACCOUNT_CONVERSATION_ROUTES.addParticipant, async (request, ctx) => {
    const { userId, body } = await writeOf(request, ctx);
    const participant = await addAccountConversationParticipant(ctx.catalog.driver, {
      userId, conversationId: conversationId(body.id), resource: resourceOf(ctx), connection: body.connection as string, alias: body.alias as string,
    }, ctx.now);
    return json({ participant }, { status: 201 });
  });

  router.post(ACCOUNT_CONVERSATION_ROUTES.removeParticipant, async (request, ctx) => {
    const { userId, body } = await writeOf(request, ctx);
    return json(await removeAccountConversationParticipant(ctx.catalog.driver,
      { userId, conversationId: conversationId(body.id), participantId: body.participant_id as string }, ctx.now));
  });
}
