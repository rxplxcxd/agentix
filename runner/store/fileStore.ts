import fs from 'node:fs/promises';
import path from 'node:path';
import { applyFieldPaths, PreconditionFailed, type DocStore, type QueryOptions, type StoredDoc, type Transaction, type Write } from './docstore';

/**
 * Dateibasierter Dokumentspeicher für den optionalen lokalen Betrieb und Tests.
 * Ein Dokument = eine JSON-Datei; Schreibvorgänge atomar per rename; prozessübergreifende Sperre per mkdir.
 */
export class FileStore implements DocStore {
  readonly kind = 'file' as const;
  counters = { reads: 0, writes: 0 };
  constructor(private root: string) {}

  private file(docPath: string) {
    const segments = docPath.split('/');
    if (segments.length % 2 !== 0 || segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) throw new Error(`Ungültiger Dokumentpfad: ${docPath}`);
    return path.join(this.root, ...segments.slice(0, -1), `${encodeURIComponent(segments.at(-1)!)}.json`);
  }

  private async read<T>(docPath: string): Promise<StoredDoc<T> | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file(docPath), 'utf8'));
      return { id: docPath.split('/').at(-1)!, path: docPath, data: raw.data, updateTime: raw.updateTime };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async get<T>(docPath: string) { this.counters.reads += 1; return this.read<T>(docPath); }

  private async lock<T>(fn: () => Promise<T>): Promise<T> {
    const lockDir = path.join(this.root, '.lock');
    await fs.mkdir(this.root, { recursive: true });
    for (let attempt = 0; ; attempt += 1) {
      try { await fs.mkdir(lockDir); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Verwaiste Sperren (abgestürzter Prozess) nach 10 s aufheben.
        const stat = await fs.stat(lockDir).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > 10_000) await fs.rm(lockDir, { recursive: true, force: true });
        if (attempt > 2000) throw new Error('Dateispeicher ist gesperrt.');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    try { return await fn(); } finally { await fs.rm(lockDir, { recursive: true, force: true }); }
  }

  private nextTime(previous: string | null) {
    const now = Date.now() * 1000;
    const prev = previous ? Date.parse(previous) * 1000 + Number(previous.match(/\.(\d{3})(\d{3})Z$/)?.[2] ?? 0) : 0;
    const micro = Math.max(now, prev + 1);
    const iso = new Date(Math.floor(micro / 1000)).toISOString().replace('Z', '');
    return `${iso}${String(micro % 1000).padStart(3, '0')}Z`;
  }

  private async applyWrites(writes: Write[]) {
    const pending = new Map<string, StoredDoc | null>();
    const current = async (docPath: string) => (pending.has(docPath) ? pending.get(docPath)! : await this.read(docPath));
    for (const write of writes) {
      const existing = await current(write.path);
      if (write.precondition) {
        if ('exists' in write.precondition && Boolean(existing) !== write.precondition.exists) throw new PreconditionFailed(`${write.path}: exists=${Boolean(existing)}`);
        if ('updateTime' in write.precondition && existing?.updateTime !== write.precondition.updateTime) throw new PreconditionFailed(`${write.path}: updateTime`);
      }
      const updateTime = this.nextTime(existing?.updateTime ?? null);
      if (write.type === 'delete') pending.set(write.path, null);
      else if (write.type === 'set') pending.set(write.path, { id: write.path.split('/').at(-1)!, path: write.path, data: structuredClone(write.data), updateTime });
      else pending.set(write.path, { id: write.path.split("/").at(-1)!, path: write.path, data: applyFieldPaths((existing?.data ?? {}) as Record<string, unknown>, write.data, write.increments), updateTime });
    }
    for (const [docPath, doc] of pending) {
      const file = this.file(docPath);
      if (!doc) { await fs.rm(file, { force: true }); continue; }
      await fs.mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      await fs.writeFile(temp, JSON.stringify({ data: doc.data, updateTime: doc.updateTime }));
      await fs.rename(temp, file);
    }
    this.counters.writes += writes.length;
  }

  async commit(writes: Write[]) { await this.lock(() => this.applyWrites(writes)); }

  async query<T>(collectionPath: string, options: QueryOptions = {}): Promise<Array<StoredDoc<T>>> {
    const dir = path.join(this.root, ...collectionPath.split('/'));
    let names: string[] = [];
    try { names = (await fs.readdir(dir)).filter((name) => name.endsWith('.json')); } catch { return []; }
    const docs = (await Promise.all(names.map((name) => this.read<T>(`${collectionPath}/${decodeURIComponent(name.slice(0, -5))}`)))).filter((doc): doc is StoredDoc<T> => Boolean(doc));
    const field = (doc: StoredDoc<T>, fieldPath: string) => fieldPath.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), doc.data);
    let result = docs.filter((doc) => (options.where ?? []).every(([fieldPath, op, value]) => {
      const actual = field(doc, fieldPath) as any;
      switch (op) {
        case '==': return actual === value;
        case '<': return actual < (value as any);
        case '<=': return actual <= (value as any);
        case '>': return actual > (value as any);
        case '>=': return actual >= (value as any);
        case 'in': return (value as unknown[]).includes(actual);
        case 'array-contains': return Array.isArray(actual) && actual.includes(value);
        default: return false;
      }
    }));
    for (const [fieldPath, direction] of [...(options.orderBy ?? [])].reverse()) {
      result = result.sort((a, b) => { const x = field(a, fieldPath) as any; const y = field(b, fieldPath) as any; const cmp = x < y ? -1 : x > y ? 1 : 0; return direction === 'desc' ? -cmp : cmp; });
    }
    this.counters.reads += Math.max(1, result.length);
    return options.limit ? result.slice(0, options.limit) : result;
  }

  async runTransaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.lock(async () => {
      const writes: Write[] = [];
      const tx: Transaction = {
        get: (docPath) => this.read(docPath),
        set: (docPath, data) => { writes.push({ type: 'set', path: docPath, data }); },
        update: (docPath, data) => { writes.push({ type: 'update', path: docPath, data }); },
        delete: (docPath) => { writes.push({ type: 'delete', path: docPath }); },
      };
      const result = await fn(tx);
      await this.applyWrites(writes);
      return result;
    });
  }
}
