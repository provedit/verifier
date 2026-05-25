/**
 * Public bundle types. These are the SHAPES we read off the wire. The verifier
 * never trusts JSON; everything that matters is re-hashed.
 */

export interface ChainEntry {
  id: string;
  tenantId: string;
  chainSeq: number;
  actionId: string;
  actionHash: string;
  prevEntryHash: string;       // 64-char hex or 'GENESIS'
  entryHash: string;
  batchId: string | null;
  committedAt: string;
  schemaVersion: number;
}

export interface Batch {
  id: string;
  tenantId: string;
  fromSeq: number;
  toSeq: number;
  merkleRoot: string;
  kid: string;
  alg: 'ES256';
  signature: string;           // base64url
  signedAt: string;            // ISO
  schemaVersion: number;
}

export interface PublicKeyEntry {
  kid: string;
  alg: 'ES256';
  publicJwk: object;           // JWK
  status: 'active' | 'retired';
  notBefore: string;
  notAfter: string | null;
}

export interface Anchor {
  id: string;
  docType: 'anchor';
  tenantId: string;
  chainSeq: number;
  entryHash: string;
  ledger: string;
  ledgerRef: string;
  anchoredAt: string;
}
