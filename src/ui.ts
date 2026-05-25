/**
 * Tiny terminal UI helpers. Zero dependencies. ANSI only when stdout is a TTY
 * and NO_COLOR is not set. Everything here degrades to plain text in pipes,
 * CI logs, and JSON output mode.
 */
import { stdout, stderr, stdin } from 'node:process';
import { createInterface, type Interface } from 'node:readline';

const isTty = !!stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';

function wrap(open: number, close: number) {
  return (s: string | number) => (isTty ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));
}

export const c = {
  bold:    wrap(1, 22),
  dim:     wrap(2, 22),
  italic:  wrap(3, 23),
  red:     wrap(31, 39),
  green:   wrap(32, 39),
  yellow:  wrap(33, 39),
  blue:    wrap(34, 39),
  magenta: wrap(35, 39),
  cyan:    wrap(36, 39),
  gray:    wrap(90, 39),
  white:   wrap(97, 39),
};

export const sym = {
  ok:    isTty ? c.green('\u2714') : 'OK ',   // heavy check
  fail:  isTty ? c.red('\u2718')   : 'FAIL', // heavy ballot x
  warn:  isTty ? c.yellow('\u26A0') : 'WARN',
  info:  isTty ? c.cyan('\u2139')  : 'i ',
  arrow: isTty ? c.gray('\u2192')  : '->',
  dot:   isTty ? c.gray('\u2022')  : '*',
};

export function banner(version: string) {
  if (!isTty) {
    out(`provedit-verify ${version}\n`);
    return;
  }
  const lines = [
    '  _ __  _ __ _____   _____  __| (_) |_ ',
    " | '_ \\| '__/ _ \\ \\ / / _ \\/ _` | | __|",
    ' | |_) | | | (_) \\ V /  __/ (_| | | |_ ',
    ' | .__/|_|  \\___/ \\_/ \\___|\\__,_|_|\\__|',
    ' |_|',
  ];
  for (const l of lines) out(c.cyan(l) + '\n');
  out(c.gray(`   chain verifier  ${c.dim('v' + version)}\n\n`));
}

export function out(s: string) { stdout.write(s); }
export function err(s: string) { stderr.write(s); }

/** Print a header with rule, e.g. `== Verifying chain ==`. */
export function section(label: string) {
  out('\n' + c.bold(c.white(label)) + '\n');
  out(c.gray('-'.repeat(Math.min(60, label.length + 8))) + '\n');
}

/** Key/value list. */
export function kv(rows: Array<[string, string]>) {
  const w = Math.max(...rows.map(([k]) => k.length));
  for (const [k, v] of rows) {
    out(`  ${c.gray(k.padEnd(w))}  ${v}\n`);
  }
}

/** Render the 5-check summary table. */
export function checksTable(checks: Array<{ name: string; status: 'ok' | 'fail' | 'skip'; detail?: string }>) {
  const nameW = Math.max(10, ...checks.map(x => x.name.length));
  out('\n');
  for (const ch of checks) {
    const icon = ch.status === 'ok' ? sym.ok : ch.status === 'fail' ? sym.fail : c.gray('-');
    const name = ch.status === 'fail' ? c.red(c.bold(ch.name.padEnd(nameW)))
              : ch.status === 'ok'   ? c.white(ch.name.padEnd(nameW))
              : c.gray(ch.name.padEnd(nameW));
    const det  = ch.detail ? '  ' + c.gray(ch.detail) : '';
    out(`  ${icon}  ${name}${det}\n`);
  }
  out('\n');
}

// --- Spinner ---------------------------------------------------------------

const SPIN_FRAMES = ['\u2807', '\u280B', '\u2819', '\u2838', '\u28B0', '\u28E0', '\u28C4', '\u2846'];

export interface Spinner {
  update(label: string): void;
  succeed(label?: string): void;
  fail(label?: string): void;
  stop(): void;
}

export function spinner(initial: string): Spinner {
  let label = initial;
  let i = 0;
  let timer: NodeJS.Timeout | null = null;
  const draw = () => {
    if (!isTty) return;
    stdout.write(`\r${c.cyan(SPIN_FRAMES[i = (i + 1) % SPIN_FRAMES.length]!)} ${label}\x1b[K`);
  };
  if (isTty) {
    stdout.write(`\r${c.cyan(SPIN_FRAMES[0]!)} ${label}`);
    timer = setInterval(draw, 80);
    timer.unref?.();
  } else {
    out(`${label}...\n`);
  }
  const clearLine = () => { if (isTty) stdout.write('\r\x1b[K'); };
  return {
    update(l) { label = l; if (!isTty) out(`${l}...\n`); },
    succeed(l) {
      if (timer) clearInterval(timer);
      clearLine();
      out(`${sym.ok} ${l ?? label}\n`);
    },
    fail(l) {
      if (timer) clearInterval(timer);
      clearLine();
      out(`${sym.fail} ${l ?? label}\n`);
    },
    stop() { if (timer) clearInterval(timer); clearLine(); },
  };
}

// --- Prompts ---------------------------------------------------------------

function withRl<T>(fn: (rl: Interface) => Promise<T>): Promise<T> {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  return fn(rl).finally(() => rl.close());
}

export async function ask(question: string, opts: { default?: string } = {}): Promise<string> {
  return withRl(rl => new Promise<string>(resolve => {
    const def = opts.default ? c.gray(` (${opts.default})`) : '';
    rl.question(`${c.cyan('?')} ${c.bold(question)}${def} `, ans => {
      resolve(ans.trim() || opts.default || '');
    });
  }));
}

/** Read a line with input hidden (for passwords / OTPs). Like `sudo`. */
export async function askSecret(question: string): Promise<string> {
  const prompt = `${c.cyan('?')} ${c.bold(question)} ${c.gray('(input hidden)')} `;
  stdout.write(prompt);

  // If stdin is not a TTY (piped/redirected), just read a line normally.
  if (!stdin.isTTY) {
    return withRl(rl => new Promise<string>(resolve => {
      rl.question('', ans => { stdout.write('\n'); resolve(ans); });
    }));
  }

  return new Promise<string>((resolve, reject) => {
    const chars: string[] = [];
    const wasRaw = stdin.isRaw;
    try { stdin.setRawMode(true); } catch (e) { reject(e as Error); return; }
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.removeListener('data', onData);
      try { stdin.setRawMode(wasRaw); } catch { /* ignore */ }
      stdin.pause();
    };

    const onData = (chunk: string) => {
      for (const ch of chunk) {
        const code = ch.charCodeAt(0);
        if (ch === '\n' || ch === '\r') {
          stdout.write('\n');
          cleanup();
          resolve(chars.join(''));
          return;
        }
        if (code === 3) { // Ctrl-C
          stdout.write('^C\n');
          cleanup();
          process.exit(130);
        }
        if (code === 127 || code === 8) { // backspace
          chars.pop();
          continue;
        }
        if (code < 32) continue; // ignore other control chars
        chars.push(ch);
      }
    };

    stdin.on('data', onData);
  });
}

export async function askChoice<T>(question: string, choices: Array<{ label: string; value: T; hint?: string }>): Promise<T> {
  out(`${c.cyan('?')} ${c.bold(question)}\n`);
  choices.forEach((ch, i) => {
    const hint = ch.hint ? '  ' + c.gray(ch.hint) : '';
    out(`  ${c.gray(String(i + 1).padStart(2))}. ${ch.label}${hint}\n`);
  });
  while (true) {
    const a = await ask(`  Select 1-${choices.length}:`);
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1]!.value;
    err(c.red(`  not a valid choice: ${a}\n`));
  }
}

/** Format an ISO timestamp as relative ("3m ago"). */
export function rel(iso: string | undefined | null): string {
  if (!iso) return '-';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const dt = (Date.now() - t) / 1000;
  if (dt < 60) return `${Math.floor(dt)}s ago`;
  if (dt < 3600) return `${Math.floor(dt / 60)}m ago`;
  if (dt < 86400) return `${Math.floor(dt / 3600)}h ago`;
  return `${Math.floor(dt / 86400)}d ago`;
}

/** Pretty number with thousands separators. */
export function num(n: number): string {
  return n.toLocaleString('en-US');
}
