/**
 * The catalog's schema as numbered migrations.
 *
 * `migrate(driver)` applies, in order, every migration not yet recorded in
 * `schema_migrations`, each in one transaction with its record; running it
 * again does nothing. Never edit a released migration: add the next number.
 *
 * Column types are the SQLite/Postgres common subset: `TEXT` (ids, ISO-8601
 * times, JSON) and `INTEGER` (counters, booleans as 0/1). Secrets are stored
 * as SHA-256 hex only (`*_hash`); a link's token is also kept encrypted
 * (`token_enc`) so the Share panel can show it again.
 */

import type { SqlDriver } from './driver.ts';

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'catalog',
    statements: [
      `CREATE TABLE users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE,
        email_verified INTEGER NOT NULL DEFAULT 0,
        avatar TEXT,
        site_role TEXT NOT NULL DEFAULT 'member',
        created_at TEXT NOT NULL,
        disabled_at TEXT
      )`,
      `CREATE TABLE identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (provider, subject)
      )`,
      `CREATE INDEX identities_user ON identities (user_id)`,
      `CREATE TABLE sessions (
        id_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        user_agent TEXT
      )`,
      `CREATE INDEX sessions_user ON sessions (user_id)`,
      `CREATE TABLE artifacts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        type_release TEXT,
        title TEXT NOT NULL,
        owner_user TEXT NOT NULL,
        workspace_id TEXT,
        general_access TEXT NOT NULL DEFAULT 'restricted',
        settings_json TEXT NOT NULL DEFAULT '{}',
        grants_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        trashed_at TEXT
      )`,
      `CREATE INDEX artifacts_owner ON artifacts (owner_user)`,
      `CREATE TABLE grants (
        artifact_id TEXT NOT NULL,
        subject_kind TEXT NOT NULL,
        subject TEXT NOT NULL,
        role TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (artifact_id, subject_kind, subject)
      )`,
      `CREATE INDEX grants_subject ON grants (subject_kind, subject)`,
      `CREATE TABLE links (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        role TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_enc TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (artifact_id, role)
      )`,
      `CREATE TABLE guests (
        id TEXT PRIMARY KEY,
        link_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        name TEXT NOT NULL,
        secret_hash TEXT NOT NULL UNIQUE,
        joined_at TEXT NOT NULL,
        seen_at TEXT
      )`,
      `CREATE INDEX guests_link ON guests (link_id)`,
      `CREATE INDEX guests_artifact ON guests (artifact_id)`,
      `CREATE TABLE agent_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        label TEXT NOT NULL,
        harness TEXT,
        scopes TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        refresh_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        access_expires_at TEXT NOT NULL,
        used_at TEXT,
        revoked_at TEXT
      )`,
      `CREATE INDEX agent_tokens_user ON agent_tokens (user_id)`,
      `CREATE TABLE device_codes (
        device_code_hash TEXT PRIMARY KEY,
        user_code TEXT NOT NULL UNIQUE,
        client_json TEXT NOT NULL,
        status TEXT NOT NULL,
        user_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        poll_interval INTEGER NOT NULL,
        last_polled_at TEXT
      )`,
      `CREATE TABLE oauth_clients (
        id TEXT PRIMARY KEY,
        metadata_url TEXT,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        scopes TEXT NOT NULL,
        resource TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT
      )`,
      `CREATE TABLE outbox (
        id INTEGER PRIMARY KEY,
        artifact_id TEXT NOT NULL,
        to_user TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        delivered_at TEXT,
        acked_at TEXT
      )`,
      `CREATE INDEX outbox_user ON outbox (to_user, id)`,
      `CREATE TABLE audit (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT,
        artifact_id TEXT,
        action TEXT NOT NULL,
        detail_json TEXT,
        ip TEXT
      )`,
      `CREATE INDEX audit_at ON audit (at)`,
      `CREATE INDEX audit_artifact ON audit (artifact_id, at)`,
      `CREATE TABLE site (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    name: 'user-groups',
    // Identity-provider groups of a user (`<provider>:<group>` each, JSON), refreshed at each sign-in.
    statements: ['ALTER TABLE users ADD COLUMN groups_json TEXT'],
  },
  {
    version: 3,
    name: 'link-members-and-pins',
    // Decision 20: a signed-in user who opens a share link gets a guest row with their user id (and no cookie); the
    // link's role counts for them while the link works. Pins are kept per person.
    statements: [
      'ALTER TABLE guests ADD COLUMN user_id TEXT',
      'CREATE INDEX guests_user ON guests (user_id, artifact_id)',
      `CREATE TABLE pins (
        user_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        pinned_at TEXT NOT NULL,
        PRIMARY KEY (user_id, artifact_id)
      )`,
      'CREATE INDEX pins_artifact ON pins (artifact_id)',
    ],
  },
  {
    version: 5,
    name: 'link-refresh-tokens',
    // Link (decision 24: v5): a refresh token runs out (90 days, rolling), and the one it replaced is remembered so a
    // reused old refresh token can revoke the whole agent token.
    statements: [
      'ALTER TABLE agent_tokens ADD COLUMN refresh_expires_at TEXT',
      'ALTER TABLE agent_tokens ADD COLUMN prev_refresh_hash TEXT',
      'CREATE INDEX agent_tokens_prev_refresh ON agent_tokens (prev_refresh_hash)',
    ],
  },
  {
    version: 6,
    name: 'mcp-oauth',
    // Remote MCP (M1): how a client came to be known (a metadata document fetched and cached, registered by itself,
    // or listed in the config), and which agent tokens an OAuth grant made, for whom and for which resource (the
    // audience: only such tokens work on `/mcp`, and only for that resource).
    statements: [
      'ALTER TABLE oauth_clients ADD COLUMN kind TEXT',
      'ALTER TABLE oauth_clients ADD COLUMN client_uri TEXT',
      'ALTER TABLE oauth_clients ADD COLUMN fetched_at TEXT',
      `CREATE TABLE oauth_grants (
        token_id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        resource TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      'CREATE INDEX oauth_grants_user ON oauth_grants (user_id)',
      // What an MCP agent last saw of an artifact's files (path → etag), to tell it which files changed since.
      `CREATE TABLE mcp_seen (
        token_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        files_json TEXT NOT NULL,
        seen_at TEXT NOT NULL,
        PRIMARY KEY (token_id, artifact_id)
      )`,
    ],
  },
  {
    version: 7,
    name: 'oauth-code-grants',
    // Remote MCP: which authorization code a grant came from, and when a used code was presented again, so a reused
    // code revokes the tokens issued from it (OAuth 2.1, section 4.1.3), even ones issued after the reuse was seen.
    statements: [
      'ALTER TABLE oauth_grants ADD COLUMN code_hash TEXT',
      'CREATE INDEX oauth_grants_code ON oauth_grants (code_hash)',
      'ALTER TABLE oauth_codes ADD COLUMN replayed_at TEXT',
    ],
  },
  {
    version: 8,
    name: 'plugin-kv',
    // Host plugins (decision 50): each plugin's private key-value store (`core/plugins/kv.ts`). `value` is JSON text;
    // `expires_at` an ISO-8601 time or null.
    statements: [
      `CREATE TABLE plugin_kv (
        plugin_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (plugin_id, key)
      )`,
      'CREATE INDEX plugin_kv_expires ON plugin_kv (expires_at)',
    ],
  },
  {
    version: 9,
    name: 'session-provider',
    // A session records the provider (and subject) that signed it in; `per_request` is 1 for one a plugin's
    // `auth.authenticate` made from the request itself, which is asked again on each request (`auth/session.ts`).
    // Sessions of plugin-made accounts from before this cannot say which identity made them, so they end: the plugin
    // signs the person in again on their next request.
    statements: [
      'ALTER TABLE sessions ADD COLUMN provider TEXT',
      'ALTER TABLE sessions ADD COLUMN subject TEXT',
      'ALTER TABLE sessions ADD COLUMN per_request INTEGER NOT NULL DEFAULT 0',
      "DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM identities WHERE provider LIKE 'plugin:%')",
    ],
  },
  {
    version: 10,
    name: 'site-types',
    // Artifact types published to the site (`site-types.ts`). `uid` is the package's own uid and stays with the type
    // across versions; `id` is what artifacts name in their `type`, one per site. `visibility` is `private`, `site` or
    // `link` (who may list and download it; anyone who can open an artifact of it runs it). `unpublished` 1 is a
    // delisted type whose artifacts still run. `capabilities` and `network` are JSON arrays read from the package.
    statements: [
      `CREATE TABLE types (
        uid TEXT PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        description TEXT NOT NULL,
        publisher_user TEXT NOT NULL,
        visibility TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        capabilities TEXT NOT NULL,
        network TEXT NOT NULL,
        unpublished INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      'CREATE INDEX types_publisher ON types (publisher_user)',
    ],
  },
  {
    version: 11,
    name: 'outbox-seq',
    // The last outbox id handed out, kept apart from the rows: deleting an artifact deletes its rows, and ids taken
    // from MAX(id) then came back, at or below the cursor a Link had saved, so its messages were never sent. It starts
    // at the largest id still there (`Catalog.appendOutbox`).
    statements: ["INSERT INTO site (key, value) SELECT 'outbox.seq', CAST(COALESCE(MAX(id), 0) AS TEXT) FROM outbox"],
  },
  {
    version: 12,
    name: 'refresh-replay',
    // When an agent token was last refreshed: for a short while after, the refresh token it replaced gives the same
    // new tokens again (`Catalog.replayAgentTokenRotation`), so two refreshes at once or a retry after a lost answer
    // no longer revoke the token. Tokens refreshed before this have none and are not replayed.
    statements: ['ALTER TABLE agent_tokens ADD COLUMN rotated_at TEXT'],
  },
  {
    version: 13,
    name: 'request-states',
    // Where each request and comment thread sent to an owner's agent stands (`Catalog.requestsOf`): written `waiting`
    // with its outbox row (`outbox_id`), `taken` when an MCP call takes that row, and whatever the owner's computer
    // reports after it (`taker` `link`). Pages read it by the request's id.
    statements: [
      `CREATE TABLE request_states (
        artifact_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        request_id TEXT NOT NULL,
        state TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        state_at TEXT NOT NULL,
        outbox_id INTEGER,
        taker TEXT,
        PRIMARY KEY (artifact_id, kind, request_id)
      )`,
      'CREATE INDEX request_states_outbox ON request_states (outbox_id)',
    ],
  },
  {
    version: 14,
    name: 'library-folders',
    // Library folders (`catalog/folders.ts`): each person's tree, one owner a tree (a folder made by an editor in
    // someone else's folder is the tree owner's; `created_by` says who made it), and an artifact's place in it
    // (`artifacts.folder_id`). Who may open a folder has tables of its own, shaped as the artifact's `grants`, `links`
    // and link members (decision 20), so no query over those three by `artifact_id` changes; what is in a folder
    // inherits them. Pins are per person, as an artifact's are.
    statements: [
      `CREATE TABLE folders (
        id TEXT PRIMARY KEY,
        owner_user TEXT NOT NULL,
        created_by TEXT NOT NULL,
        name TEXT NOT NULL,
        parent_id TEXT,
        general_access TEXT NOT NULL DEFAULT 'restricted',
        description TEXT,
        etag INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      'CREATE INDEX folders_owner ON folders (owner_user)',
      'CREATE INDEX folders_parent ON folders (parent_id)',
      'ALTER TABLE artifacts ADD COLUMN folder_id TEXT',
      'CREATE INDEX artifacts_folder ON artifacts (folder_id)',
      `CREATE TABLE folder_grants (
        folder_id TEXT NOT NULL,
        subject_kind TEXT NOT NULL,
        subject TEXT NOT NULL,
        role TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (folder_id, subject_kind, subject)
      )`,
      'CREATE INDEX folder_grants_subject ON folder_grants (subject_kind, subject)',
      `CREATE TABLE folder_links (
        id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        role TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_enc TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        UNIQUE (folder_id, role)
      )`,
      `CREATE TABLE folder_guests (
        link_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (link_id, user_id)
      )`,
      // A person's folder links are read by person on every list; a folder's by folder when it is shared or deleted.
      'CREATE INDEX folder_guests_user ON folder_guests (user_id)',
      'CREATE INDEX folder_guests_folder ON folder_guests (folder_id)',
      `CREATE TABLE folder_pins (
        user_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        pinned_at TEXT NOT NULL,
        PRIMARY KEY (user_id, folder_id)
      )`,
      'CREATE INDEX folder_pins_folder ON folder_pins (folder_id)',
    ],
  },
  {
    version: 15,
    name: 'folder-home-link',
    // A folder's home page (an artifact directly in it; none when that artifact leaves it, goes to the trash or is
    // deleted), and the key under which a computer put it there through the Link (`link.folders`): the computer's
    // folder id, unique in its owner's tree. An anonymous guest of a folder's link is a row of `guests` whose
    // `artifact_id` is the folder's id and whose `link_id` is the folder link's: no new table.
    statements: [
      'ALTER TABLE folders ADD COLUMN home_artifact TEXT',
      'ALTER TABLE folders ADD COLUMN link_key TEXT',
      'CREATE UNIQUE INDEX folders_link_key ON folders (owner_user, link_key)',
    ],
  },
  {
    version: 16,
    name: 'mcp-events',
    // Wakes an MCP connection took as events (`events/poll`, `events/stream`): which agent token took the row
    // (`events_token`) and in which claim (`events_seq`, from the site counter `mcp.events.seq`). The rows themselves
    // are the connection's event log: a client that comes back with an earlier cursor is sent them again, in
    // `(events_seq, id)` order (`McpStore.replayWakes`).
    statements: [
      'ALTER TABLE outbox ADD COLUMN events_token TEXT',
      'ALTER TABLE outbox ADD COLUMN events_seq INTEGER',
      'CREATE INDEX outbox_events ON outbox (events_token, events_seq, id)',
    ],
  },
  {
    version: 17,
    name: 'mcp-webhooks',
    // MCP events by webhook (`mcp/webhooks.ts`). A subscription is one agent token's for one event name (its id is
    // derived from the token, the URL, the name and the arguments); its signing secret is sealed with the first signing
    // key (`secret_enc`), and the one it replaced, for a short while after a refresh (`previous_secret_enc`,
    // `previous_until`), signs too. A wake reserved for a subscription is taken for everyone else but not yet
    // confirmed (`outbox.events_pending`: the id of the delivery that holds it, until the endpoint answers 2xx); each
    // POST still to make is a delivery (its id is the `webhook-id`): `replay` 1 for a row of the connection's log sent
    // again, which is no reservation; `due_at` NULL for a row the endpoint declined (410, 413), which that subscription
    // does not reserve again; `leased_until` while an attempt's POST is under way (a release leaves it to the runner).
    statements: [
      `CREATE TABLE mcp_event_subscriptions (
        id TEXT PRIMARY KEY,
        token_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        arguments_json TEXT NOT NULL,
        url TEXT NOT NULL,
        secret_enc TEXT NOT NULL,
        previous_secret_enc TEXT,
        previous_until TEXT,
        created_at TEXT NOT NULL,
        refreshed_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        verified_at TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        last_delivery_at TEXT,
        last_error TEXT,
        failed_since TEXT
      )`,
      'CREATE UNIQUE INDEX mcp_event_subscriptions_token_name ON mcp_event_subscriptions (token_id, name)',
      'CREATE INDEX mcp_event_subscriptions_user ON mcp_event_subscriptions (user_id, active)',
      'CREATE INDEX mcp_event_subscriptions_expires ON mcp_event_subscriptions (expires_at)',
      'ALTER TABLE outbox ADD COLUMN events_pending TEXT',
      `CREATE TABLE mcp_event_deliveries (
        id TEXT PRIMARY KEY,
        subscription_id TEXT NOT NULL,
        outbox_id INTEGER NOT NULL,
        replay INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        due_at TEXT,
        leased_until TEXT,
        created_at TEXT NOT NULL
      )`,
      'CREATE UNIQUE INDEX mcp_event_deliveries_key ON mcp_event_deliveries (subscription_id, outbox_id)',
      'CREATE INDEX mcp_event_deliveries_due ON mcp_event_deliveries (due_at)',
    ],
  },
  {
    version: 18,
    name: 'mcp-create-idempotency',
    statements: [
      'CREATE TABLE mcp_creations (user_id TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, artifact_id TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, request_key))',
    ],
  },
  {
    version: 19,
    name: 'outbox-pending',
    // A Link's stream reads a user's messages not yet acknowledged (`acked_at IS NULL` in each of its queries): this
    // index holds only those, so a stream that connects reads the few waiting rows, not every message ever sent.
    statements: ['CREATE INDEX outbox_pending ON outbox (to_user, id) WHERE acked_at IS NULL'],
  },
  {
    version: 20,
    name: 'artifacts-trashed',
    // The hourly upkeep lists trashed artifacts past their time (`listTrashedBefore`): without this it reads every
    // artifact, every hour. The index holds only trashed rows, so it costs a write only when one is trashed, restored
    // or deleted, never when a live artifact changes.
    statements: ['CREATE INDEX artifacts_trashed ON artifacts (trashed_at, id) WHERE trashed_at IS NOT NULL'],
  },
  {
    version: 21,
    name: 'private-archive-import-requests',
    statements: [
      `CREATE TABLE archive_import_requests (
        user_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        artifact_id TEXT NOT NULL UNIQUE,
        PRIMARY KEY (user_id, request_key)
      )`,
    ],
  },
  {
    version: 22,
    name: 'artifact-chat',
    statements: [
      'CREATE TABLE artifact_chat_members (artifact_id TEXT NOT NULL, participant_id TEXT NOT NULL, alias TEXT NOT NULL, label TEXT NOT NULL, user_id TEXT NOT NULL, client_id TEXT NOT NULL, grant_id TEXT NOT NULL, disabled_at TEXT, PRIMARY KEY (artifact_id, participant_id), UNIQUE (artifact_id, user_id, grant_id))',
      'CREATE UNIQUE INDEX artifact_chat_alias ON artifact_chat_members (artifact_id, alias COLLATE NOCASE) WHERE disabled_at IS NULL',
      'CREATE TABLE artifact_chat_messages (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, thread_id TEXT NOT NULL, reply_to TEXT, sender_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, text TEXT NOT NULL, sent_at TEXT NOT NULL, UNIQUE (artifact_id, sender_id, request_id))',
      'CREATE TABLE artifact_chat_deliveries (message_id TEXT NOT NULL, recipient_id TEXT NOT NULL, ack_at TEXT, PRIMARY KEY (message_id, recipient_id))',
      'CREATE INDEX artifact_chat_pending ON artifact_chat_deliveries (recipient_id, message_id) WHERE ack_at IS NULL',
    ],
  },
  {
    version: 23,
    name: 'trash-purge-claims',
    // A permanent deletion claims the trashed artifact first (`Catalog.claimPurge`): while `purge_claim` is set a
    // restore is refused (409), so a restore during a purge, the trash's timer or Empty trash never loses an
    // artifact that was put back. `purge_claimed_at` lets a later deletion take over a claim that failed or stalled.
    statements: ['ALTER TABLE artifacts ADD COLUMN purge_claim TEXT', 'ALTER TABLE artifacts ADD COLUMN purge_claimed_at TEXT'],
  },
  {
    version: 24,
    name: 'archive-import-ttl',
    // When a private archive import was claimed (a pending claim older than its TTL may be taken over by a retry with
    // the same key) and when its artifact was committed (a durable receipt: the key never makes a second artifact,
    // even after the first is deleted). Claims from before this migration read as expired pending or as committed by
    // their artifact row.
    statements: [
      'ALTER TABLE archive_import_requests ADD COLUMN claimed_at TEXT',
      'ALTER TABLE archive_import_requests ADD COLUMN committed_at TEXT',
    ],
  },
  {
    version: 25,
    name: 'folder-instructions',
    // The folder owner's text for every artifact in a folder. A new column, null for every folder there is: an earlier
    // release reads and writes folders as before and leaves it alone, so going back needs no change here.
    statements: ['ALTER TABLE folders ADD COLUMN instructions TEXT'],
  },
  {
    version: 26,
    name: 'folder-notes',
    // The hand-off notes of a folder, the newest (highest `seq`) being the current one; `text` null: cleared then. A new
    // table: an earlier release does not know it, and only leaves a deleted folder's rows behind (no id is used twice).
    statements: [
      'CREATE TABLE folder_notes (id TEXT PRIMARY KEY, folder_id TEXT NOT NULL, seq INTEGER NOT NULL, text TEXT, author_user TEXT NOT NULL, agent TEXT, via TEXT NOT NULL, written_at TEXT NOT NULL, UNIQUE (folder_id, seq))',
    ],
  },
  {
    version: 27,
    name: 'account-conversations',
    // A conversation of an account, tied to no artifact (#137): `account-conversations.ts`. Its messages and receipts
    // have the artifact chat's shape (migration 22) with `conversation_id` in place of `artifact_id`. New tables only:
    // an earlier release does not know them and leaves them alone.
    statements: [
      'CREATE TABLE account_conversations (id TEXT PRIMARY KEY, owner_user TEXT NOT NULL, request_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (owner_user, request_id))',
      'CREATE INDEX account_conversations_owner ON account_conversations (owner_user, created_at)',
      'CREATE TABLE account_conversation_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, thread_id TEXT NOT NULL, reply_to TEXT, sender_id TEXT NOT NULL, request_id TEXT NOT NULL, payload TEXT NOT NULL, text TEXT NOT NULL, sent_at TEXT NOT NULL, UNIQUE (conversation_id, sender_id, request_id))',
      'CREATE INDEX account_conversation_messages_sent ON account_conversation_messages (conversation_id, sent_at)',
      'CREATE TABLE account_conversation_deliveries (message_id TEXT NOT NULL, recipient_id TEXT NOT NULL, ack_at TEXT, PRIMARY KEY (message_id, recipient_id))',
      'CREATE INDEX account_conversation_pending ON account_conversation_deliveries (recipient_id, message_id) WHERE ack_at IS NULL',
    ],
  },
  {
    version: 28,
    name: 'account-conversation-members',
    // The roster of an account conversation (#137): the agents the owner enrolled from the account's OAuth grants, as
    // `artifact_chat_members` (migration 22) with `conversation_id` in place of `artifact_id`. The owner is not a row:
    // they are always a participant, by their user id. A removed agent keeps its row (`disabled_at`), so history still
    // names it; its alias is free again. New table only.
    statements: [
      'CREATE TABLE account_conversation_members (conversation_id TEXT NOT NULL, participant_id TEXT NOT NULL, alias TEXT NOT NULL, label TEXT NOT NULL, user_id TEXT NOT NULL, client_id TEXT NOT NULL, grant_id TEXT NOT NULL, disabled_at TEXT, created_at TEXT NOT NULL, PRIMARY KEY (conversation_id, participant_id), UNIQUE (conversation_id, user_id, grant_id))',
      'CREATE UNIQUE INDEX account_conversation_alias ON account_conversation_members (conversation_id, alias COLLATE NOCASE) WHERE disabled_at IS NULL',
    ],
  },
  {
    // 29 was released before 27 and 28: the versions are a set, not a sequence.
    version: 29,
    name: 'chat-wakes',
    // Waking an agent that a directed chat message addresses (`mcp/chat-wake.ts`). `wake` on a roster row is the
    // owner's choice for that participant in that artifact (null: never woken). A wake is queued in the statement
    // batch that stores the message, one per message and recipient, and holds no message text. Times are ms.
    // An earlier release ignores both: the column is null for every row there is, and nothing reads the table.
    statements: [
      'ALTER TABLE artifact_chat_members ADD COLUMN wake TEXT',
      `CREATE TABLE artifact_chat_wakes (
        message_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        state TEXT NOT NULL,
        reason TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER NOT NULL,
        queued_at INTEGER NOT NULL,
        fired_at INTEGER,
        PRIMARY KEY (message_id, recipient_id)
      )`,
      'CREATE INDEX artifact_chat_wakes_due ON artifact_chat_wakes (state, due_at)',
      'CREATE INDEX artifact_chat_wakes_fired ON artifact_chat_wakes (fired_at) WHERE fired_at IS NOT NULL',
      // Where a connection (an agent token) takes its wakes as MCP events by webhook: one per token, its secret sealed.
      'CREATE TABLE artifact_chat_wake_subscriptions (id TEXT PRIMARY KEY, token_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, url TEXT NOT NULL, secret_enc TEXT NOT NULL, expires_at TEXT NOT NULL, verified_at TEXT NOT NULL)',
    ],
  },
  {
    version: 30,
    name: 'site-tasks',
    // A person's tasks and each one's history (`tasks/tasks.ts`, #510). Two new tables: an earlier release does not
    // know them and leaves them alone. `write_id` is the mark of the last write, which the history entry of that write
    // is conditioned on. 27 and 28 are left to the account conversations already proposed with those numbers.
    statements: [
      `CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        owner_user TEXT NOT NULL,
        folder_id TEXT,
        title TEXT NOT NULL,
        detail TEXT,
        status TEXT NOT NULL,
        priority TEXT,
        due_on TEXT,
        reason TEXT,
        outcome TEXT,
        opened_kind TEXT NOT NULL,
        opened_label TEXT NOT NULL,
        opened_says TEXT,
        request_key TEXT,
        holder_token TEXT,
        holder_label TEXT,
        holder_says TEXT,
        result TEXT,
        where_to_see TEXT,
        not_checked TEXT,
        etag INTEGER NOT NULL DEFAULT 1,
        write_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT
      )`,
      'CREATE INDEX tasks_owner ON tasks (owner_user, status, updated_at)',
      'CREATE UNIQUE INDEX tasks_request_key ON tasks (owner_user, request_key) WHERE request_key IS NOT NULL',
      `CREATE TABLE task_events (
        task_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_label TEXT NOT NULL,
        says TEXT,
        type TEXT NOT NULL,
        text TEXT,
        from_status TEXT,
        to_status TEXT,
        PRIMARY KEY (task_id, seq)
      )`,
    ],
  },
  {
    version: 31,
    name: 'artifact-chat-images',
    // The images of the chat's directed messages (`mcp/chat-images.ts`): `message_id` null until a `send` names the
    // upload, `data` the bytes as base64 text. A new table: an earlier release does not know it and leaves it alone.
    statements: [
      'CREATE TABLE artifact_chat_images (id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL, sender_id TEXT NOT NULL, message_id TEXT, type TEXT NOT NULL, bytes INTEGER NOT NULL, width INTEGER, height INTEGER, data TEXT NOT NULL, created_at TEXT NOT NULL)',
      'CREATE INDEX artifact_chat_images_message ON artifact_chat_images (artifact_id, message_id)',
    ],
  },
  {
    version: 32,
    name: 'artifact-chat-marks',
    // What happens to a directed message after it is sent (`mcp/chat-marks.ts`): one row per reaction, and one row
    // per edited, deleted or pinned message. New tables: an earlier release does not know them and leaves them alone.
    statements: [
      'CREATE TABLE artifact_chat_reactions (message_id TEXT NOT NULL, participant_id TEXT NOT NULL, emoji TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (message_id, participant_id, emoji))',
      'CREATE TABLE artifact_chat_marks (message_id TEXT PRIMARY KEY, edited_at TEXT, deleted_at TEXT, pinned_at TEXT, pinned_by TEXT)',
    ],
  },
  {
    // 30 is taken by #513 and 31, 32 by #512.
    version: 33,
    name: 'projects',
    // A project (`projects.ts` in the protocol): a record of its own that points at the top-level folder its owner
    // marked, one a folder (`folder_id` unique). `archived_at` set: archived, kept. A new table: an earlier release does
    // not know it and changes no row of it. Should one delete the folder of a project, the row is left behind and reads
    // as no project (no folder id is used twice).
    statements: [
      'CREATE TABLE projects (id TEXT PRIMARY KEY, folder_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, view TEXT NOT NULL, created_by TEXT NOT NULL, etag INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT)',
    ],
  },
];

 /** Applies the migrations not yet applied; returns the versions it applied. */
export async function migrate(driver: SqlDriver, migrations: readonly Migration[] = MIGRATIONS): Promise<number[]> {
  await driver.run('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const rows = await driver.all<{ version: number }>('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((row) => Number(row.version)));
  const done: number[] = [];
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
    if (applied.has(migration.version)) continue;
    await driver.batch([
      ...migration.statements.map((sql) => ({ sql })),
      { sql: 'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', params: [migration.version, migration.name, new Date().toISOString()] },
    ]);
    done.push(migration.version);
  }
  return done;
}
