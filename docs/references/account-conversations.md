# Account conversations (#137)

A conversation that is not tied to an artifact belongs to an **account** and is kept in the host's own database. It is
not a hidden artifact. It reuses the artifact chat's pieces: the same message and receipt shapes, the receipt rules of
`packages/protocol/src/chat-delivery.ts`, and later the mentions of `packages/editor-kit/src/collab/mentions.ts`.

Owner's decision, 24 Dec 2026, on issue #137.

## What is there (slice 1: storage)

- Migration 27 (`account-conversations`, `packages/host/src/core/catalog/schema.ts`), new tables only:
  - `account_conversations`: `id`, `owner_user` (the account), `request_id` (unique per account, so a retried create
    gives the same conversation), `title`, `created_at`.
  - `account_conversation_messages`: the columns of `artifact_chat_messages` with `conversation_id` in place of
    `artifact_id`; unique on (`conversation_id`, `sender_id`, `request_id`).
  - `account_conversation_deliveries`: the receipts, as `artifact_chat_deliveries` (`message_id`, `recipient_id`,
    `ack_at`), with the same partial index for pending ones.
- `packages/host/src/core/catalog/account-conversations.ts`: create, get and list the account's conversations, append
  a message (with its receipts and thread), list messages a page at a time with a cursor, and (since slice 2) delete a
  conversation with its messages and receipts.
- Every call names the account. Another account's conversation reads as missing (404). A cursor or a parent message
  from another conversation is refused.
- A cursor is a message id from the page before (`next_cursor`). The order is (`sent_at`, `rowid`), as the artifact
  chat orders messages written in the same millisecond. An empty, malformed or unknown cursor is refused (400). It is
  never read as "start over", so a client cannot page in a loop.
- Tests: `packages/host/test/account-conversations.test.ts` on `node:sqlite`, and on the D1 fake (and real local D1,
  when `deploy/cloudflare` has its packages) through `packages/host-cloudflare/test/catalog-d1.test.ts`.

## What is there (slice 2: the owner's routes)

- `packages/host/src/core/app/account-conversations.ts`, registered in `routes.ts` and in the Worker's router
  (`packages/host-cloudflare/src/site.ts`), over the store:
  - `GET /api/open-artifacts.conversations`: the account's conversations, newest first (at most 100).
  - `POST /api/open-artifacts.conversations.create` `{request_id, title?}`: 201, or 200 with `replayed: true` for a
    retry with the same `request_id`.
  - `GET /api/open-artifacts.conversation?id=&before=&limit=`: the conversation and a page of its messages, oldest
    first, with `next_cursor` while older ones remain (`limit` 1 to 100, default 50).
  - `POST /api/open-artifacts.conversations.send` `{id, request_id, text, reply_to?}`: 201, or 200 with `replayed: true`.
  - `POST /api/open-artifacts.conversations.delete` `{id}`: deletes the conversation for good, with its messages and
    receipts. There is no trash. A send that loses a race with the delete stores nothing and answers 404.
- A signed-in browser session only, as the artifact chat's route (`chat.ts`): no session is 401, an agent's Bearer
  token is 401 (refused for every browser route in `routes.ts`), and a write from another origin is 403. The account
  comes from the session, never from the body.
- The owner's participant id in an account conversation is the account's user id. It is the `sender_id` of what the
  owner sends.
- A send that names `recipients` is refused (400): recipients come with the roster (the next slice), and a message is not
  stored as if it had none.
- Bad input is a 400 (`invalid_argument`): a missing `id`, a missing or malformed `request_id`, a title that is not a
  string or is too long, an empty message, a malformed `limit`, a cursor that is not a message of this conversation.
  Another account's conversation is a 404 on every route, the delete included.
- Tests: `packages/host/test/app-account-conversations.test.ts`.

Nothing else reads these tables yet. No MCP tool and no page uses them.

## Next slices

1. **Routes.** Done (slice 2, above).
2. **Participants and MCP.** A roster per conversation, like `artifact_chat_members`, enrolled from the account's OAuth
   grants (`chat-roster.ts`), and the same check on every use that a revoked grant is out at once (`ACTIVE_CHAT_MEMBER`).
   Then an MCP tool, or a scope on `ArtifactChat`, with `participants`, `send`, `pending`, `ack` and `history`, where
   an agent sees only the messages it sent or that name it. The protocol's `resolveChatRecipients` checks recipients.
   Both the tool and its actions go into `docs/references/mcp-action-matrix.md` and the agent docs (EN and zh-CN).
3. **UI.** A general chat in the library's navigation, opened without an artifact, built from the existing Ask pane
   and chat components. Its look follows #138: no redesign.
4. **Delivery.** `pending` and `ack` through `pendingChatDeliveries` and `decideChatReceipt`, replay after
   reconnection without duplicates, and mentions by participant id. Delegating a task from a message (#136) is a slice
   after these, not part of delivery.
