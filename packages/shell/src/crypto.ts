/**
 * Web Crypto helpers for SHA-256 verification and cryptographic nonces/tokens.
 */

/** Computes the lowercase hex SHA-256 digest of a buffer or UTF-8 string using Web Crypto. */
export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes =
    typeof data === 'string'
      ? new TextEncoder().encode(data)
      : data instanceof Uint8Array
        ? data
        : new Uint8Array(data);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i++) {
    hex += out[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Generates a cryptographically secure lowercase hex string of `byteLength` random bytes. */
export function generateCryptoHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}
