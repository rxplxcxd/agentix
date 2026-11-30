/** Dokumentorientierte Persistenz-Schnittstelle (Firestore REST im Betrieb, Dateispeicher für lokale Tests). */

export type Precondition = { exists: boolean } | { updateTime: string };
export type WhereOp = '==' | '<' | '<=' | '>' | '>=' | 'in' | 'array-contains';

export type Write =
  | { type: 'set'; path: string; data: Record<string, unknown>; precondition?: Precondition }
  | { type: 'update'; path: string; data: Record<string, unknown>; precondition?: Precondition; increments?: Record<string, number> }
  | { type: 'delete'; path: string; precondition?: Precondition };

export interface StoredDoc<T = Record<string, unknown>> { id: string; path: string; data: T; updateTime: string }

export interface QueryOptions {
  where?: Array<[string, WhereOp, unknown]>;
  orderBy?: Array<[string, 'asc' | 'desc']>;
  limit?: number;
}

export interface Transaction {
  get<T = Record<string, unknown>>(path: string): Promise<StoredDoc<T> | null>;
  set(path: string, data: Record<string, unknown>): void;
  update(path: string, data: Record<string, unknown>): void;
  delete(path: string): void;
}

export class PreconditionFailed extends Error { constructor(message = 'Vorbedingung fehlgeschlagen') { super(message); this.name = 'PreconditionFailed'; } }

export interface DocStore {
  readonly kind: 'firestore' | 'file';
  get<T = Record<string, unknown>>(path: string): Promise<StoredDoc<T> | null>;
  /** Atomarer Commit mehrerer Schreiboperationen. `update` nutzt verschachtelte Feldpfade mit Punkt-Notation. */
  commit(writes: Write[]): Promise<void>;
  query<T = Record<string, unknown>>(collectionPath: string, options?: QueryOptions): Promise<Array<StoredDoc<T>>>;
  runTransaction<T>(fn: (tx: Transaction) => Promise<T>, attempts?: number): Promise<T>;
  /** Anzahl gelesener/geschriebener Dokumente dieses Prozesses (für das Quota-Monitoring). */
  counters: { reads: number; writes: number };
}

export function set(path: string, data: Record<string, unknown>, precondition?: Precondition): Write { return { type: 'set', path, data, precondition }; }
export function update(path: string, data: Record<string, unknown>, increments?: Record<string, number>, precondition?: Precondition): Write { return { type: 'update', path, data, increments, precondition }; }

/** Wendet verschachtelte Punkt-Feldpfade auf ein Objekt an (gemeinsame Semantik für beide Speicher). */
export function applyFieldPaths(target: Record<string, unknown>, data: Record<string, unknown>, increments: Record<string, number> = {}) {
  const result = structuredClone(target);
  const setPath = (path: string, value: unknown, increment = false) => {
    const segments = path.split('.');
    let node: Record<string, unknown> = result;
    for (const segment of segments.slice(0, -1)) {
      if (!node[segment] || typeof node[segment] !== 'object' || Array.isArray(node[segment])) node[segment] = {};
      node = node[segment] as Record<string, unknown>;
    }
    const last = segments.at(-1)!;
    if (increment) node[last] = (typeof node[last] === 'number' ? (node[last] as number) : 0) + (value as number);
    else if (value === undefined) delete node[last];
    else node[last] = structuredClone(value);
  };
  for (const [path, value] of Object.entries(data)) setPath(path, value);
  for (const [path, value] of Object.entries(increments)) setPath(path, value, true);
  return result;
}
