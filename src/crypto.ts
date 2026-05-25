/**
 * Hashing primitives. Uses Node's built-in crypto so the verifier has no
 * non-trivial dependencies beyond `canonicalize`.
 */
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import canonicalizePkg from 'canonicalize';

const canonicalize = (canonicalizePkg as unknown as { default?: (v: unknown) => string | undefined }).default
  ?? (canonicalizePkg as unknown as (v: unknown) => string | undefined);

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function sha256Bytes(input: string | Uint8Array): Buffer {
  return createHash('sha256').update(input).digest();
}

export function hashCanonical(obj: unknown): string {
  const c = canonicalize(obj);
  if (typeof c !== 'string') throw new Error('canonicalize failed');
  return sha256Hex(c);
}

export function canonicalString(obj: unknown): string {
  const c = canonicalize(obj);
  if (typeof c !== 'string') throw new Error('canonicalize failed');
  return c;
}

/**
 * Verify an ES256 signature (ECDSA P-256, SHA-256).
 * `signatureB64Url` may be either raw 64-byte concat (R||S) or DER. Web Crypto
 * uses raw, OpenSSL uses DER. We accept either by trying both.
 */
export function verifyEs256(publicJwk: object, message: string | Uint8Array, signatureB64Url: string): boolean {
  const key = createPublicKey({ key: publicJwk as never, format: 'jwk' });
  const sig = b64UrlToBuffer(signatureB64Url);
  // Try IEEE-P1363 (raw 64 bytes) first.
  if (sig.length === 64) {
    try {
      return cryptoVerify('sha256', toBuf(message), { key, dsaEncoding: 'ieee-p1363' }, sig);
    } catch { /* fall through */ }
  }
  // Try DER.
  try {
    return cryptoVerify('sha256', toBuf(message), { key, dsaEncoding: 'der' }, sig);
  } catch {
    return false;
  }
}

function toBuf(x: string | Uint8Array): Buffer {
  return typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x);
}

function b64UrlToBuffer(s: string): Buffer {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}
