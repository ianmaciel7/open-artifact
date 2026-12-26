/**
 * Images of the artifact chat's directed messages.
 *
 * A participant uploads an image, then names it in `send`: until then it belongs to nobody's message and only its
 * uploader can read it. The bytes are kept in the catalog itself, as base64 text, because that is the only store every
 * site has; they are small on purpose (the pane shrinks a picture before it uploads it). Everything that touches the
 * bytes is in this file, so another store (an object bucket) can replace `data` without the chat changing.
 */
import { randomId } from '../crypto.ts';
import { httpError } from '../http.ts';
import type { SqlDriver } from '../types.ts';

/** One image, after the browser shrank it. Under the catalog's 2 MB a value once it is base64. */
export const CHAT_IMAGE_MAX_BYTES = 1024 * 1024;
export const CHAT_IMAGES_PER_MESSAGE = 4;
/** What one artifact's chat may keep, so a chat cannot fill the catalog. */
export const CHAT_IMAGES_PER_ARTIFACT = 200;
/** Uploads one participant may hold that are in no message yet. */
export const CHAT_IMAGES_UNSENT = 8;
/** An upload never sent is dropped after this long. */
const UNSENT_TTL_MS = 24 * 60 * 60 * 1000;
const ID = /^chatimg_[A-Za-z0-9_-]{6,64}$/;

export type ChatImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export interface ChatImageInfo { id: string; type: ChatImageType; bytes: number; width: number | null; height: number | null }

const invalid = (message: string) => httpError('invalid_argument', message, { status: 400 });
const notVisible = () => httpError('not_found', 'No chat image is visible to this participant.', { status: 404 });

/** The format the bytes really are, whatever the upload called them; null for anything else (SVG included). */
export function sniffChatImage(b: Uint8Array): ChatImageType | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

function decode(data: unknown): Uint8Array {
  if (typeof data !== 'string' || !data) throw invalid('The image is not valid base64.');
  // Refuse by length before decoding: base64 is four characters for three bytes.
  if (data.length > Math.ceil(CHAT_IMAGE_MAX_BYTES / 3) * 4 + 4) {
    throw httpError('too_large', `Send one image of at most ${CHAT_IMAGE_MAX_BYTES} bytes, as base64.`, { status: 413 });
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw invalid('The image is not valid base64.');
  let raw: string;
  try { raw = atob(data); } catch { throw invalid('The image is not valid base64.'); }
  if (raw.length > CHAT_IMAGE_MAX_BYTES) throw httpError('too_large', `Send one image of at most ${CHAT_IMAGE_MAX_BYTES} bytes.`, { status: 413 });
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

const side = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 20000 ? value : null);

/** Keeps one image for `actor`, in no message yet. */
export async function uploadChatImage(driver: SqlDriver, artifactId: string, actor: string, args: Record<string, unknown>, now: () => Date): Promise<ChatImageInfo> {
  const bytes = decode(args.data);
  const type = sniffChatImage(bytes);
  if (!type) throw invalid('Send a PNG, JPEG, WebP or GIF image.');
  const at = now();
  await driver.run('DELETE FROM artifact_chat_images WHERE artifact_id = ? AND message_id IS NULL AND created_at < ?',
    [artifactId, new Date(at.getTime() - UNSENT_TTL_MS).toISOString()]);
  const counts = await driver.get<{ total: number; unsent: number }>(
    'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN message_id IS NULL AND sender_id = ? THEN 1 ELSE 0 END), 0) AS unsent ' +
    'FROM artifact_chat_images WHERE artifact_id = ?', [actor, artifactId]);
  if (Number(counts?.total ?? 0) >= CHAT_IMAGES_PER_ARTIFACT) throw httpError('quota_exceeded', `This chat already keeps ${CHAT_IMAGES_PER_ARTIFACT} images.`, { status: 409 });
  if (Number(counts?.unsent ?? 0) >= CHAT_IMAGES_UNSENT) throw httpError('quota_exceeded', 'Send or drop the images already uploaded first.', { status: 409 });
  const info: ChatImageInfo = { id: randomId('chatimg', 12), type, bytes: bytes.length, width: side(args.width), height: side(args.height) };
  await driver.run(
    'INSERT INTO artifact_chat_images (id, artifact_id, sender_id, message_id, type, bytes, width, height, data, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)',
    [info.id, artifactId, actor, info.type, info.bytes, info.width, info.height, args.data as string, at.toISOString()]);
  return info;
}

/** The image ids a `send` names: a list of at most {@link CHAT_IMAGES_PER_MESSAGE}, each once. */
export function chatImageIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > CHAT_IMAGES_PER_MESSAGE || value.some((v) => typeof v !== 'string' || !ID.test(v)) || new Set(value).size !== value.length) {
    throw invalid(`Name at most ${CHAT_IMAGES_PER_MESSAGE} uploaded images, each once.`);
  }
  return value as string[];
}

/** Refuses an image that is not the actor's own upload here, or is already in a message other than `requestId`'s. */
export async function assertSendableChatImages(driver: SqlDriver, artifactId: string, actor: string, ids: string[], requestId: string): Promise<void> {
  for (const id of ids) {
    const row = await driver.get<{ ok: number }>(
      'SELECT 1 AS ok FROM artifact_chat_images i WHERE i.id = ? AND i.artifact_id = ? AND i.sender_id = ? AND (i.message_id IS NULL OR EXISTS (' +
      'SELECT 1 FROM artifact_chat_messages m WHERE m.id = i.message_id AND m.sender_id = ? AND m.request_id = ?))',
      [id, artifactId, actor, actor, requestId]);
    if (!row) throw invalid('An image named here is not an unsent upload of yours.');
  }
}

/** SQL predicate (and params) proving every image in `ids` is still an unsent upload of `actor` in `artifactId`. */
export function sendableChatImagesGuard(artifactId: string, actor: string, ids: string[]): { sql: string; params: (string | number)[] } | null {
  if (!ids.length) return null;
  return {
    sql: `(SELECT COUNT(*) FROM artifact_chat_images i WHERE i.artifact_id = ? AND i.sender_id = ? AND i.message_id IS NULL AND i.id IN (${ids.map(() => '?').join(', ')})) = ?`,
    params: [artifactId, actor, ...ids, ids.length],
  };
}

/** The statements that put the images in message `messageId`, for the batch that stores it: nothing if it is not stored. */
export function attachChatImages(artifactId: string, actor: string, ids: string[], messageId: string): { sql: string; params: string[] }[] {
  return ids.map((id) => ({
    sql: 'UPDATE artifact_chat_images SET message_id = ? WHERE id = ? AND artifact_id = ? AND sender_id = ? AND message_id IS NULL ' +
      'AND EXISTS (SELECT 1 FROM artifact_chat_messages m WHERE m.id = ?)',
    params: [messageId, id, artifactId, actor, messageId],
  }));
}

/** What each of these messages carries, oldest upload first. */
export async function chatImagesOf(driver: SqlDriver, artifactId: string, messageIds: string[]): Promise<Map<string, ChatImageInfo[]>> {
  const out = new Map<string, ChatImageInfo[]>();
  for (let i = 0; i < messageIds.length; i += 50) {
    const part = messageIds.slice(i, i + 50);
    const rows = await driver.all<ChatImageInfo & { message_id: string }>(
      'SELECT id, message_id, type, bytes, width, height FROM artifact_chat_images WHERE artifact_id = ? AND message_id IN (' +
      part.map(() => '?').join(', ') + ') ORDER BY created_at, rowid', [artifactId, ...part]);
    for (const { message_id, ...info } of rows) out.set(message_id, [...(out.get(message_id) ?? []), info]);
  }
  return out;
}

/** One image's bytes, for its uploader or for someone the message it is in was sent by or to. */
export async function readChatImage(driver: SqlDriver, artifactId: string, actor: string, id: unknown): Promise<ChatImageInfo & { data: string }> {
  if (typeof id !== 'string' || !ID.test(id)) throw invalid('Choose a valid image ID.');
  const row = await driver.get<ChatImageInfo & { data: string }>(
    'SELECT i.id, i.type, i.bytes, i.width, i.height, i.data FROM artifact_chat_images i WHERE i.id = ? AND i.artifact_id = ? AND (' +
    '(i.message_id IS NULL AND i.sender_id = ?) OR EXISTS (SELECT 1 FROM artifact_chat_messages m WHERE m.id = i.message_id AND m.artifact_id = i.artifact_id ' +
    'AND (m.sender_id = ? OR EXISTS (SELECT 1 FROM artifact_chat_deliveries d WHERE d.message_id = m.id AND d.recipient_id = ?))))',
    [id, artifactId, actor, actor, actor]);
  if (!row) throw notVisible();
  return row;
}

/** Drops an upload of the actor's that is in no message. */
export async function dropChatImage(driver: SqlDriver, artifactId: string, actor: string, id: unknown): Promise<void> {
  if (typeof id !== 'string' || !ID.test(id)) throw invalid('Choose a valid image ID.');
  const { changes } = await driver.run('DELETE FROM artifact_chat_images WHERE id = ? AND artifact_id = ? AND sender_id = ? AND message_id IS NULL', [id, artifactId, actor]);
  if (!changes) throw notVisible();
}
