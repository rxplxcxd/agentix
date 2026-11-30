import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside } from '../sandbox';
import { num, ok, str, strList, type ToolContext, type ToolImplementation } from './context';
import { walk } from './files';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const DOC_EXT = new Set(['.pdf', '.html', '.md', '.csv']);

/** Schnappschuss der Dateien (Pfad → Größe+mtime) zur Erkennung neu erzeugter Ergebnisse. */
export async function snapshotFiles(root: string) {
  const files: Array<{ path: string; type: 'file' | 'dir'; bytes: number }> = [];
  await walk(root, root, 8, 20_000, files);
  const map = new Map<string, string>();
  for (const file of files) {
    if (file.type !== 'file') continue;
    const stat = await fs.stat(path.join(root, file.path)).catch(() => null);
    if (stat) map.set(file.path, `${stat.size}:${stat.mtimeMs}`);
  }
  return map;
}

export async function reportProducedFiles(ctx: ToolContext, before: Map<string, string>, toolName: string) {
  const after = await snapshotFiles(ctx.workspace);
  const produced: string[] = [];
  for (const [file, signature] of after) {
    if (before.get(file) === signature) continue;
    produced.push(file);
    ctx.fileEvent(before.has(file) ? 'modify' : 'create', file, { title: `${before.has(file) ? 'Geändert' : 'Erzeugt'} durch ${toolName}: ${file}` });
    const ext = path.extname(file).toLowerCase();
    if ((IMAGE_EXT.has(ext) || DOC_EXT.has(ext)) && produced.length <= 12) {
      await ctx.publishArtifact({ absolutePath: path.join(ctx.workspace, file), title: path.basename(file), description: `Erzeugt durch ${toolName}` }).catch(() => undefined);
    }
  }
  for (const file of before.keys()) if (!after.has(file)) { produced.push(file); ctx.fileEvent('delete', file, { title: `Gelöscht durch ${toolName}: ${file}` }); }
  return produced;
}

function formatResult(result: import('../sandbox').ProcessResult) {
  const status = result.timedOut ? `Zeitüberschreitung nach ${Math.round(result.durationMs / 1000)} s` : `Exit-Code ${result.exitCode}${result.signal ? ` (Signal ${result.signal})` : ''}`;
  return `${status} · ${Math.round(result.durationMs)} ms${result.truncated ? ' · Ausgabe gekürzt' : ''}\n--- stdout ---\n${truncate(result.stdout, 30_000)}\n--- stderr ---\n${truncate(result.stderr, 15_000)}`;
}

async function ensureVenv(ctx: ToolContext) {
  const venv = path.join(ctx.cacheDir, 'python-venv');
  const python = path.join(venv, 'bin', 'python');
  try { await fs.access(python); } catch {
    const result = await ctx.runAs('python3', ['-m', 'venv', venv], { cwd: ctx.cacheDir, timeoutMs: 120_000 });
    if (result.exitCode !== 0) throw new Error(`Virtuelle Python-Umgebung konnte nicht erstellt werden: ${result.stderr.slice(0, 500)}`);
  }
  return python;
}

const privateAddresses = new net.BlockList();
for (const [subnet, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) privateAddresses.addSubnet(subnet, prefix, 'ipv4');
for (const [subnet, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) privateAddresses.addSubnet(subnet, prefix, 'ipv6');

/** SSRF-Schutz: nur öffentliche HTTP(S)-Ziele. */
export async function assertPublicUrl(raw: string, allowHttp = false) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Ungültige URL.'); }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) throw new Error('Nur HTTPS-URLs sind erlaubt.');
  if (url.username || url.password) throw new Error('Zugangsdaten in URLs sind nicht erlaubt.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (process.env.AGENTIX_ALLOW_PRIVATE_FETCH === '1') return url;
  const addresses = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address, family }) => privateAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6'))) throw new Error('Ziel liegt in einem privaten oder reservierten Netz und wurde blockiert.');
  return url;
}

export const codeTools: ToolImplementation[] = [
  {
    name: 'run_command', permission: 'execute', available: () => null,
    async run(args, ctx) {
      const command = str(args, 'command', { max: 200 });
      const argv = strList(args, 'args');
      const cwd = await resolveInside(ctx.workspace, str(args, 'cwd', { optional: true }) || '.', { mustExist: true });
      if (['sudo', 'su', 'doas'].includes(path.basename(command))) throw new Error('Rechteerhöhung ist für Agentenbefehle gesperrt.');
      const before = await snapshotFiles(ctx.workspace);
      const result = await ctx.runAs(command, argv, { cwd, timeoutMs: num(args, 'timeoutSec', 600, 1, 1800) * 1000 });
      const produced = await reportProducedFiles(ctx, before, `${command}`);
      return { content: formatResult(result) + (produced.length ? `\n--- Dateiänderungen ---\n${produced.slice(0, 50).join('\n')}` : ''), data: { exitCode: result.exitCode, durationMs: result.durationMs, produced: produced.length }, isError: result.exitCode !== 0 };
    },
  },
  {
    name: 'run_python', permission: 'execute', available: (caps) => (caps.python ? null : 'python3 nicht installiert'),
    async run(args, ctx) {
      const code = str(args, 'code');
      const python = await ensureVenv(ctx);
      const packages = strList(args, 'packages');
      if (packages.some((item) => !/^[A-Za-z0-9_.\-[\],=<>~!]+$/.test(item))) throw new Error('Ungültiger Paketname.');
      let installLog = '';
      if (packages.length) {
        const install = await ctx.runAs(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', ...packages], { cwd: ctx.cacheDir, timeoutMs: 600_000 });
        installLog = `pip install ${packages.join(' ')}: Exit ${install.exitCode}\n${truncate(install.stderr, 3000)}\n`;
        if (install.exitCode !== 0) return { content: installLog, isError: true };
      }
      const saveAs = str(args, 'saveAs', { optional: true });
      let scriptPath: string;
      if (saveAs) {
        scriptPath = await resolveInside(ctx.workspace, saveAs);
        ctx.assertWritable(relativeTo(ctx.workspace, scriptPath));
        const existed = await fs.access(scriptPath).then(() => true, () => false);
        await fs.mkdir(path.dirname(scriptPath), { recursive: true });
        await fs.writeFile(scriptPath, code);
        ctx.fileEvent(existed ? 'modify' : 'create', relativeTo(ctx.workspace, scriptPath), { bytes: Buffer.byteLength(code) });
      } else {
        await fs.mkdir(path.join(ctx.cacheDir, 'scripts'), { recursive: true });
        scriptPath = path.join(ctx.cacheDir, 'scripts', `${createHash('sha1').update(ctx.callId).digest('hex').slice(0, 12)}.py`);
        await fs.writeFile(scriptPath, code);
        await fs.chmod(scriptPath, 0o644);
      }
      const before = await snapshotFiles(ctx.workspace);
      const result = await ctx.runAs(python, [scriptPath], { cwd: ctx.workspace, timeoutMs: num(args, 'timeoutSec', 300, 1, 1800) * 1000 });
      const produced = await reportProducedFiles(ctx, before, 'Python');
      return { content: installLog + formatResult(result) + (produced.length ? `\n--- erzeugte/geänderte Dateien ---\n${produced.join('\n')}` : ''), data: { exitCode: result.exitCode, durationMs: result.durationMs, produced }, isError: result.exitCode !== 0 };
    },
  },
  {
    name: 'run_node', permission: 'execute', available: (caps) => (caps.node ? null : 'Node.js nicht verfügbar'),
    async run(args, ctx) {
      const code = str(args, 'code');
      await fs.mkdir(path.join(ctx.cacheDir, 'scripts'), { recursive: true });
      const file = path.join(ctx.cacheDir, 'scripts', `${createHash('sha1').update(ctx.callId).digest('hex').slice(0, 12)}.mjs`);
      await fs.writeFile(file, code);
      await fs.chmod(file, 0o644);
      const before = await snapshotFiles(ctx.workspace);
      const result = await ctx.runAs(process.execPath, [file], { cwd: ctx.workspace, timeoutMs: num(args, 'timeoutSec', 300, 1, 1800) * 1000 });
      const produced = await reportProducedFiles(ctx, before, 'Node.js');
      return { content: formatResult(result), data: { exitCode: result.exitCode, produced }, isError: result.exitCode !== 0 };
    },
  },
  {
    name: 'download_file', permission: 'network', available: () => null,
    async run(args, ctx) {
      const url = await assertPublicUrl(str(args, 'url'));
      const target = await resolveInside(ctx.workspace, str(args, 'path'));
      const rel = relativeTo(ctx.workspace, target);
      ctx.assertWritable(rel);
      ctx.events.emit({ kind: 'file', agentId: ctx.agentId, taskId: ctx.taskId, tool: 'download_file', status: 'started', title: `Download gestartet: ${url.hostname}${url.pathname}`, callId: `${ctx.callId}:dl`, file: { op: 'download', path: rel } });
      const response = await fetch(url, { redirect: 'follow', signal: ctx.signal });
      if (!response.ok || !response.body) throw new Error(`Download fehlgeschlagen: HTTP ${response.status}`);
      await assertPublicUrl(response.url);
      const max = 2 * 1024 ** 3;
      const declared = Number(response.headers.get('content-length') ?? 0);
      if (declared > max) throw new Error('Datei ist größer als 2 GB.');
      await fs.mkdir(path.dirname(target), { recursive: true });
      const hash = createHash('sha256');
      const handle = await fs.open(`${target}.part`, 'w');
      let bytes = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > max) throw new Error('Download überschreitet 2 GB.');
          hash.update(value);
          await handle.write(value);
        }
      } finally { await handle.close(); }
      const digest = hash.digest('hex');
      const expected = str(args, 'sha256', { optional: true }).toLowerCase();
      if (expected && expected !== digest) { await fs.rm(`${target}.part`, { force: true }); throw new Error(`Prüfsumme stimmt nicht: erwartet ${expected}, erhalten ${digest}.`); }
      await fs.rename(`${target}.part`, target);
      ctx.events.emit({ kind: 'file', agentId: ctx.agentId, taskId: ctx.taskId, tool: 'download_file', status: 'ok', title: `Download abgeschlossen: ${rel}`, callId: `${ctx.callId}:dl`, file: { op: 'download', path: rel, bytes }, data: { sha256: digest, url: url.toString() } });
      return ok(`Heruntergeladen: ${rel} (${bytes} Bytes, SHA-256 ${digest}${expected ? ', Prüfsumme bestätigt' : ''})`, { bytes, sha256: digest });
    },
  },
];
