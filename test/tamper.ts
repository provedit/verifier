/**
 * Negative test: tamper with the chain bundle and verify the verifier rejects it.
 * Uses fetch override to inject a bad entry into the response.
 */
import { verifyTenant } from '../src/verify.js';

const REAL_API = 'http://localhost:8080';
const TENANT = 'ten_019dfd48f48a77daa80b887017';

function makeTamperingFetch(): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url.toString();
    const r = await fetch(u, init);
    if (!u.includes('/v1/chain/')) return r;
    const body = await r.json() as { entries: Array<Record<string, unknown>>; [k: string]: unknown };
    if (body.entries.length >= 2) {
      // Flip one bit in entry #2's actionHash (without recomputing entryHash).
      const e = body.entries[1] as { actionHash: string };
      e.actionHash = e.actionHash.replace(/^./, c => c === 'a' ? 'b' : 'a');
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

async function main() {
  const ok = await verifyTenant({ tenantId: TENANT, apiBase: REAL_API });
  console.log('CONTROL', ok);
  if (!ok.ok) { console.error('control failed; tenant chain is broken upstream'); process.exit(1); }

  const tampered = await verifyTenant({ tenantId: TENANT, apiBase: REAL_API, fetchFn: makeTamperingFetch() });
  console.log('TAMPERED', tampered);
  if (tampered.ok) { console.error('FAIL: verifier accepted a tampered chain'); process.exit(2); }
  if (tampered.failure.check !== 'continuity') {
    console.error(`FAIL: expected continuity failure, got ${tampered.failure.check}`); process.exit(3);
  }
  console.log('PASS: verifier rejected tampering');
}

main().catch(e => { console.error(e); process.exit(99); });
