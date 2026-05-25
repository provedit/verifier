#!/usr/bin/env node
/**
 * provedit-verify  -  independent CLI verifier for the Provedit chain protocol.
 *
 * Subcommands:
 *   login       Sign in to app.provedit.ai and cache a session.
 *   logout      Remove the cached session.
 *   whoami      Show the cached identity and API base.
 *   tenants     List tenant memberships visible to the cached user.
 *   verify      Run the five integrity checks against a tenant chain.
 *   help        Show usage.
 *
 * The verifier never makes a write request. All chain/batches/keys/anchors
 * endpoints are GET-only. Auth is optional (the bundles are public per SPEC),
 * but using a logged-in session lets the CLI pick your tenant for you and
 * gates `verify` behind an `auditor` role, which mirrors what an external
 * auditor would actually do.
 */
import { verifyTenant, type ProgressEvent, type VerifyResult } from './verify.js';
import {
  authHeaders, canAudit, clearSession, fetchMemberships, interactiveLogin,
  loadSession, sessionPath, type Membership, type Session,
} from './auth.js';
import {
  askChoice, banner, c, checksTable, err, kv, num, out, rel, section, spinner, sym,
} from './ui.js';

const VERSION = '0.1.0';
const DEFAULT_API = 'https://api.provedit.ai';

interface CliArgs {
  cmd: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { cmd: 'verify', positional: [], flags: {} };
  if (argv.length === 0) { out.cmd = 'help'; return out; }
  const first = argv[0]!;
  const known = ['login', 'logout', 'whoami', 'tenants', 'verify', 'help', '-h', '--help', '-v', '--version'];
  let i = 0;
  if (known.includes(first)) {
    if (first === '-h' || first === '--help') out.cmd = 'help';
    else if (first === '-v' || first === '--version') out.cmd = 'version';
    else out.cmd = first;
    i = 1;
  }
  for (; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) { out.flags[key] = next; i++; }
      else out.flags[key] = true;
    } else if (a.startsWith('-') && a.length > 1) {
      out.flags[a.slice(1)] = true;
    } else {
      out.positional.push(a);
    }
  }
  return out;
}

function apiBaseFrom(args: CliArgs, sess: Session | null): string {
  const flag = typeof args.flags.api === 'string' ? args.flags.api : null;
  if (flag) return flag.replace(/\/$/, '');
  if (sess) return sess.apiBase;
  if (process.env.PROVEDIT_API) return process.env.PROVEDIT_API.replace(/\/$/, '');
  return DEFAULT_API;
}

function printHelp() {
  out(`\n${c.bold('provedit-verify')} ${c.gray('v' + VERSION)}\n`);
  out(`${c.gray('Independent verifier for the Provedit chain protocol.')}\n\n`);
  out(`${c.bold('Usage')}\n`);
  out(`  provedit-verify ${c.cyan('<command>')} [options]\n\n`);
  out(`${c.bold('Commands')}\n`);
  out(`  ${c.cyan('login')}      ${c.gray('Sign in to app.provedit.ai and cache the session')}\n`);
  out(`  ${c.cyan('logout')}     ${c.gray('Forget the cached session')}\n`);
  out(`  ${c.cyan('whoami')}     ${c.gray('Show the cached identity')}\n`);
  out(`  ${c.cyan('tenants')}    ${c.gray('List tenants you can audit')}\n`);
  out(`  ${c.cyan('verify')}     ${c.gray('Run the five integrity checks (default command)')}\n\n`);
  out(`${c.bold('verify options')}\n`);
  out(`  ${c.cyan('--tenant')} ${c.gray('<id>')}     tenant to verify (omit to pick interactively)\n`);
  out(`  ${c.cyan('--from')}   ${c.gray('<n>')}      first chainSeq            ${c.gray('[1]')}\n`);
  out(`  ${c.cyan('--to')}     ${c.gray('<n>')}      last chainSeq             ${c.gray('[1000]')}\n`);
  out(`  ${c.cyan('--api')}    ${c.gray('<url>')}    API base                  ${c.gray('[' + DEFAULT_API + ']')}\n`);
  out(`  ${c.cyan('--json')}              machine-readable output, suitable for CI\n`);
  out(`  ${c.cyan('--no-auth')}           skip the session, use only public endpoints\n\n`);
  out(`${c.bold('Examples')}\n`);
  out(`  ${c.gray('$')} provedit-verify login\n`);
  out(`  ${c.gray('$')} provedit-verify verify --tenant ten_abc --from 1 --to 5000\n`);
  out(`  ${c.gray('$')} provedit-verify verify --json | jq .ok\n\n`);
}

// --- main ------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));

  switch (args.cmd) {
    case 'help':    printHelp(); return 0;
    case 'version': out(VERSION + '\n'); return 0;
    case 'login':   return await cmdLogin(args);
    case 'logout':  return cmdLogout();
    case 'whoami':  return cmdWhoami(args);
    case 'tenants': return await cmdTenants(args);
    case 'verify':  return await cmdVerify(args);
    default:        printHelp(); return 2;
  }
}

async function cmdLogin(args: CliArgs): Promise<number> {
  const apiBase = apiBaseFrom(args, null);
  banner(VERSION);
  out(`${sym.info} Logging in to ${c.bold(apiBase)}\n\n`);
  const emailFlag = typeof args.flags.email === 'string' ? args.flags.email : undefined;
  try {
    const sess = await interactiveLogin(apiBase, emailFlag !== undefined ? { email: emailFlag } : {});
    out(`\n${sym.ok} Signed in as ${c.bold(sess.email)}\n`);
    out(`${c.gray('  session cached at ' + sessionPath())}\n`);
    return 0;
  } catch (e) {
    err(`\n${sym.fail} ${(e as Error).message}\n`);
    return 1;
  }
}

function cmdLogout(): number {
  const sess = loadSession();
  if (!sess) { out(`${sym.info} No cached session.\n`); return 0; }
  clearSession();
  out(`${sym.ok} Removed cached session for ${c.bold(sess.email)}.\n`);
  return 0;
}

function cmdWhoami(_args: CliArgs): number {
  const sess = loadSession();
  if (!sess) { out(`${sym.warn} Not signed in. Run ${c.cyan('provedit-verify login')}.\n`); return 1; }
  kv([
    ['email',    c.bold(sess.email)],
    ['user id',  sess.userId],
    ['api',      sess.apiBase],
    ['cached',   rel(sess.savedAt)],
    ['file',     c.gray(sessionPath())],
  ]);
  return 0;
}

async function cmdTenants(args: CliArgs): Promise<number> {
  const sess = loadSession();
  if (!sess) { err(`${sym.warn} Not signed in. Run ${c.cyan('provedit-verify login')}.\n`); return 1; }
  void apiBaseFrom(args, sess);
  const sp = spinner('Fetching memberships...');
  let ms: Membership[];
  try {
    ms = await fetchMemberships(sess);
    sp.succeed(`Found ${num(ms.length)} membership${ms.length === 1 ? '' : 's'}.`);
  } catch (e) {
    sp.fail((e as Error).message);
    return 1;
  }
  if (ms.length === 0) { out(`${c.gray('  (no tenants yet)')}\n`); return 0; }
  section('Tenants');
  const nameW = Math.max(8, ...ms.map(m => m.tenantName.length));
  const roleW = Math.max(6, ...ms.map(m => m.role.length));
  for (const m of ms) {
    const auditable = canAudit(m.role);
    const flag = auditable ? c.green('audit ok') : c.gray('cannot audit');
    out(`  ${c.bold(m.tenantName.padEnd(nameW))}  ${c.cyan(m.role.padEnd(roleW))}  ${c.gray(m.tenantId)}  ${flag}\n`);
  }
  out('\n');
  return 0;
}

async function cmdVerify(args: CliArgs): Promise<number> {
  const json = args.flags.json === true;
  const noAuth = args.flags['no-auth'] === true;
  const sess = noAuth ? null : loadSession();
  const apiBase = apiBaseFrom(args, sess);

  // Resolve tenant
  let tenantId = (typeof args.flags.tenant === 'string' ? args.flags.tenant : '')
              || args.positional[0]
              || '';

  if (!tenantId) {
    if (!sess) {
      if (json) { writeJson({ ok: false, error: 'tenant_required' }); return 2; }
      err(`${sym.warn} No --tenant given and no cached session.\n`);
      err(`  Run ${c.cyan('provedit-verify login')} first, or pass ${c.cyan('--tenant <id>')}.\n`);
      return 2;
    }
    if (json) { writeJson({ ok: false, error: 'tenant_required' }); return 2; }
    banner(VERSION);
    const ms = await fetchMemberships(sess);
    const audit = ms.filter(m => canAudit(m.role));
    if (audit.length === 0) {
      err(`${sym.fail} None of your memberships have role >= auditor.\n`);
      return 1;
    }
    if (audit.length === 1) {
      tenantId = audit[0]!.tenantId;
      out(`${sym.info} Using your only auditable tenant: ${c.bold(audit[0]!.tenantName)} ${c.gray('(' + tenantId + ')')}\n`);
    } else {
      tenantId = await askChoice('Pick a tenant to verify:',
        audit.map(m => ({ label: c.bold(m.tenantName), value: m.tenantId, hint: `${m.role}  ${m.tenantId}` })));
    }
  }

  const fromSeq = args.flags.from !== undefined ? Number(args.flags.from) : 1;
  const toSeq   = args.flags.to   !== undefined ? Number(args.flags.to)   : 1000;
  if (!Number.isFinite(fromSeq) || !Number.isFinite(toSeq) || fromSeq < 1 || toSeq < fromSeq) {
    err(`${sym.fail} invalid --from/--to range\n`);
    return 2;
  }

  if (!json) {
    banner(VERSION);
    kv([
      ['tenant', c.bold(tenantId)],
      ['range',  `seq ${num(fromSeq)} \u2192 ${num(toSeq)}`],
      ['api',    apiBase],
      ['auth',   sess ? `${sess.email} ${c.gray('(cached)')}` : c.gray('public mode')],
    ]);
    section('Running checks');
  }

  const sp = json ? null : spinner('Fetching public bundles...');
  const onProgress = (ev: ProgressEvent) => {
    if (json || !sp) return;
    switch (ev.kind) {
      case 'fetch:done':
        sp.succeed(`Pulled ${num(ev.entries)} entries, ${num(ev.batches)} batches, ${num(ev.anchors)} anchor(s), ${num(ev.keys)} key(s).`);
        break;
      case 'check:start':
        sp.update(`Checking ${c.cyan(ev.check)}...`);
        break;
      case 'check:done':
        // table is printed at the end; quietly update spinner label
        break;
      case 'check:fail':
        sp.fail(`${c.red(ev.check)}: ${ev.detail}`);
        break;
    }
  };

  let result: VerifyResult;
  const startedAt = Date.now();
  try {
    result = await verifyTenant({
      tenantId,
      apiBase,
      fromSeq,
      toSeq,
      ...(sess ? { authHeaders: authHeaders(sess) } : {}),
      onProgress,
    });
  } catch (e) {
    sp?.fail((e as Error).message);
    if (json) writeJson({ ok: false, error: (e as Error).message });
    return 1;
  }
  const elapsedMs = Date.now() - startedAt;

  if (json) {
    writeJson(result);
    return result.ok ? 0 : 1;
  }

  if (sp && (sp as { stop?: () => void }).stop) sp.stop();
  checksTable(result.checks.map(ch => ({
    name: ch.name,
    status: ch.status,
    ...(ch.detail !== undefined ? { detail: ch.detail } : {}),
  })));

  if (result.ok) {
    out(`${sym.ok} ${c.green(c.bold('Chain verified.'))}\n`);
    kv([
      ['entries',  num(result.entriesChecked)],
      ['batches',  num(result.batchesChecked)],
      ['anchors',  num(result.anchorsChecked)],
      ['elapsed',  `${elapsedMs} ms`],
      ['at',       result.verifiedAt],
    ]);
    out('\n');
    return 0;
  } else {
    out(`${sym.fail} ${c.red(c.bold('Verification failed.'))}\n`);
    const f = result.failure;
    kv([
      ['check',    c.red(f.check)],
      ['reason',   f.reason],
      ...(f.chainSeq !== undefined ? [['chainSeq', String(f.chainSeq)] as [string, string]] : []),
      ...(f.batchId  !== undefined ? [['batchId',  f.batchId]          as [string, string]] : []),
      ...(f.anchorId !== undefined ? [['anchorId', f.anchorId]         as [string, string]] : []),
      ['elapsed',  `${elapsedMs} ms`],
    ]);
    out('\n');
    return 1;
  }
}

function writeJson(v: unknown) {
  process.stdout.write(JSON.stringify(v, null, 2) + '\n');
}

main().then(
  code => { process.exitCode = code ?? 0; },
  e => { err(`\n${sym.fail} fatal: ${(e as Error).stack ?? (e as Error).message}\n`); process.exitCode = 3; },
);
