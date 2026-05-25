/**
 * Account-based auth against app.provedit.ai. The verifier only needs an
 * `auditor` (or higher) membership on the tenant it is verifying.
 *
 * Session storage:
 *   ~/.provedit/auth.json  (chmod 600)
 *   {
 *     apiBase: string,
 *     token: string,          // JWT bearer
 *     userId, email, name,
 *     savedAt: ISO
 *   }
 *
 * The token is a JWT issued by /v1/auth/login. We send it both as a Bearer
 * header AND as the session cookie (`paw_sess`), matching the web console.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, unlinkSync } from 'node:fs';
import { ask, askSecret } from './ui.js';

export interface Session {
  apiBase: string;
  token: string;
  userId: string;
  email: string;
  name?: string;
  savedAt: string;
}

export interface Membership {
  tenantId: string;
  tenantName: string;
  tenantSlug: string | null;
  role: 'owner' | 'admin' | 'operator' | 'auditor' | 'viewer';
  plan: string | null;
  joinedAt: string;
}

const ROLE_RANK: Record<Membership['role'], number> = {
  viewer: 0, auditor: 1, operator: 2, admin: 3, owner: 4,
};

const DIR = join(homedir(), '.provedit');
const FILE = join(DIR, 'auth.json');
const COOKIE_NAME = 'paw_sess';

export function sessionPath(): string { return FILE; }

export function loadSession(): Session | null {
  if (!existsSync(FILE)) return null;
  try { return JSON.parse(readFileSync(FILE, 'utf8')) as Session; }
  catch { return null; }
}

export function saveSession(s: Session): void {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(s, null, 2), 'utf8');
  try { chmodSync(FILE, 0o600); } catch { /* windows: best-effort */ }
}

export function clearSession(): void {
  if (existsSync(FILE)) unlinkSync(FILE);
}

export function authHeaders(s: Session): Record<string, string> {
  return {
    Authorization: `Bearer ${s.token}`,
    Cookie: `${COOKIE_NAME}=${s.token}`,
  };
}

/** Interactive login. Handles email-verification and MFA challenges. */
export async function interactiveLogin(apiBase: string, opts: { email?: string } = {}): Promise<Session> {
  const base = apiBase.replace(/\/$/, '');
  const email = opts.email ?? await ask('Email:');
  if (!email) throw new Error('email is required');
  const password = await askSecret('Password:');
  if (!password) throw new Error('password is required');

  let body: Record<string, string> = { email, password };
  let attempt = await postJson(`${base}/v1/auth/login`, body);

  // MFA loop
  if (attempt.status === 200 && attempt.json?.mfaRequired) {
    while (true) {
      const code = (await ask('MFA code (or "b" for backup code):')).trim();
      if (!code) continue;
      if (code === 'b' || code === 'B') {
        const backup = await ask('Backup code:');
        attempt = await postJson(`${base}/v1/auth/login`, { email, password, backupCode: backup });
      } else {
        attempt = await postJson(`${base}/v1/auth/login`, { email, password, mfaToken: code });
      }
      if (attempt.status === 200 && attempt.json?.token) break;
      if (attempt.status === 401) {
        // wrong code, retry
        continue;
      }
      throw new Error(`MFA failed: ${attempt.status} ${attempt.text.slice(0, 200)}`);
    }
  }

  if (attempt.status !== 200 || !attempt.json?.token) {
    const reason = attempt.json?.error ?? attempt.text.slice(0, 200);
    throw new Error(`login failed (${attempt.status}): ${reason}`);
  }

  const j = attempt.json as { token: string; user: { id: string; email: string; name?: string } };
  const sess: Session = {
    apiBase: base,
    token: j.token,
    userId: j.user.id,
    email: j.user.email,
    ...(j.user.name ? { name: j.user.name } : {}),
    savedAt: new Date().toISOString(),
  };
  saveSession(sess);
  return sess;
}

export async function fetchMemberships(s: Session): Promise<Membership[]> {
  const r = await fetch(`${s.apiBase}/v1/auth/me/memberships`, { headers: authHeaders(s) });
  if (r.status === 401) throw new Error('session expired; run `provedit-verify login`');
  if (!r.ok) throw new Error(`memberships failed: ${r.status}`);
  return (await r.json()) as Membership[];
}

export function canAudit(role: Membership['role']): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.auditor;
}

// --- internals -------------------------------------------------------------

interface PostResult { status: number; text: string; json: Record<string, unknown> | null }

async function postJson(url: string, body: Record<string, unknown>): Promise<PostResult> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, unknown> | null = null;
  try { json = text ? (JSON.parse(text) as Record<string, unknown>) : null; } catch { /* not json */ }
  return { status: r.status, text, json };
}
