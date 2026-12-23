/**
 * Checking a downloaded file against what the page listed for it before it
 * is saved: an asset's Download saves the bytes the listing describes (its
 * SHA-256), or says that the file changed since and saves nothing, instead
 * of quietly saving other bytes under its name. The bytes are hashed as they
 * came, never decoded as text. The listed size is not compared: a change
 * made elsewhere to a file this page never read updates only its hash.
 * Pure (no session, no DOM).
 */

/** What the listing says about a file. */
export interface ExpectedBytes {
  /** Lower-case hex SHA-256 of the file's bytes (empty: not known). */
  sha256: string;
}

/** The part of Web Crypto the check uses. */
export type Digest = Pick<SubtleCrypto, 'digest'>;

const hex = (buffer: ArrayBuffer): string => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Why `bytes` are not the file the listing describes, or null when they are,
 * or when they cannot be compared (no hash known, or no Web Crypto, as on a
 * plain-HTTP origin).
 */
export async function downloadMismatch(bytes: Uint8Array, expected: ExpectedBytes, subtle: Digest | null | undefined = globalThis.crypto?.subtle): Promise<string | null> {
  if (!expected.sha256 || !subtle) return null;
  const actual = hex(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return actual === expected.sha256.toLowerCase() ? null : 'The file changed since this page listed it, so nothing was saved. Try again in a moment.';
}
