/**
 * Abhängigkeitsmanager für Werkzeuge im Worker. Erkennt vorhandene Programme (Version, Pfad, Fähigkeiten) und installiert
 * fehlende nur auf geprüften Wegen:
 *  - Systempakete über apt (Paketsignaturen der Distribution) – nur mit passwortlosem sudo (z. B. GitHub-Runner),
 *  - Downloads nur zusammen mit der Prüfsummen-Datei derselben Veröffentlichung (SHA-256/512) – sonst verworfen,
 *  - Python-Pakete nur mit fest hinterlegtem Hash (pip --require-hashes).
 * Nichts wird ohne Prüfung ausgeführt. Ist Installation nicht möglich, steht im Ergebnis genau, was fehlt und wie.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runProcess, which } from './sandbox';

export type DepName = 'ffmpeg' | 'godot' | 'dotnet' | 'pypdf' | 'poppler' | 'tesseract' | 'sqlite' | 'psql' | 'mysql';
export interface DepStatus { name: DepName; path: string | null; version: string | null; source: 'system' | 'cache' | 'installed' | null; details: string[]; missing: string | null; license: string | null }

export const GODOT_VERSION = process.env.AGENTIX_GODOT_VERSION ?? '4.4.1-stable';
const PYPDF = { spec: 'pypdf==4.3.1', sha256: '64b31da97eda0771ef22edb1bfecd5deee4b72c3d1736b7df2689805076d6418' };
const LICENSES: Partial<Record<DepName, string>> = { ffmpeg: 'LGPL/GPL (je nach Build) – nur zur Laufzeit geladen, nicht weitergegeben', godot: 'MIT', dotnet: 'MIT', pypdf: 'BSD-3-Clause', poppler: 'GPL-2.0', tesseract: 'Apache-2.0' };

const run = (command: string, args: string[], timeoutMs = 20_000) => runProcess(command, args, { cwd: os.tmpdir(), timeoutMs, keepEnv: true }).catch(() => ({ exitCode: 1, stdout: '', stderr: '' } as Awaited<ReturnType<typeof runProcess>>));
const firstLine = (text: string) => text.split('\n').map((line) => line.trim()).find(Boolean)?.slice(0, 120) ?? null;
const canSudo = async () => process.platform === 'linux' && (await run('sudo', ['-n', 'true'], 5000)).exitCode === 0;

async function apt(packages: string[], log: (line: string) => void): Promise<boolean> {
  if (!(await canSudo())) return false;
  log(`Installiere Systempakete (signiert): ${packages.join(', ')}`);
  await run('sudo', ['apt-get', 'update', '-qq'], 240_000);
  const result = await run('sudo', ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', '-qq', '--no-install-recommends', ...packages], 600_000);
  return result.exitCode === 0;
}

async function download(url: string, target: string, algorithm: 'sha256' | 'sha512'): Promise<string> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Download fehlgeschlagen (HTTP ${response.status}): ${url}`);
  const hash = createHash(algorithm); const handle = await fs.open(target, 'w');
  const reader = response.body.getReader();
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; hash.update(value); await handle.write(value); } } finally { await handle.close(); }
  return hash.digest('hex');
}

/** Prüfsumme aus einer „<hash>  <datei>“-Liste der gleichen Veröffentlichung. */
export function checksumFor(list: string, file: string): string | null {
  for (const line of list.split('\n')) { const [hash, name] = line.trim().split(/\s+\*?/); if (name && path.basename(name) === file && /^[a-f0-9]{64,128}$/i.test(hash)) return hash.toLowerCase(); }
  return null;
}

async function verifiedDownload(url: string, sumsUrl: string, dir: string, algorithm: 'sha256' | 'sha512', log: (line: string) => void): Promise<string> {
  const file = path.basename(new URL(url).pathname);
  const sums = await fetch(sumsUrl, { redirect: 'follow' }).then((res) => (res.ok ? res.text() : ''), () => '');
  const expected = checksumFor(sums, file);
  if (!expected) throw new Error(`Keine Prüfsumme für ${file} in ${sumsUrl} – Download abgelehnt.`);
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, file);
  log(`Lade ${file} (Prüfsumme ${algorithm.toUpperCase()} wird verifiziert) …`);
  const actual = await download(url, target, algorithm);
  if (actual !== expected) { await fs.rm(target, { force: true }); throw new Error(`Prüfsumme von ${file} stimmt nicht – Download verworfen.`); }
  return target;
}

async function detect(name: DepName, cacheDir: string): Promise<DepStatus> {
  const base: DepStatus = { name, path: null, version: null, source: null, details: [], missing: null, license: LICENSES[name] ?? null };
  const sys = async (command: string, args: string[]) => { const found = await which(command); if (!found) return null; const result = await run(found, args); return { path: found, version: firstLine(result.stdout || result.stderr) }; };
  switch (name) {
    case 'ffmpeg': {
      const cached = path.join(cacheDir, 'ffmpeg', 'bin', 'ffmpeg');
      const hit = (await sys('ffmpeg', ['-version'])) ?? (await fs.access(cached).then(() => run(cached, ['-version']).then((r) => ({ path: cached, version: firstLine(r.stdout) })), () => null));
      if (!hit) return { ...base, missing: 'ffmpeg nicht gefunden' };
      const encoders = (await run(hit.path, ['-hide_banner', '-encoders'])).stdout;
      const codecs = ['libx264', 'libx265', 'libvpx-vp9', 'aac', 'libmp3lame', 'libopus'].filter((codec) => new RegExp(`\\s${codec}\\s`).test(encoders));
      return { ...base, ...hit, source: hit.path === cached ? 'cache' : 'system', details: [`Encoder: ${codecs.join(', ') || 'keine der üblichen gefunden'}`] };
    }
    case 'godot': {
      const envPath = process.env.GODOT_PATH ?? null;
      const cached = path.join(cacheDir, 'godot', GODOT_VERSION, `Godot_v${GODOT_VERSION}_linux.x86_64`);
      for (const candidate of [envPath, await which('godot'), await which('godot4'), cached].filter(Boolean) as string[]) {
        const ok = await fs.access(candidate).then(() => true, () => false);
        if (!ok) continue;
        const result = await run(candidate, ['--version', '--headless']);
        if (result.exitCode === 0) return { ...base, path: candidate, version: firstLine(result.stdout), source: candidate === cached ? 'cache' : 'system' };
      }
      return { ...base, missing: `Godot ${GODOT_VERSION} nicht gefunden` };
    }
    case 'dotnet': {
      const hit = await sys('dotnet', ['--version']);
      if (!hit) return { ...base, missing: '.NET SDK nicht gefunden' };
      const sdks = (await run(hit.path, ['--list-sdks'])).stdout.split('\n').map((line) => line.split(' ')[0]).filter(Boolean);
      return { ...base, ...hit, source: 'system', details: [`SDKs: ${sdks.join(', ') || 'keins (nur Runtime)'}`], missing: sdks.length ? null : 'Nur .NET-Runtime, kein SDK' };
    }
    case 'pypdf': {
      const result = await run('python3', ['-c', 'import pypdf; print(pypdf.__version__)']);
      return result.exitCode === 0 ? { ...base, path: 'python3 -m pypdf', version: firstLine(result.stdout), source: 'system' } : { ...base, missing: 'Python-Paket pypdf fehlt' };
    }
    case 'poppler': { const hit = await sys('pdftoppm', ['-v']); return hit ? { ...base, ...hit, source: 'system', details: ['pdftoppm, pdftotext'] } : { ...base, missing: 'poppler-utils (pdftoppm) fehlt' }; }
    case 'tesseract': { const hit = await sys('tesseract', ['--version']); if (!hit) return { ...base, missing: 'Tesseract (OCR) fehlt' }; const langs = (await run(hit.path, ['--list-langs'])).stdout.split('\n').slice(1).filter(Boolean); return { ...base, ...hit, source: 'system', details: [`Sprachen: ${langs.join(', ')}`] }; }
    case 'sqlite': { const result = await run('python3', ['-c', 'import sqlite3; print(sqlite3.sqlite_version)']); return result.exitCode === 0 ? { ...base, path: 'python3 sqlite3', version: firstLine(result.stdout), source: 'system' } : { ...base, missing: 'Python mit sqlite3 fehlt' }; }
    case 'psql': { const hit = await sys('psql', ['--version']); return hit ? { ...base, ...hit, source: 'system' } : { ...base, missing: 'PostgreSQL-Client (psql) fehlt' }; }
    case 'mysql': { const hit = await sys('mysql', ['--version']); return hit ? { ...base, ...hit, source: 'system' } : { ...base, missing: 'MySQL-Client fehlt' }; }
  }
}

/** Installationsweg je Abhängigkeit; null = nicht automatisch möglich (mit Anleitung). */
async function install(name: DepName, cacheDir: string, log: (line: string) => void): Promise<string | null> {
  const linux64 = process.platform === 'linux' && process.arch === 'x64';
  switch (name) {
    case 'ffmpeg': {
      if (await apt(['ffmpeg'], log)) return null;
      if (!linux64) return 'Automatische Installation nur auf Linux x64. Windows: winget install Gyan.FFmpeg · macOS: brew install ffmpeg.';
      const dir = path.join(cacheDir, 'ffmpeg');
      const release = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest';
      const archive = await verifiedDownload(`${release}/ffmpeg-master-latest-linux64-gpl.tar.xz`, `${release}/checksums.sha256`, dir, 'sha256', log);
      const extract = await run('tar', ['-xJf', archive, '-C', dir, '--strip-components=1'], 300_000);
      await fs.rm(archive, { force: true });
      if (extract.exitCode !== 0) throw new Error(`Entpacken fehlgeschlagen: ${extract.stderr.slice(0, 200)}`);
      return null;
    }
    case 'godot': {
      if (!linux64) return `Automatische Installation nur auf Linux x64; sonst GODOT_PATH auf die Godot-${GODOT_VERSION}-Programmdatei setzen.`;
      const dir = path.join(cacheDir, 'godot', GODOT_VERSION);
      const release = `https://github.com/godotengine/godot/releases/download/${GODOT_VERSION}`;
      const archive = await verifiedDownload(`${release}/Godot_v${GODOT_VERSION}_linux.x86_64.zip`, `${release}/SHA512-SUMS.txt`, dir, 'sha512', log);
      const unzip = await run('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', archive, dir], 120_000);
      await fs.rm(archive, { force: true });
      if (unzip.exitCode !== 0) throw new Error(`Entpacken fehlgeschlagen: ${unzip.stderr.slice(0, 200)}`);
      await fs.chmod(path.join(dir, `Godot_v${GODOT_VERSION}_linux.x86_64`), 0o755);
      return null;
    }
    case 'dotnet': return (await apt(['dotnet-sdk-8.0'], log)) ? null : '.NET SDK: auf GitHub-Runnern vorinstalliert; sonst Paket „dotnet-sdk-8.0“ (Ubuntu) bzw. https://dotnet.microsoft.com/download installieren.';
    case 'pypdf': {
      const req = path.join(cacheDir, 'pypdf-requirements.txt');
      await fs.mkdir(cacheDir, { recursive: true });
      await fs.writeFile(req, `${PYPDF.spec} --hash=sha256:${PYPDF.sha256}\n`);
      log(`Installiere ${PYPDF.spec} (Hash geprüft) …`);
      const result = await run('python3', ['-m', 'pip', 'install', '--user', '--require-hashes', '--no-deps', '-q', '-r', req], 180_000);
      if (result.exitCode !== 0) { const retry = await run('python3', ['-m', 'pip', 'install', '--user', '--break-system-packages', '--require-hashes', '--no-deps', '-q', '-r', req], 180_000); if (retry.exitCode !== 0) return `pip-Installation fehlgeschlagen: ${(retry.stderr || result.stderr).slice(0, 200)}`; }
      return null;
    }
    case 'poppler': return (await apt(['poppler-utils'], log)) ? null : 'poppler-utils (pdftoppm) nicht installierbar – Seitenvorschau nicht verfügbar.';
    case 'tesseract': return (await apt(['tesseract-ocr', 'tesseract-ocr-deu', 'tesseract-ocr-eng'], log)) ? null : 'Tesseract (OCR) nicht installierbar – gescannte PDFs ohne Texterkennung.';
    case 'psql': return (await apt(['postgresql-client'], log)) ? null : 'PostgreSQL-Client nicht installierbar.';
    case 'mysql': return (await apt(['default-mysql-client'], log)) ? null : 'MySQL-Client nicht installierbar.';
    case 'sqlite': return 'Python 3 mit sqlite3 wird benötigt.';
  }
}

const memo = new Map<DepName, Promise<DepStatus>>();
/** Erkennen und bei Bedarf installieren (einmal je Prozess). */
export function ensureDependency(name: DepName, cacheDir: string, log: (line: string) => void = () => undefined, allowInstall = process.env.AGENTIX_DEPS_INSTALL !== '0'): Promise<DepStatus> {
  if (!memo.has(name)) memo.set(name, (async () => {
    const found = await detect(name, cacheDir);
    if (!found.missing || !allowInstall) return found;
    const note = await install(name, cacheDir, log).catch((error: Error) => error.message);
    const after = await detect(name, cacheDir);
    return after.missing ? { ...after, missing: `${after.missing}${note ? ` – ${note}` : ''}` } : { ...after, source: after.source === 'cache' || after.source === 'system' ? 'installed' : after.source };
  })());
  return memo.get(name)!;
}

export async function checkDependencies(names: DepName[], cacheDir: string): Promise<DepStatus[]> { return Promise.all(names.map((name) => detect(name, cacheDir))); }

export function describeDeps(list: DepStatus[]): string {
  return list.map((dep) => `- ${dep.name}: ${dep.missing ? `FEHLT – ${dep.missing}` : `${dep.version ?? 'vorhanden'} (${dep.source === 'installed' ? 'gerade installiert' : dep.source === 'cache' ? 'Werkzeug-Cache' : 'System'})`}${dep.details.length ? ` · ${dep.details.join(' · ')}` : ''}${dep.license ? ` · Lizenz: ${dep.license}` : ''}`).join('\n');
}
