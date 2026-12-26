import { randomId } from '../crypto.ts';
import { httpError } from '../http.ts';
import type { SqlDriver } from '../types.ts';
import { ACTIVE_CHAT_MEMBER } from '../mcp/chat.ts';
import { CHAT_WAKE_CLAUDE, CHAT_WAKE_WEBHOOK } from '../mcp/chat-wake.ts';

/** The routes this site can wake a chat participant by, in the order they are offered. */
export function chatWakeRoutes(config: { chatWake?: unknown; chatWakeWebhook?: boolean }): string[] {
  return [...(config.chatWakeWebhook ? [CHAT_WAKE_WEBHOOK] : []), ...(config.chatWake ? [CHAT_WAKE_CLAUDE] : [])];
}

const aliasPattern = /^[a-z][a-z0-9_-]{0,31}$/i;
const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });

type Grant = { grant_id: string; client_id: string; label: string; created_at: string; scopes: string };
type Member = { id: string; alias: string; label: string; client_id: string; user_id: string; wake: string | null };
const validGrants = `SELECT g.token_id AS grant_id, g.client_id, COALESCE(c.name, 'Connected app') AS label, t.created_at, t.scopes
  FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id LEFT JOIN oauth_clients c ON c.id = g.client_id
  WHERE g.user_id = ? AND t.user_id = ? AND g.resource = ? AND t.revoked_at IS NULL AND t.access_expires_at > ?
  ORDER BY t.created_at DESC, g.token_id LIMIT 60`;

async function reference(artifactId: string, grantId: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([artifactId, grantId]))));
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
}

/**
 * A person who may comment on the artifact takes part in its chat, once its owner has turned the chat on: one row under
 * their own name, with an @alias made from it. Asked on each of their calls; it writes the first time only. A person
 * the owner removed keeps their disabled row, so they do not come back by themselves.
 */
export async function joinChatAsPerson(driver: SqlDriver, artifactId: string, userId: string, name: string): Promise<void> {
  const mine = await driver.get<{ ok: number }>("SELECT 1 AS ok FROM artifact_chat_members WHERE artifact_id = ? AND user_id = ? AND grant_id = ''", [artifactId, userId]);
  if (mine) return;
  const taken = new Set((await driver.all<{ alias: string }>('SELECT alias FROM artifact_chat_members WHERE artifact_id = ? AND disabled_at IS NULL', [artifactId]))
    .map((row) => row.alias.toLowerCase()));
  const base = (name.normalize('NFD').replace(/[^A-Za-z0-9 _-]/g, '').trim().split(/\s+/)[0] ?? '').replace(/^[^A-Za-z]+/, '').slice(0, 24) || 'pessoa';
  let alias = base;
  for (let n = 2; taken.has(alias.toLowerCase()); n++) {
    const suffix = String(n);
    alias = base.slice(0, 32 - suffix.length) + suffix;
  }
  // Only where the owner's own row exists (the chat is on) and is another person's; a lost race on the alias leaves
  // no row, and the next call tries again.
  await driver.run(
    "INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) " +
    "SELECT ?, ?, ?, ?, ?, '', '' WHERE EXISTS (SELECT 1 FROM artifact_chat_members o JOIN artifacts a ON a.id = o.artifact_id " +
    "WHERE o.artifact_id = ? AND o.client_id = '' AND o.disabled_at IS NULL AND o.user_id = a.owner_user AND o.user_id <> ?) ON CONFLICT DO NOTHING",
    [artifactId, randomId('chatmember', 12), alias, name.trim().slice(0, 80) || alias, userId, artifactId, userId],
  );
}

/** Only after authenticating the artifact owner via same-origin browser session. Never exposes credentials or grant identifiers. */
export async function manageChatRoster(
  driver: SqlDriver, artifactId: string, ownerId: string, ownerName: string, resource: string, now: string, body: Record<string, unknown>,
  /** The routes by which this site can wake agents (`chatWakeRoutes`): only one of them is offered or taken. */
  wakeRoutes: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const wakeAvailable = wakeRoutes.length > 0;
  if (body.action === 'set_wake') {
    // The owner's choice, for one agent participant of this artifact: woken when a message addresses it, or not.
    // Switching it off always works; switching it on needs a site that can send the wake.
    // `wake`: a route's name, `false` for none, or `true` for the route when the site has exactly one.
    const route = body.wake === true && wakeRoutes.length === 1 ? wakeRoutes[0]! : body.wake;
    if (typeof body.member_id !== 'string' || (route !== false && typeof route !== 'string')) throw invalid('Choose a participant and how to wake it.');
    if (route !== false && !wakeRoutes.includes(route)) throw invalid('This site is not set up to wake agents that way.');
    const { changes } = await driver.run(
      "UPDATE artifact_chat_members AS m SET wake = ? WHERE m.artifact_id = ? AND m.participant_id = ? AND m.client_id <> '' AND " + ACTIVE_CHAT_MEMBER,
      [route === false ? null : route, artifactId, body.member_id],
    );
    if (!changes) throw httpError('not_found', 'No such participant.', { status: 404 });
    return { wake: route };
  }
  if (body.action === 'disable_member') {
    if (typeof body.member_id !== 'string') throw invalid('Choose a participant.');
    const { changes } = await driver.run(
      // Any participant but the owner's own row: an agent's connection, or another person.
      "UPDATE artifact_chat_members SET disabled_at = ? WHERE artifact_id = ? AND participant_id = ? AND (client_id <> '' OR user_id <> ?) AND disabled_at IS NULL",
      [now, artifactId, body.member_id, ownerId],
    );
    return { disabled: changes > 0 };
  }
  if (body.action === 'enable_chat') {
    const alias = body.alias;
    if (typeof alias !== 'string' || !aliasPattern.test(alias)) throw invalid('Enter a valid @alias.');
    await driver.run(
      "INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) VALUES (?, ?, ?, ?, ?, '', '') ON CONFLICT (artifact_id, user_id, grant_id) DO NOTHING",
      [artifactId, randomId('chatmember', 12), alias, ownerName, ownerId],
    );
    return { enabled: true };
  }
  const args = [ownerId, ownerId, resource, now];
  const grants = await driver.all<Grant>(validGrants, args);
  const candidates = await Promise.all(grants
    .filter(g => { try { return (JSON.parse(g.scopes) as unknown[]).includes('comments'); } catch { return false; } })
    .map(async g => ({ ...g, ref: await reference(artifactId, g.grant_id) })));
  const members = await driver.all<Member>(
    'SELECT m.participant_id AS id, m.alias, m.label, m.client_id, m.user_id, ' + (wakeAvailable ? 'm.wake' : 'NULL AS wake') + ' FROM artifact_chat_members m WHERE m.artifact_id = ? AND ' +
    ACTIVE_CHAT_MEMBER + ' ORDER BY m.alias',
    [artifactId],
  );
  const ownRow = (m: Member) => !m.client_id && m.user_id === ownerId;
  if (body.action === 'roster_options') {
    const existing = await driver.all<{ grant_id: string }>('SELECT grant_id FROM artifact_chat_members WHERE artifact_id = ?', [artifactId]);
    return { enabled: members.some(ownRow),
      members: members.filter(m => !ownRow(m)).map(({ id, alias, label, client_id, wake }) => ({ id, alias, label,
        ...(client_id ? {} : { person: true }),
        ...(wakeAvailable && client_id ? { wake: wake !== null && wakeRoutes.includes(wake) ? wake : false } : {}) })),
      ...(wakeAvailable ? { wake_routes: [...wakeRoutes] } : {}),
      candidates: candidates.filter(g => !existing.some(r => r.grant_id === g.grant_id))
        .map(({ ref, label, created_at }) => ({ ref, label, created_at })) };
  }
  if (body.action !== 'enroll_member') throw invalid('Choose a roster action.');
  if (!members.some(ownRow)) throw invalid('Enable the artifact chat first.');
  const alias = body.alias;
  const selected = candidates.find(g => g.ref === body.connection);
  if (typeof alias !== 'string' || !aliasPattern.test(alias) || !selected) throw invalid('Choose an authorized connection and a valid @alias.');
  // A member whose grant was revoked is no longer listed, so the owner could not remove it: release its alias here.
  await driver.run(
    "UPDATE artifact_chat_members AS m SET disabled_at = ? WHERE m.artifact_id = ? AND m.client_id <> '' AND m.disabled_at IS NULL " +
    'AND NOT (' + ACTIVE_CHAT_MEMBER + ')',
    [now, artifactId],
  );
  const { changes } = await driver.run(
    'INSERT INTO artifact_chat_members (artifact_id, participant_id, alias, label, user_id, client_id, grant_id) ' +
    'SELECT ?, ?, ?, ?, g.user_id, g.client_id, g.token_id FROM oauth_grants g JOIN agent_tokens t ON t.id = g.token_id ' +
    'WHERE g.token_id = ? AND g.user_id = ? AND t.user_id = ? AND g.resource = ? AND t.revoked_at IS NULL AND t.access_expires_at > ? ' +
    'ON CONFLICT DO NOTHING',
    [artifactId, randomId('chatmember', 12), alias, alias, selected.grant_id, ...args],
  );
  if (!changes) throw httpError('conflict', 'This connection or alias could not be enrolled.', { status: 409 });
  return { enrolled: true };
}
