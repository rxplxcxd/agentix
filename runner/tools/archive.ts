import { unzipSync, zipSync, type Zippable } from 'fflate';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip, gunzipSync } from 'node:zlib';
import { createReadStream, createWriteStream } from 'node:fs';
import * as tar from 'tar';
import { relativeTo, resolveInside } from '../sandbox';
import { ok, str, strList, type ToolImplementation } from './context';

export const ARCHIVE_LIMITS = { maxEntries: 50_000, maxTotalBytes: 4 * 1024 ** 3, maxRatio: 200 };

type Kind = 'zip' | 'tar' | 'tgz' | 'gz';
export function archiveKind(file: string): Kind {
  const lower = file.toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'tgz';
  if (lower.endsWith('.tar')) return 'tar';
  if (lower.endsWith('.gz')) return 'gz';
  throw new Error('Unterstützte Formate: .zip, .tar, .tar.gz/.tgz, .gz');
}

/** Zip-Slip-Schutz: Eintrag muss relativ sein und innerhalb des Ziels bleiben. */
export function safeEntryPath(destination: string, entry: string) {
  const normalized = entry.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized) || normalized.split('/').includes('..')) throw new Error(`Unsicherer Archivpfad abgelehnt: ${entry}`);
  const target = path.resolve(destination, normalized);
  if (target !== destination && !target.startsWith(destination + path.sep)) throw new Error(`Archivpfad verlässt das Ziel: ${entry}`);
  return target;
}

async function collect(root: string, absolute: string, out: Zippable) {
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const name of await fs.readdir(absolute)) if (name !== '.git' && name !== 'node_modules') await collect(root, path.join(absolute, name), out);
  } else out[relativeTo(root, absolute)] = new Uint8Array(await fs.readFile(absolute));
}

export async function listArchive(absolute: string): Promise<Array<{ name: string; bytes: number; compressed?: number }>> {
  const kind = archiveKind(absolute);
  if (kind === 'zip') {
    const entries: Array<{ name: string; bytes: number; compressed: number }> = [];
    unzipSync(new Uint8Array(await fs.readFile(absolute)), { filter: (file) => { entries.push({ name: file.name, bytes: file.originalSize, compressed: file.size }); return false; } });
    return entries;
  }
  if (kind === 'gz') return [{ name: path.basename(absolute).replace(/\.gz$/i, ''), bytes: gunzipSync(await fs.readFile(absolute)).length }];
  const entries: Array<{ name: string; bytes: number }> = [];
  await tar.t({ file: absolute, onReadEntry: (entry) => { entries.push({ name: entry.path, bytes: entry.size ?? 0 }); } });
  return entries;
}

export async function extractArchive(absolute: string, destination: string, only: string[] = []) {
  const kind = archiveKind(absolute);
  await fs.mkdir(destination, { recursive: true });
  const realDestination = await fs.realpath(destination);
  const written: string[] = [];
  let total = 0;
  const archiveBytes = (await fs.stat(absolute)).size;
  const check = (name: string, bytes: number) => {
    safeEntryPath(realDestination, name);
    total += bytes;
    if (written.length > ARCHIVE_LIMITS.maxEntries) throw new Error('Zu viele Einträge im Archiv.');
    if (total > ARCHIVE_LIMITS.maxTotalBytes) throw new Error('Entpackte Größe überschreitet das Limit (4 GB).');
    if (archiveBytes > 0 && total / archiveBytes > ARCHIVE_LIMITS.maxRatio && total > 100 * 1024 ** 2) throw new Error('Verdächtiges Kompressionsverhältnis (Zip-Bombe) – abgebrochen.');
  };
  if (kind === 'zip') {
    const files = unzipSync(new Uint8Array(await fs.readFile(absolute)), {
      filter: (file) => { if (only.length && !only.includes(file.name)) return false; check(file.name, file.originalSize); return true; },
    });
    for (const [name, data] of Object.entries(files)) {
      const target = safeEntryPath(realDestination, name);
      if (name.endsWith('/')) { await fs.mkdir(target, { recursive: true }); continue; }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, data);
      written.push(relativeTo(realDestination, target));
    }
  } else if (kind === 'gz') {
    const target = safeEntryPath(realDestination, path.basename(absolute).replace(/\.gz$/i, ''));
    await pipeline(createReadStream(absolute), createGunzip(), createWriteStream(target));
    written.push(relativeTo(realDestination, target));
  } else {
    await tar.x({
      file: absolute, cwd: realDestination, strict: true, preservePaths: false,
      filter: (entryPath, entry) => {
        if (only.length && !only.includes(entryPath)) return false;
        const type = (entry as tar.ReadEntry).type;
        if (type === 'SymbolicLink' || type === 'Link') return false; // keine Links aus fremden Archiven
        check(entryPath, (entry as tar.ReadEntry).size ?? 0);
        if (type === 'File') written.push(entryPath);
        return true;
      },
    });
  }
  return written;
}

export const archiveTools: ToolImplementation[] = [
  {
    name: 'archive_create', permission: 'write', available: () => null,
    async run(args, ctx) {
      const outputRel = str(args, 'output');
      const output = await resolveInside(ctx.workspace, outputRel);
      ctx.assertWritable(relativeTo(ctx.workspace, output));
      const sources = await Promise.all(strList(args, 'paths').map((item) => resolveInside(ctx.workspace, item, { mustExist: true })));
      if (!sources.length) throw new Error('Mindestens ein Quellpfad ist nötig.');
      const kind = archiveKind(output);
      await fs.mkdir(path.dirname(output), { recursive: true });
      if (kind === 'zip') {
        const files: Zippable = {};
        for (const source of sources) await collect(ctx.workspace, source, files);
        await fs.writeFile(output, zipSync(files, { level: 6 }));
      } else if (kind === 'gz') {
        if (sources.length !== 1) throw new Error('.gz komprimiert genau eine Datei.');
        await pipeline(createReadStream(sources[0]), createGzip(), createWriteStream(output));
      } else {
        await tar.c({ file: output, cwd: ctx.workspace, gzip: kind === 'tgz', portable: true, filter: (item) => !item.includes('/.git/') && !item.includes('node_modules') }, sources.map((source) => relativeTo(ctx.workspace, source)));
      }
      const bytes = (await fs.stat(output)).size;
      ctx.fileEvent('create', relativeTo(ctx.workspace, output), { bytes, title: `Archiv erstellt: ${relativeTo(ctx.workspace, output)}` });
      return ok(`Archiv erstellt: ${relativeTo(ctx.workspace, output)} (${bytes} Bytes)`, { bytes });
    },
  },
  {
    name: 'archive_list', permission: 'read', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const entries = await listArchive(absolute);
      ctx.fileEvent('read', relativeTo(ctx.workspace, absolute), { title: `Archiv geöffnet: ${relativeTo(ctx.workspace, absolute)} (${entries.length} Einträge)` });
      return ok(entries.slice(0, 1000).map((entry) => `${entry.name} (${entry.bytes} B)`).join('\n') + (entries.length > 1000 ? `\n… ${entries.length - 1000} weitere` : ''), { entries: entries.length });
    },
  },
  {
    name: 'archive_extract', permission: 'write', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const destination = await resolveInside(ctx.workspace, str(args, 'destination'));
      ctx.assertWritable(relativeTo(ctx.workspace, destination));
      const written = await extractArchive(absolute, destination, strList(args, 'entries'));
      const base = relativeTo(ctx.workspace, destination);
      for (const file of written.slice(0, 50)) ctx.fileEvent('extract', path.posix.join(base, file));
      if (written.length > 50) ctx.fileEvent('extract', base, { title: `${written.length - 50} weitere Dateien extrahiert` });
      return ok(`${written.length} Dateien nach ${base} extrahiert.\n${written.slice(0, 200).join('\n')}`, { files: written.length });
    },
  },
  {
    name: 'archive_verify', permission: 'read', available: () => null,
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'), { mustExist: true });
      const kind = archiveKind(absolute);
      let entries = 0;
      try {
        if (kind === 'zip') entries = Object.keys(unzipSync(new Uint8Array(await fs.readFile(absolute)))).length; // prüft CRC32 jedes Eintrags
        else if (kind === 'gz') { gunzipSync(await fs.readFile(absolute)); entries = 1; }
        else { await tar.t({ file: absolute, strict: true, onReadEntry: () => { entries += 1; } }); }
      } catch (error) {
        ctx.fileEvent('check', relativeTo(ctx.workspace, absolute), { title: `Archiv beschädigt: ${(error as Error).message}` });
        return { content: `Archiv ist beschädigt: ${(error as Error).message}`, isError: true };
      }
      ctx.fileEvent('check', relativeTo(ctx.workspace, absolute), { title: `Archiv geprüft: ${entries} Einträge in Ordnung` });
      return ok(`Archiv in Ordnung (${entries} Einträge, Prüfsummen verifiziert).`, { entries });
    },
  },
];
