/**
 * Deterministische Ergebnisprüfung (ohne LLM): „Werkzeug erfolgreich“ ist kein Beweis für ein fertiges Ergebnis.
 * Vor dem Abschluss eines Auftrags werden die geänderten Dateien nach Typ geprüft und vorhandene Projektskripte
 * (typecheck, lint, test, build) ausgeführt. Ergebnis: verifiziert, teilweise, fehlgeschlagen oder nicht verifizierbar.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProcessResult } from './sandbox';

export type CheckStatus = 'passed' | 'failed' | 'skipped';
export interface CheckResult { id: string; label: string; status: CheckStatus; detail: string; durationMs: number }
export type Verdict = 'verified' | 'partial' | 'failed' | 'unverifiable';
export interface ValidationReport { verdict: Verdict; checks: CheckResult[]; at: string; files: number }
export type Runner = (command: string, args: string[], options: { cwd: string; timeoutMs: number }) => Promise<ProcessResult>;

const tail = (text: string, max = 1200) => (text.length > max ? `…${text.slice(-max)}` : text).trim();
const SCRIPT_ORDER = ['typecheck', 'lint', 'test', 'build'];

export function verdictOf(checks: CheckResult[]): Verdict {
  const ran = checks.filter((check) => check.status !== 'skipped');
  if (!ran.length) return 'unverifiable';
  if (ran.some((check) => check.status === 'failed')) return ran.some((check) => check.status === 'passed') ? 'partial' : 'failed';
  return 'verified';
}

/** Inline-Skripte einer HTML-Datei (ohne src) – für eine Syntaxprüfung mit node --check. */
export function inlineScripts(html: string): string[] {
  const scripts: string[] = [];
  const pattern = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) if (!/type=["'](?!text\/javascript|module)[^"']+["']/i.test(match[1]) && match[2].trim()) scripts.push(match[2]);
  return scripts;
}

export async function validateWorkspace(workspace: string, changed: string[], run: Runner, options: { timeoutMs?: number; tmpDir: string }): Promise<ValidationReport> {
  const checks: CheckResult[] = [];
  const timed = async (id: string, label: string, fn: () => Promise<{ status: CheckStatus; detail: string }>) => {
    const started = Date.now();
    try { const result = await fn(); checks.push({ id, label, ...result, durationMs: Date.now() - started }); }
    catch (error) { checks.push({ id, label, status: 'failed', detail: tail(error instanceof Error ? error.message : String(error)), durationMs: Date.now() - started }); }
  };
  const files = changed.filter((file) => !file.startsWith('agentix-results/') && !file.startsWith('.agentix')).slice(0, 60);
  const read = (file: string) => fs.readFile(path.join(workspace, file));
  const exists = async (file: string) => Boolean(await fs.stat(path.join(workspace, file)).catch(() => null));

  for (const file of files) {
    if (!(await exists(file))) continue; // gelöschte Dateien
    const ext = path.extname(file).toLowerCase();
    if (ext === '.json') await timed(`json:${file}`, `${file}: gültiges JSON`, async () => { JSON.parse((await read(file)).toString('utf8')); return { status: 'passed', detail: 'ok' }; });
    else if (['.js', '.mjs', '.cjs'].includes(ext)) await timed(`js:${file}`, `${file}: Syntax`, async () => {
      const result = await run(process.execPath, ['--check', file], { cwd: workspace, timeoutMs: 30_000 });
      return result.exitCode === 0 ? { status: 'passed', detail: 'ok' } : { status: 'failed', detail: tail(result.stderr || result.stdout) };
    });
    else if (ext === '.py') await timed(`py:${file}`, `${file}: Syntax`, async () => {
      const result = await run('python3', ['-m', 'py_compile', file], { cwd: workspace, timeoutMs: 30_000 });
      return result.exitCode === 0 ? { status: 'passed', detail: 'ok' } : { status: 'failed', detail: tail(result.stderr || result.stdout) };
    });
    else if (ext === '.html' || ext === '.htm') await timed(`html:${file}`, `${file}: Aufbau und Skripte`, async () => {
      const html = (await read(file)).toString('utf8');
      const problems: string[] = [];
      if (!/<html|<!doctype html/i.test(html)) problems.push('kein <html>/<!doctype>');
      if ((html.match(/<script\b/gi) ?? []).length !== (html.match(/<\/script>/gi) ?? []).length) problems.push('ungleich viele <script>/</script>');
      const scripts = inlineScripts(html);
      for (const [index, code] of scripts.entries()) {
        const temp = path.join(options.tmpDir, `inline-${Date.now()}-${index}.js`);
        await fs.mkdir(options.tmpDir, { recursive: true });
        // Module-Syntax (import/export) prüft node --check nur als .mjs korrekt.
        const target = /^\s*(import|export)\s/m.test(code) ? temp.replace(/\.js$/, '.mjs') : temp;
        await fs.writeFile(target, code);
        const result = await run(process.execPath, ['--check', target], { cwd: options.tmpDir, timeoutMs: 30_000 });
        await fs.rm(target, { force: true });
        if (result.exitCode !== 0) problems.push(`Skript ${index + 1}: ${tail((result.stderr || result.stdout).replace(new RegExp(target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), `${file}#script${index + 1}`), 600)}`);
      }
      return problems.length ? { status: 'failed', detail: problems.join('\n') } : { status: 'passed', detail: `${scripts.length} Inline-Skript(e) syntaktisch korrekt` };
    });
    else if (ext === '.zip') await timed(`zip:${file}`, `${file}: Archiv lesbar`, async () => {
      const result = await run('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); bad=z.testzip(); print(len(z.namelist())); sys.exit(1 if bad else 0)', file], { cwd: workspace, timeoutMs: 60_000 });
      return result.exitCode === 0 ? { status: 'passed', detail: `${result.stdout.trim()} Einträge` } : { status: 'failed', detail: tail(result.stderr || result.stdout || 'beschädigt') };
    });
    else if (['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) await timed(`img:${file}`, `${file}: Bilddatei`, async () => {
      const head = (await read(file)).subarray(0, 12);
      const ok = (ext === '.png' && head[0] === 0x89 && head.toString('latin1', 1, 4) === 'PNG') || (['.jpg', '.jpeg'].includes(ext) && head[0] === 0xff && head[1] === 0xd8) || (ext === '.gif' && head.toString('latin1', 0, 3) === 'GIF') || (ext === '.webp' && head.toString('latin1', 8, 12) === 'WEBP');
      return ok ? { status: 'passed', detail: 'Dateikopf passt zum Format' } : { status: 'failed', detail: 'Dateikopf passt nicht zum Format (beschädigt oder falsche Endung)' };
    });
  }

  // Projektskripte nur, wenn Code geändert wurde und Abhängigkeiten installiert sind (keine Installation im Prüfschritt).
  const codeChanged = files.some((file) => /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|css|scss|json)$/.test(file));
  const pkg = await fs.readFile(path.join(workspace, 'package.json'), 'utf8').then((text) => JSON.parse(text) as { scripts?: Record<string, string> }).catch(() => null);
  if (codeChanged && pkg?.scripts) {
    const hasModules = await exists('node_modules');
    for (const name of SCRIPT_ORDER.filter((script) => pkg.scripts?.[script])) {
      if (!hasModules) { checks.push({ id: `npm:${name}`, label: `npm run ${name}`, status: 'skipped', detail: 'Abhängigkeiten nicht installiert (node_modules fehlt)', durationMs: 0 }); continue; }
      await timed(`npm:${name}`, `npm run ${name}`, async () => {
        const result = await run('npm', ['run', '-s', name], { cwd: workspace, timeoutMs: options.timeoutMs ?? 300_000 });
        return result.exitCode === 0 ? { status: 'passed', detail: tail(result.stdout, 300) || 'ok' } : { status: 'failed', detail: result.timedOut ? 'Zeitüberschreitung' : tail(`${result.stdout}\n${result.stderr}`) };
      });
    }
  }
  return { verdict: verdictOf(checks), checks, at: new Date().toISOString(), files: files.length };
}

/** Kurztext für den Agenten: nur fehlgeschlagene Prüfungen mit Ausgabe. */
export function repairPrompt(report: ValidationReport): string {
  const failed = report.checks.filter((check) => check.status === 'failed');
  return `Automatische Prüfung (ohne KI) vor dem Abschluss: ${failed.length} von ${report.checks.length} Prüfungen fehlgeschlagen.\n${failed.map((check) => `- ${check.label}:\n${check.detail}`).join('\n')}\nBehebe die Ursachen, prüfe erneut und antworte dann mit der Zusammenfassung.`;
}
