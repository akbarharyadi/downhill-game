/** The check of a downloaded game file against the manifest (`files` map written by tools/assets/hash.mjs). */

/** Length of the hash prefix in the manifest: SHA-256, first 12 hex characters. */
export const HASH_LENGTH = 12;

export async function sha256Prefix(buf: ArrayBuffer): Promise<string | null> {
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (!subtle) return null; // plain http: no Web Crypto, the size check is all we have
  const d = new Uint8Array(await subtle.digest('SHA-256', buf));
  let hex = '';
  for (let i = 0; i < HASH_LENGTH / 2; i++) hex += d[i].toString(16).padStart(2, '0');
  return hex;
}

/** Null when the file matches the manifest entry, else a short reason. A missing field is not checked. */
export async function verifyAsset(buf: ArrayBuffer, want: { hash?: string; bytes?: number }): Promise<string | null> {
  if (want.bytes !== undefined && buf.byteLength !== want.bytes) return `size ${buf.byteLength} instead of ${want.bytes}`;
  if (want.hash) {
    const got = await sha256Prefix(buf);
    if (got !== null && got !== want.hash) return `hash ${got} instead of ${want.hash}`;
  }
  return null;
}
