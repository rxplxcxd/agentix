/**
 * Datenebene der Web-App. Pfade sind relativ zu users/{uid}.
 * - FirestoreDB: Produktivbetrieb (und Emulator in Tests) mit Realtime-Listenern und Offline-Cache.
 * - LocalDB: ohne Anmeldung; IndexedDB + BroadcastChannel (nur Chat, Projekte, Einstellungen, Tresor).
 */
export type Where = [string, '==' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains', unknown];
export interface QueryOpts { where?: Where[]; orderBy?: [string, 'asc' | 'desc']; limit?: number }
export type Unsub = () => void;
export type DbWrite = { type: 'set'; path: string; data: Record<string, unknown> } | { type: 'update'; path: string; data: Record<string, unknown> } | { type: 'delete'; path: string };

export interface DocDB {
  readonly kind: 'firestore' | 'local';
  readonly uid: string;
  watchDoc<T>(path: string, cb: (data: T | null) => void, onError?: (error: Error) => void): Unsub;
  watchQuery<T>(collection: string, opts: QueryOpts, cb: (rows: T[]) => void, onError?: (error: Error) => void): Unsub;
  get<T>(path: string): Promise<T | null>;
  query<T>(collection: string, opts?: QueryOpts): Promise<T[]>;
  set(path: string, data: Record<string, unknown>): Promise<void>;
  /** Punkt-Notation für verschachtelte Felder (z. B. "control.pauseRequested"). */
  update(path: string, data: Record<string, unknown>): Promise<void>;
  delete(path: string): Promise<void>;
  batch(writes: DbWrite[]): Promise<void>;
  /** Upsert mit atomaren Zählern (Verbrauchsbuch). */
  increment(path: string, fields: Record<string, unknown>, increments: Record<string, number>): Promise<void>;
}

function applyPaths(target: Record<string, unknown>, data: Record<string, unknown>) {
  const result = structuredClone(target);
  for (const [path, value] of Object.entries(data)) {
    const segments = path.split('.');
    let node: Record<string, unknown> = result;
    for (const segment of segments.slice(0, -1)) { if (!node[segment] || typeof node[segment] !== 'object') node[segment] = {}; node = node[segment] as Record<string, unknown>; }
    if (value === undefined) delete node[segments.at(-1)!]; else node[segments.at(-1)!] = structuredClone(value);
  }
  return result;
}

function matches(row: Record<string, unknown>, opts: QueryOpts) {
  const field = (path: string) => path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), row);
  return (opts.where ?? []).every(([path, op, value]) => {
    const actual = field(path) as any;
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
  });
}
function sortLimit<T extends Record<string, unknown>>(rows: T[], opts: QueryOpts) {
  let result = rows;
  if (opts.orderBy) { const [path, dir] = opts.orderBy; result = [...rows].sort((a, b) => { const x = a[path] as any; const y = b[path] as any; const cmp = x < y ? -1 : x > y ? 1 : 0; return dir === 'desc' ? -cmp : cmp; }); }
  return opts.limit ? result.slice(0, opts.limit) : result;
}

export class LocalDB implements DocDB {
  readonly kind = 'local' as const;
  readonly uid = 'local';
  private dbPromise: Promise<IDBDatabase>;
  private channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('agentix-local') : null;
  private listeners = new Set<(path: string) => void>();

  constructor() {
    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('agentix-local', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('docs');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    this.channel?.addEventListener('message', (event) => this.listeners.forEach((listener) => listener(String(event.data))));
  }

  private async tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
    const db = await this.dbPromise;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('docs', mode);
      const request = fn(transaction.objectStore('docs'));
      transaction.oncomplete = () => resolve(request ? (request as IDBRequest<T>).result : (undefined as T));
      transaction.onerror = () => reject(transaction.error);
    });
  }
  private notify(path: string) { this.listeners.forEach((listener) => listener(path)); this.channel?.postMessage(path); }

  async get<T>(path: string) { return ((await this.tx<T | undefined>('readonly', (store) => store.get(path))) ?? null) as T | null; }
  async query<T>(collection: string, opts: QueryOpts = {}) {
    const prefix = `${collection}/`;
    const all = await this.tx<Array<Record<string, unknown>>>('readonly', (store) => store.getAll(IDBKeyRange.bound(prefix, `${prefix}￿`)));
    const keys = await this.tx<IDBValidKey[]>('readonly', (store) => store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`)));
    const direct = all.filter((_row, index) => !String(keys[index]).slice(prefix.length).includes('/'));
    return sortLimit(direct.filter((row) => matches(row, opts)), opts) as T[];
  }
  async set(path: string, data: Record<string, unknown>) { await this.tx('readwrite', (store) => { store.put(structuredClone(data), path); }); this.notify(path); }
  async update(path: string, data: Record<string, unknown>) {
    const existing = (await this.get<Record<string, unknown>>(path)) ?? {};
    await this.set(path, applyPaths(existing, data));
  }
  async delete(path: string) { await this.tx('readwrite', (store) => { store.delete(path); }); this.notify(path); }
  async increment(path: string, fields: Record<string, unknown>, increments: Record<string, number>) {
    const existing = (await this.get<Record<string, unknown>>(path)) ?? {};
    const next = applyPaths(existing, fields);
    for (const [key, amount] of Object.entries(increments)) {
      const segments = key.split('.'); let node: Record<string, unknown> = next;
      for (const segment of segments.slice(0, -1)) { if (!node[segment] || typeof node[segment] !== 'object') node[segment] = {}; node = node[segment] as Record<string, unknown>; }
      const last = segments.at(-1)!; node[last] = (typeof node[last] === 'number' ? (node[last] as number) : 0) + amount;
    }
    await this.set(path, next);
  }
  async batch(writes: DbWrite[]) { for (const write of writes) { if (write.type === 'set') await this.set(write.path, write.data); else if (write.type === 'update') await this.update(write.path, write.data); else await this.delete(write.path); } }
  watchDoc<T>(path: string, cb: (data: T | null) => void): Unsub {
    const load = () => void this.get<T>(path).then(cb);
    const listener = (changed: string) => { if (changed === path) load(); };
    this.listeners.add(listener); load();
    return () => this.listeners.delete(listener);
  }
  watchQuery<T>(collection: string, opts: QueryOpts, cb: (rows: T[]) => void): Unsub {
    const load = () => void this.query<T>(collection, opts).then(cb);
    const listener = (changed: string) => { if (changed.startsWith(`${collection}/`) && !changed.slice(collection.length + 1).includes('/')) load(); };
    this.listeners.add(listener); load();
    return () => this.listeners.delete(listener);
  }
}

/** Firestore-Variante; das SDK wird erst nach der Anmeldung geladen (kleineres Start-Bundle). */
export class FirestoreDB implements DocDB {
  readonly kind = 'firestore' as const;
  constructor(readonly uid: string, private fs: typeof import('firebase/firestore'), private db: import('firebase/firestore').Firestore) {}
  private ref(path: string) { return this.fs.doc(this.db, 'users', this.uid, ...path.split('/')); }
  private col(path: string) { return this.fs.collection(this.db, 'users', this.uid, ...path.split('/')); }
  private q(collection: string, opts: QueryOpts) {
    const constraints: import('firebase/firestore').QueryConstraint[] = [];
    for (const [field, op, value] of opts.where ?? []) constraints.push(this.fs.where(field, op, value));
    if (opts.orderBy) constraints.push(this.fs.orderBy(opts.orderBy[0], opts.orderBy[1]));
    if (opts.limit) constraints.push(this.fs.limit(opts.limit));
    return this.fs.query(this.col(collection), ...constraints);
  }
  watchDoc<T>(path: string, cb: (data: T | null) => void, onError?: (error: Error) => void): Unsub {
    return this.fs.onSnapshot(this.ref(path), (snap) => cb(snap.exists() ? (snap.data() as T) : null), (error) => onError?.(error));
  }
  watchQuery<T>(collection: string, opts: QueryOpts, cb: (rows: T[]) => void, onError?: (error: Error) => void): Unsub {
    return this.fs.onSnapshot(this.q(collection, opts), (snap) => cb(snap.docs.map((doc) => doc.data() as T)), (error) => onError?.(error));
  }
  async get<T>(path: string) { const snap = await this.fs.getDoc(this.ref(path)); return snap.exists() ? (snap.data() as T) : null; }
  async query<T>(collection: string, opts: QueryOpts = {}) { const snap = await this.fs.getDocs(this.q(collection, opts)); return snap.docs.map((doc) => doc.data() as T); }
  async set(path: string, data: Record<string, unknown>) { await this.fs.setDoc(this.ref(path), stripUndefined(data)); }
  async update(path: string, data: Record<string, unknown>) { await this.fs.updateDoc(this.ref(path), stripUndefined(data)); }
  async delete(path: string) { await this.fs.deleteDoc(this.ref(path)); }
  async increment(path: string, fields: Record<string, unknown>, increments: Record<string, number>) {
    const data: Record<string, unknown> = {};
    const put = (key: string, value: unknown) => { const segments = key.split('.'); let node = data; for (const segment of segments.slice(0, -1)) { node[segment] ??= {}; node = node[segment] as Record<string, unknown>; } node[segments.at(-1)!] = value; };
    for (const [key, value] of Object.entries(fields)) put(key, value);
    for (const [key, amount] of Object.entries(increments)) put(key, this.fs.increment(amount));
    await this.fs.setDoc(this.ref(path), stripUndefined(data), { merge: true });
  }
  async batch(writes: DbWrite[]) {
    for (let index = 0; index < writes.length; index += 450) {
      const batch = this.fs.writeBatch(this.db);
      for (const write of writes.slice(index, index + 450)) {
        if (write.type === 'set') batch.set(this.ref(write.path), stripUndefined(write.data));
        else if (write.type === 'update') batch.update(this.ref(write.path), stripUndefined(write.data));
        else batch.delete(this.ref(write.path));
      }
      await batch.commit();
    }
  }
}

export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripUndefined) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).map(([key, item]) => [key, stripUndefined(item)])) as T;
  }
  return value;
}
