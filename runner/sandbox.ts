import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

/** Löst einen relativen Pfad sicher innerhalb des Arbeitsbereichs auf (kein "..", keine Symlink-Flucht). */
export async function resolveInside(root: string, relative: string, options: { mustExist?: boolean } = {}): Promise<string> {
  if (typeof relative !== 'string' || relative.length > 1000 || relative.includes('\0')) throw new Error('Ungültiger Pfad.');
  const cleaned = relative.replace(/\\/g, '/').trim() || '.';
  if (path.isAbsolute(cleaned)) throw new Error('Absolute Pfade sind nicht erlaubt; Pfade sind relativ zum Arbeitsbereich.');
  const realRoot = await fs.realpath(root);
  const target = path.resolve(realRoot, cleaned);
  if (target !== realRoot && !target.startsWith(realRoot + path.sep)) throw new Error(`Pfad verlässt den Arbeitsbereich: ${relative}`);
  if (/(^|\/)\.git(\/|$)/.test(path.relative(realRoot, target).replace(/\\/g, '/'))) throw new Error('Direkter Zugriff auf .git ist nicht erlaubt; Git-Werkzeuge verwenden.');
  // Existierende Vorfahren auf Symlinks prüfen, die aus dem Arbeitsbereich führen.
  let probe = target;
  while (probe.length >= realRoot.length) {
    try {
      const real = await fs.realpath(probe);
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error(`Symlink zeigt aus dem Arbeitsbereich: ${relative}`);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (options.mustExist && probe === target) throw new Error(`Datei nicht gefunden: ${relative}`);
      probe = path.dirname(probe);
    }
  }
  return target;
}

export function relativeTo(root: string, absolute: string) { return path.relative(root, absolute).replace(/\\/g, '/') || '.'; }

/** Umgebungsvariablen, die niemals an Kindprozesse weitergegeben werden. */
const SECRET_PATTERN = /(TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION)/i;
const ALLOWED_ENV = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'USER', 'SHELL', 'TERM', 'CI', 'NODE_OPTIONS', 'PYTHONUNBUFFERED', 'PIP_DISABLE_PIP_VERSION_CHECK', 'DISPLAY', 'XDG_CACHE_HOME', 'npm_config_cache', 'PLAYWRIGHT_BROWSERS_PATH', 'UE_ROOT', 'RUNNER_TOOL_CACHE', 'RUNNER_TEMP', 'GITHUB_WORKSPACE', 'JAVA_HOME'];

export function scrubbedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ALLOWED_ENV) if (process.env[name] !== undefined && !SECRET_PATTERN.test(name)) env[name] = process.env[name];
  env.PYTHONUNBUFFERED = '1';
  env.CI = 'true';
  return { ...env, ...extra };
}

export interface ProcessResult { exitCode: number | null; signal: string | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean; truncated: boolean }

/**
 * Startet ein Programm ohne Shell (argv), mit Timeout, Ausgabelimit und bereinigter Umgebung.
 * Schutz vor Command Injection: Argumente werden nie von einer Shell interpretiert.
 */
export function runProcess(command: string, args: string[], options: { cwd: string; timeoutMs: number; maxOutput?: number; env?: Record<string, string>; input?: string; onOutput?: (chunk: string) => void; keepEnv?: boolean }): Promise<ProcessResult> {
  if (!/^[\w./+-]+$/.test(command)) return Promise.reject(new Error(`Ungültiger Programmname: ${command}`));
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.includes('\0'))) return Promise.reject(new Error('Argumente müssen Strings sein.'));
  const maxOutput = options.maxOutput ?? 200_000;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.keepEnv ? { ...process.env, ...options.env } : scrubbedEnv(options.env), shell: false, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = ''; let stderr = ''; let truncated = false; let timedOut = false;
    const append = (current: string, chunk: string) => {
      if (current.length >= maxOutput) { truncated = true; return current; }
      const next = current + chunk;
      if (next.length > maxOutput) { truncated = true; return next.slice(0, maxOutput); }
      return next;
    };
    child.stdout.on('data', (chunk: Buffer) => { const text = chunk.toString('utf8'); stdout = append(stdout, text); options.onOutput?.(text); });
    child.stderr.on('data', (chunk: Buffer) => { const text = chunk.toString('utf8'); stderr = append(stderr, text); options.onOutput?.(text); });
    const kill = () => { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); reject(new Error(`Programm ${command} konnte nicht gestartet werden: ${error.message}`)); });
    child.on('close', (exitCode, signal) => { clearTimeout(timer); resolve({ exitCode, signal, stdout, stderr, durationMs: Date.now() - started, timedOut, truncated }); });
    if (options.input) child.stdin.end(options.input); else child.stdin.end();
  });
}

export async function which(command: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, command);
    try { await fs.access(candidate, fs.constants.X_OK); return candidate; } catch { /* weiter */ }
  }
  return null;
}
