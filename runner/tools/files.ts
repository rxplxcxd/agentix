import { createTwoFilesPatch } from 'diff';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside } from '../sandbox';
import { num, ok, str, type ToolImplementation } from './context';

const IGNORED = new Set(['.git', 'node_modules', '.agentix-venv', '__pycache__', '.venv', 'dist', '.next', 'Intermediate', 'DerivedDataCache', 'Saved', 'Binaries']);
const MAX_READ = 400_000;

export function isProbablyText(buffer: Buffer) {
  const sample = buffer.subarray(0, 8000);
  if (sample.includes(0)) return false;
  let suspicious = 0;
  for (const byte of sample) if (byte < 7 || (byte > 13 && byte < 32)) suspicious += 1;
  return suspicious / Math.max(1, sample.length) < 0.05;
}

export function makeDiff(file: string, before: string, after: string) {
  return truncate(createTwoFilesPatch(`a/${file}`, `b/${file}`, before, after, '', '', { context: 3 }), 20_000);
}

export async function walk(root: string, dir: string, depth: number, limit: number, out: Array<{ path: string; type: 'file' | 'dir'; bytes: number }>) {
  if (out.length >= limit) return;
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= limit) return;
    if (IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      out.push({ path: relativeTo(root, full), type: 'dir', bytes: 0 });
      if (depth > 1) await walk(root, full, depth - 1, limit, out);
    } else if (entry.isFile()) {
      const stat = await fs.stat(full).catch(() => null);
      out.push({ path: relativeTo(root, full), type: 'file', bytes: stat?.size ?? 0 });
    }
  }
}

async function readText(absolute: string) {
  const buffer = await fs.readFile(absolute);
  if (!isProbablyText(buffer)) throw new Error('Binärdatei – mit file_info prüfen oder als Ergebnis veröffentlichen.');
  return buffer.toString('utf8');
}

export const fileTools: ToolImplementation[] = [
  {
    name: 'list_files', permission: 'read', available: () => null,
    async run(args, ctx) {
      const target = await resolveInside(ctx.workspace, str(args, 'path', { optional: true }) || '.', { mustExist: true });
      const out: Array<{ path: string; type: 'file' | 'dir'; bytes: number }> = [];
      await walk(ctx.workspace, target, num(args, 'depth', 2, 1, 6), 800, out);
      ctx.fileEvent('check', relativeTo(ctx.workspace, target), { title: `Ordner durchsucht: ${relativeTo(ctx.workspace, target)}` });
      return ok(out.map((entry) => `${entry.type === 'dir' ? 'd' : 'f'} ${entry.path}${entry.type === 'file' ? ` (${entry.bytes} B)` : ''}`).join('\n') + (out.length >= 800 ? '\n… (gekürzt)' : ''), { entries: out.length });
    },
  },
  {
    name: 'read_file', permission: 'read', available: () => null,
    async run(args, ctx) {
      const relative = str(args, 'path');
      const absolute = await resolveInside(ctx.workspace, relative, { mustExist: true });
      const text = await readText(absolute);
      const lines = text.split('\n');
      const start = num(args, 'startLine', 1, 1, lines.length || 1);
      const end = num(args, 'endLine', Math.min(lines.length, start + 1999), start, lines.length || 1);
      const slice = lines.slice(start - 1, end).map((line, index) => `${String(start + index).padStart(5)}  ${line}`).join('\n');
      ctx.fileEvent('read', relativeTo(ctx.workspace, absolute), { bytes: Buffer.byteLength(text) });
      return ok(truncate(slice, MAX_READ) + (end < lines.length ? `\n… ${lines.length - end} weitere Zeilen (startLine/endLine verwenden)` : ''), { lines: lines.length });
    },
  },
  {
    name: 'write_file', permission: 'write', available: () => null,
    async run(args, ctx) {
      const relative = str(args, 'path');
      const content = str(args, 'content', { optional: true });
      const absolute = await resolveInside(ctx.workspace, relative);
      const rel = relativeTo(ctx.workspace, absolute);
      ctx.assertWritable(rel);
      const before = await fs.readFile(absolute, 'utf8').catch(() => null);
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      await fs.writeFile(absolute, content, 'utf8');
      ctx.fileEvent(before === null ? 'create' : 'modify', rel, { bytes: Buffer.byteLength(content), diff: makeDiff(rel, before ?? '', content) });
      return ok(`${before === null ? 'Erstellt' : 'Geschrieben'}: ${rel} (${Buffer.byteLength(content)} Bytes)`);
    },
  },
  {
    name: 'edit_file', permission: 'write', available: () => null,
    async run(args, ctx) {
      const relative = str(args, 'path');
      const oldText = str(args, 'oldText');
      const newText = str(args, 'newText', { optional: true });
      const absolute = await resolveInside(ctx.workspace, relative, { mustExist: true });
      const rel = relativeTo(ctx.workspace, absolute);
      ctx.assertWritable(rel);
      const before = await readText(absolute);
      const count = before.split(oldText).length - 1;
      if (count === 0) throw new Error('oldText kommt in der Datei nicht vor. Datei zuerst mit read_file lesen.');
      if (count > 1) throw new Error(`oldText kommt ${count}× vor – mehr Kontext angeben, damit die Stelle eindeutig ist.`);
      const after = before.replace(oldText, () => newText);
      await fs.writeFile(absolute, after, 'utf8');
      ctx.fileEvent('modify', rel, { bytes: Buffer.byteLength(after), diff: makeDiff(rel, before, after) });
      return ok(`Geändert: ${rel}`);
    },
  },
  {
    name: 'move_file', permission: 'write', available: () => null,
    async run(args, ctx) {
      const from = await resolveInside(ctx.workspace, str(args, 'from'), { mustExist: true });
      const to = await resolveInside(ctx.workspace, str(args, 'to'));
      ctx.assertWritable(relativeTo(ctx.workspace, from)); ctx.assertWritable(relativeTo(ctx.workspace, to));
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
      ctx.fileEvent('move', relativeTo(ctx.workspace, to), { title: `Verschoben: ${relativeTo(ctx.workspace, from)} → ${relativeTo(ctx.workspace, to)}` });
      return ok(`Verschoben nach ${relativeTo(ctx.workspace, to)}`);
    },
  },
  {
    name: 'copy_file', permission: 'write', available: () => null,
    async run(args, ctx) {
      const from = await resolveInside(ctx.workspace, str(args, 'from'), { mustExist: true });
      const to = await resolveInside(ctx.workspace, str(args, 'to'));
      ctx.assertWritable(relativeTo(ctx.workspace, to));
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.cp(from, to, { recursive: true, errorOnExist: false });
      ctx.fileEvent('copy', relativeTo(ctx.workspace, to), { title: `Kopiert: ${relativeTo(ctx.workspace, from)} → ${relativeTo(ctx.workspace, to)}` });
      return ok(`Kopiert nach ${relativeTo(ctx.workspace, to)}`);
    },
  },
  {
    name: 'delete_file', permission: 'write', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const rel = relativeTo(ctx.workspace, absolute);
      if (rel === '.') throw new Error('Der Arbeitsbereich selbst kann nicht gelöscht werden.');
      ctx.assertWritable(rel);
      const before = await fs.readFile(absolute, 'utf8').catch(() => null);
      await fs.rm(absolute, { recursive: true });
      ctx.fileEvent('delete', rel, { diff: before != null && isProbablyText(Buffer.from(before)) ? makeDiff(rel, before, '') : undefined });
      return ok(`Gelöscht: ${rel}`);
    },
  },
  {
    name: 'search_files', permission: 'read', available: () => null,
    async run(args, ctx) {
      const pattern = str(args, 'pattern', { max: 500 });
      let regex: RegExp;
      try { regex = new RegExp(pattern, 'i'); } catch { throw new Error('Ungültiger regulärer Ausdruck.'); }
      const start = await resolveInside(ctx.workspace, str(args, 'path', { optional: true }) || '.', { mustExist: true });
      const glob = str(args, 'glob', { optional: true });
      const files: Array<{ path: string; type: 'file' | 'dir'; bytes: number }> = [];
      await walk(ctx.workspace, start, 12, 20_000, files);
      const matches: string[] = [];
      for (const file of files) {
        if (file.type !== 'file' || file.bytes > 2_000_000 || (glob && !file.path.endsWith(glob.replace(/^\*/, '')))) continue;
        const buffer = await fs.readFile(path.join(ctx.workspace, file.path)).catch(() => null);
        if (!buffer || !isProbablyText(buffer)) continue;
        const lines = buffer.toString('utf8').split('\n');
        lines.forEach((line, index) => { if (matches.length < 300 && regex.test(line)) matches.push(`${file.path}:${index + 1}: ${line.trim().slice(0, 200)}`); });
        if (matches.length >= 300) break;
      }
      ctx.fileEvent('check', relativeTo(ctx.workspace, start), { title: `Gesucht: /${pattern}/ (${matches.length} Treffer)` });
      return ok(matches.join('\n') || 'Keine Treffer.', { matches: matches.length });
    },
  },
  {
    name: 'file_info', permission: 'read', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const stat = await fs.stat(absolute);
      const info: Record<string, unknown> = { path: relativeTo(ctx.workspace, absolute), type: stat.isDirectory() ? 'Ordner' : 'Datei', bytes: stat.size, modified: stat.mtime.toISOString() };
      if (stat.isFile() && stat.size < 500_000_000) {
        const hash = createHash('sha256');
        const handle = await fs.open(absolute);
        for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
        info.sha256 = hash.digest('hex');
        const head = Buffer.alloc(16); const fd = await fs.open(absolute); await fd.read(head, 0, 16, 0); await fd.close();
        info.text = isProbablyText(head);
      }
      ctx.fileEvent('check', String(info.path));
      return ok(JSON.stringify(info, null, 2), info);
    },
  },
  {
    name: 'diff_files', permission: 'read', available: () => null,
    async run(args, ctx) {
      const a = await resolveInside(ctx.workspace, str(args, 'a'), { mustExist: true });
      const b = await resolveInside(ctx.workspace, str(args, 'b'), { mustExist: true });
      const [left, right] = await Promise.all([fs.readFile(a, 'utf8'), fs.readFile(b, 'utf8')]);
      if (left === right) return ok('Die Dateien sind identisch.');
      const patch = createTwoFilesPatch(relativeTo(ctx.workspace, a), relativeTo(ctx.workspace, b), left, right, '', '', { context: num(args, 'context', 3, 0, 20) });
      return ok(truncate(patch, 60_000), { diff: truncate(patch, 20_000) });
    },
  },
];
