import type { Anchor, Batch, ChainEntry, PublicKeyEntry } from './types.js';
import { hashCanonical, canonicalString, verifyEs256 } from './crypto.js';
import { merkleRootHex } from './merkle.js';

export type CheckName = 'continuity' | 'coverage' | 'merkle' | 'signature' | 'anchor';

export interface VerifyInput {
  tenantId: string;
  apiBase: string;
  fromSeq?: number;
  toSeq?: number;
  /** Override fetch (for tests). */
  fetchFn?: typeof fetch;
  /** Optional auth headers to attach to every request. */
  authHeaders?: Record<string, string>;
  /** Progress callback for the CLI. */
  onProgress?: (ev: ProgressEvent) => void;
}

export type ProgressEvent =
  | { kind: 'fetch:start' }
  | { kind: 'fetch:done'; entries: number; batches: number; keys: number; anchors: number }
  | { kind: 'check:start'; check: CheckName }
  | { kind: 'check:done'; check: CheckName; status: 'ok' | 'skip'; detail?: string }
  | { kind: 'check:fail'; check: CheckName; detail: string };

export interface CheckResult {
  name: CheckName;
  status: 'ok' | 'fail' | 'skip';
  detail?: string;
}

export interface VerifyOk {
  ok: true;
  tenantId: string;
  fromSeq: number;
  toSeq: number;
  entriesChecked: number;
  batchesChecked: number;
  anchorsChecked: number;
  verifiedAt: string;
  checks: CheckResult[];
}

export interface VerifyFail {
  ok: false;
  tenantId: string;
  fromSeq: number;
  toSeq: number;
  failure: {
    check: CheckName;
    reason: string;
    chainSeq?: number;
    batchId?: string;
    anchorId?: string;
  };
  checks: CheckResult[];
}

export type VerifyResult = VerifyOk | VerifyFail;

export async function verifyTenant(input: VerifyInput): Promise<VerifyResult> {
  const fromSeq = input.fromSeq ?? 1;
  const toSeq = input.toSeq ?? 1000;
  const fetchFn = input.fetchFn ?? fetch;
  const base = input.apiBase.replace(/\/$/, '');
  const tid = input.tenantId;
  const emit = input.onProgress ?? (() => {});
  const headers = input.authHeaders ?? {};

  const checks: CheckResult[] = [];
  const markOk = (name: CheckName, detail?: string) => {
    checks.push(detail !== undefined ? { name, status: 'ok', detail } : { name, status: 'ok' });
    emit(detail !== undefined ? { kind: 'check:done', check: name, status: 'ok', detail } : { kind: 'check:done', check: name, status: 'ok' });
  };
  const markSkip = (name: CheckName, detail: string) => {
    checks.push({ name, status: 'skip', detail });
    emit({ kind: 'check:done', check: name, status: 'skip', detail });
  };
  const markFail = (name: CheckName, reason: string, extra?: { chainSeq?: number; batchId?: string; anchorId?: string }): VerifyFail => {
    checks.push({ name, status: 'fail', detail: reason });
    emit({ kind: 'check:fail', check: name, detail: reason });
    return {
      ok: false,
      tenantId: tid,
      fromSeq,
      toSeq,
      failure: { check: name, reason, ...(extra ?? {}) },
      checks,
    };
  };

  emit({ kind: 'fetch:start' });
  const [keysResp, chainResp, batchesResp, anchorsResp] = await Promise.all([
    getJson<{ keys: PublicKeyEntry[] }>(`${base}/v1/keys/${tid}`, fetchFn, headers),
    getJson<{ entries: ChainEntry[] }>(`${base}/v1/chain/${tid}?fromSeq=${fromSeq}&toSeq=${toSeq}`, fetchFn, headers),
    getJson<{ batches: Batch[] }>(`${base}/v1/batches/${tid}?fromSeq=${fromSeq}&toSeq=${toSeq}`, fetchFn, headers),
    getJson<{ anchors: Anchor[] }>(`${base}/v1/anchors/${tid}`, fetchFn, headers).catch(() => ({ anchors: [] as Anchor[] })),
  ]);

  const entries = chainResp.entries.slice().sort((a, b) => a.chainSeq - b.chainSeq);
  const batches = batchesResp.batches.slice().sort((a, b) => a.fromSeq - b.fromSeq);
  const keys = keysResp.keys;
  const anchors = (anchorsResp.anchors ?? []).slice().sort((a, b) => a.chainSeq - b.chainSeq);

  emit({ kind: 'fetch:done', entries: entries.length, batches: batches.length, keys: keys.length, anchors: anchors.length });

  if (entries.length === 0) {
    return markFail('coverage', 'no entries returned for range');
  }

  // 1. Continuity
  emit({ kind: 'check:start', check: 'continuity' });
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const recomputed = hashCanonical({
      tenantId: e.tenantId,
      chainSeq: e.chainSeq,
      actionId: e.actionId,
      actionHash: e.actionHash,
      prevEntryHash: e.prevEntryHash,
    });
    if (recomputed !== e.entryHash) {
      return markFail('continuity', `entryHash mismatch at seq ${e.chainSeq}`, { chainSeq: e.chainSeq });
    }
    if (i === 0) {
      if (e.chainSeq === 1 && e.prevEntryHash !== 'GENESIS') {
        return markFail('continuity', `seq 1 must have prevEntryHash=GENESIS`, { chainSeq: e.chainSeq });
      }
    } else {
      const prev = entries[i - 1]!;
      if (e.prevEntryHash !== prev.entryHash) {
        return markFail('continuity', `prevEntryHash at seq ${e.chainSeq} does not match prior entryHash`, { chainSeq: e.chainSeq });
      }
    }
  }
  markOk('continuity', `${entries.length} entries linked`);

  // 2. Coverage
  emit({ kind: 'check:start', check: 'coverage' });
  const start = entries[0]!.chainSeq;
  const end = entries[entries.length - 1]!.chainSeq;
  for (let want = start; want <= end; want++) {
    const idx = want - start;
    if (entries[idx]?.chainSeq !== want) {
      return markFail('coverage', `missing chainSeq ${want}`);
    }
  }
  markOk('coverage', `seq ${start}-${end} complete`);

  // 3. Merkle
  emit({ kind: 'check:start', check: 'merkle' });
  let merkleCount = 0;
  for (const b of batches) {
    const members = entries.filter(e => e.chainSeq >= b.fromSeq && e.chainSeq <= b.toSeq);
    if (members.length === 0) continue;
    if (members.length !== b.toSeq - b.fromSeq + 1) {
      return markFail('merkle', `batch ${b.id} member count ${members.length} != ${b.toSeq - b.fromSeq + 1}`, { batchId: b.id });
    }
    const root = merkleRootHex(members.map(m => m.entryHash));
    if (root !== b.merkleRoot) {
      return markFail('merkle', `recomputed root ${root.slice(0, 12)}... != ${b.merkleRoot.slice(0, 12)}...`, { batchId: b.id });
    }
    merkleCount++;
  }
  if (merkleCount === 0) markSkip('merkle', 'no batches overlap range');
  else markOk('merkle', `${merkleCount} batch root${merkleCount === 1 ? '' : 's'} recomputed`);

  // 4. Signature
  emit({ kind: 'check:start', check: 'signature' });
  let sigCount = 0;
  for (const b of batches) {
    const members = entries.filter(e => e.chainSeq >= b.fromSeq && e.chainSeq <= b.toSeq);
    if (members.length === 0) continue;
    const key = pickKey(keys, b.kid, b.signedAt);
    if (!key) {
      return markFail('signature', `no key found for kid=${b.kid} valid at ${b.signedAt}`, { batchId: b.id });
    }
    const message = canonicalString({
      tenantId: b.tenantId,
      fromSeq: b.fromSeq,
      toSeq: b.toSeq,
      merkleRoot: b.merkleRoot,
      signedAt: b.signedAt,
    });
    if (!verifyEs256(key.publicJwk, message, b.signature)) {
      return markFail('signature', `signature did not verify for batch ${b.id}`, { batchId: b.id });
    }
    sigCount++;
  }
  if (sigCount === 0) markSkip('signature', 'no batches in range');
  else markOk('signature', `${sigCount} batch signature${sigCount === 1 ? '' : 's'} verified`);

  // 5. Anchor
  emit({ kind: 'check:start', check: 'anchor' });
  const overlapping = anchors.filter(a => a.chainSeq >= start && a.chainSeq <= end);
  if (overlapping.length === 0) {
    markSkip('anchor', anchors.length === 0 ? 'tenant has no anchors yet' : 'no anchors fall in range');
  } else {
    for (const a of overlapping) {
      const entry = entries.find(e => e.chainSeq === a.chainSeq);
      if (!entry) {
        return markFail('anchor', `anchor at seq ${a.chainSeq} has no matching entry in range`, { anchorId: a.id });
      }
      if (entry.entryHash !== a.entryHash) {
        return markFail('anchor', `anchor at seq ${a.chainSeq} entryHash diverges from chain`, { anchorId: a.id, chainSeq: a.chainSeq });
      }
    }
    markOk('anchor', `${overlapping.length} anchor${overlapping.length === 1 ? '' : 's'} match chain`);
  }

  return {
    ok: true,
    tenantId: tid,
    fromSeq: start,
    toSeq: end,
    entriesChecked: entries.length,
    batchesChecked: batches.filter(b => b.fromSeq <= end && b.toSeq >= start).length,
    anchorsChecked: overlapping.length,
    verifiedAt: new Date().toISOString(),
    checks,
  };
}

function pickKey(keys: PublicKeyEntry[], kid: string, atIso: string): PublicKeyEntry | undefined {
  const at = Date.parse(atIso);
  return keys.find(k => {
    if (k.kid !== kid) return false;
    const nb = Date.parse(k.notBefore);
    const na = k.notAfter ? Date.parse(k.notAfter) : Number.POSITIVE_INFINITY;
    return at >= nb && at < na;
  });
}

async function getJson<T>(url: string, fetchFn: typeof fetch, headers: Record<string, string>): Promise<T> {
  const r = await fetchFn(url, { headers });
  if (!r.ok) throw new Error(`GET ${url} -> ${r.status}`);
  return r.json() as Promise<T>;
}
