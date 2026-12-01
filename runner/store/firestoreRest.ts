import { PreconditionFailed, type DocStore, type QueryOptions, type StoredDoc, type Transaction, type Write } from './docstore';

/**
 * Firestore-REST-Client, der als angemeldeter Nutzer arbeitet (ID-Token aus Refresh-Token).
 * Dadurch gelten die Firestore-Sicherheitsregeln auch für den Cloud-Worker.
 */
export interface FirestoreAuthConfig {
  apiKey: string;
  projectId: string;
  refreshToken: string;
  /** z. B. "127.0.0.1:8080" für den Emulator */
  firestoreEmulatorHost?: string | null;
  authEmulatorHost?: string | null;
}

type Value = Record<string, unknown>;

export function encodeValue(value: unknown): Value {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (Number.isInteger(value) && Number.isSafeInteger(value)) return { integerValue: String(value) };
    return { doubleValue: Number.isFinite(value) ? value : 0 };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.filter((item) => item !== undefined).map(encodeValue) } };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'object') return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } };
  return { stringValue: String(value) };
}
export function encodeFields(object: Record<string, unknown>) {
  const fields: Record<string, Value> = {};
  for (const [key, item] of Object.entries(object)) if (item !== undefined) fields[key] = encodeValue(item);
  return fields;
}
export function decodeValue(value: any): unknown {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('stringValue' in value) return value.stringValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields ?? {});
  if ('referenceValue' in value) return value.referenceValue;
  if ('bytesValue' in value) return value.bytesValue;
  return null;
}
export function decodeFields(fields: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(fields)) result[key] = decodeValue(item);
  return result;
}

/** Feldpfad-Segmente außerhalb von [A-Za-z_][A-Za-z0-9_]* müssen in Backticks stehen. */
export function quoteFieldPath(path: string) {
  return path.split('.').map((segment) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(segment) ? segment : `\`${segment.replace(/[`\\]/g, (char) => `\\${char}`)}\``)).join('.');
}

/** Für Update-Masken: verschachtelte Objektwerte werden als ganze Felder ersetzt (wie Firestore-SDK updateDoc). */
function nestFromPaths(data: Record<string, unknown>) {
  const root: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(data)) {
    const segments = path.split('.');
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      node[segment] ??= {};
      node = node[segment] as Record<string, unknown>;
    }
    node[segments.at(-1)!] = value;
  }
  return root;
}

export class FirestoreRestStore implements DocStore {
  readonly kind = 'firestore' as const;
  counters = { reads: 0, writes: 0 };
  private idToken: string | null = null;
  private idTokenExpiresAt = 0;
  uid: string | null = null;
  private readonly root: string;
  private readonly dbName: string;

  constructor(private config: FirestoreAuthConfig) {
    const host = config.firestoreEmulatorHost ? `http://${config.firestoreEmulatorHost}` : 'https://firestore.googleapis.com';
    this.dbName = `projects/${config.projectId}/databases/(default)`;
    this.root = `${host}/v1/${this.dbName}/documents`;
  }

  /** Tauscht den Refresh-Token gegen ein ID-Token (dokumentierte Firebase Auth REST API). */
  async token(): Promise<string> {
    if (this.idToken && Date.now() < this.idTokenExpiresAt - 120_000) return this.idToken;
    const host = this.config.authEmulatorHost ? `http://${this.config.authEmulatorHost}/securetoken.googleapis.com` : 'https://securetoken.googleapis.com';
    const response = await fetch(`${host}/v1/token?key=${encodeURIComponent(this.config.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.config.refreshToken }).toString(),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Firebase-Anmeldung des Workers fehlgeschlagen (${response.status}): ${data.error?.message ?? 'unbekannt'}. Refresh-Token im Setup erneuern.`);
    this.idToken = data.id_token;
    this.idTokenExpiresAt = Date.now() + Number(data.expires_in ?? 3600) * 1000;
    this.uid = data.user_id;
    if (data.refresh_token) this.config.refreshToken = data.refresh_token;
    return this.idToken!;
  }

  private async request(method: string, url: string, body?: unknown, attempt = 0): Promise<any> {
    const token = await this.token();
    let response: Response;
    try {
      response = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (error) {
      if (attempt < 4) { await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt)); return this.request(method, url, body, attempt + 1); }
      throw error;
    }
    if (response.status === 404 && method === 'GET') return null;
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
      const status = data.error?.status ?? '';
      if (status === 'FAILED_PRECONDITION' || status === 'ALREADY_EXISTS' || (status === 'NOT_FOUND' && method !== 'GET')) throw new PreconditionFailed(data.error?.message);
      if (status === 'ABORTED') throw Object.assign(new Error(data.error?.message ?? 'aborted'), { aborted: true });
      if ((response.status >= 500 || response.status === 429) && attempt < 4) { await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt)); return this.request(method, url, body, attempt + 1); }
      if (response.status === 401 && attempt < 1) { this.idToken = null; return this.request(method, url, body, attempt + 1); }
      throw new Error(`Firestore ${response.status} ${status}: ${data.error?.message ?? text.slice(0, 200)}`);
    }
    return data;
  }

  private name(path: string) { return `${this.dbName}/documents/${path}`; }

  async get<T>(path: string, transaction?: string): Promise<StoredDoc<T> | null> {
    this.counters.reads += 1;
    if (transaction) {
      // Lesen innerhalb einer Transaktion über batchGet (dokumentierter Weg; sperrt das Dokument bis zum Commit).
      const rows = await this.request('POST', `${this.root}:batchGet`, { documents: [this.name(path)], transaction });
      const found = (rows as Array<{ found?: { fields?: Record<string, unknown>; updateTime: string } }>).find((row) => row.found)?.found;
      return found ? { id: path.split('/').at(-1)!, path, data: decodeFields(found.fields ?? {}) as T, updateTime: found.updateTime } : null;
    }
    const data = await this.request('GET', `${this.root}/${path}`);
    if (!data) return null;
    return { id: path.split('/').at(-1)!, path, data: decodeFields(data.fields ?? {}) as T, updateTime: data.updateTime };
  }

  private encodeWrite(write: Write) {
    const precondition = write.precondition ? ('exists' in write.precondition ? { exists: write.precondition.exists } : { updateTime: write.precondition.updateTime }) : undefined;
    if (write.type === 'delete') return { delete: this.name(write.path), ...(precondition ? { currentDocument: precondition } : {}) };
    if (write.type === 'set') return { update: { name: this.name(write.path), fields: encodeFields(write.data) }, ...(precondition ? { currentDocument: precondition } : {}) };
    const nested = nestFromPaths(write.data);
    return {
      update: { name: this.name(write.path), fields: encodeFields(nested) },
      updateMask: { fieldPaths: Object.keys(write.data).map(quoteFieldPath) },
      ...(write.increments && Object.keys(write.increments).length ? { updateTransforms: Object.entries(write.increments).map(([fieldPath, amount]) => ({ fieldPath: quoteFieldPath(fieldPath), increment: encodeValue(amount) })) } : {}),
      ...(precondition ? { currentDocument: precondition } : {}),
    };
  }

  async commit(writes: Write[], transaction?: string): Promise<void> {
    if (!writes.length) return;
    await this.request('POST', `${this.root}:commit`, { writes: writes.map((write) => this.encodeWrite(write)), ...(transaction ? { transaction } : {}) });
    this.counters.writes += writes.length;
  }

  async query<T>(collectionPath: string, options: QueryOptions = {}): Promise<Array<StoredDoc<T>>> {
    const segments = collectionPath.split('/');
    const collectionId = segments.pop()!;
    const parent = segments.length ? `${this.root}/${segments.join('/')}` : this.root;
    const opMap: Record<string, string> = { '==': 'EQUAL', '<': 'LESS_THAN', '<=': 'LESS_THAN_OR_EQUAL', '>': 'GREATER_THAN', '>=': 'GREATER_THAN_OR_EQUAL', in: 'IN', 'array-contains': 'ARRAY_CONTAINS' };
    const filters = (options.where ?? []).map(([field, op, value]) => ({ fieldFilter: { field: { fieldPath: quoteFieldPath(field) }, op: opMap[op], value: encodeValue(value) } }));
    const structuredQuery: Record<string, unknown> = {
      from: [{ collectionId }],
      ...(filters.length === 1 ? { where: filters[0] } : filters.length > 1 ? { where: { compositeFilter: { op: 'AND', filters } } } : {}),
      ...(options.orderBy?.length ? { orderBy: options.orderBy.map(([field, direction]) => ({ field: { fieldPath: quoteFieldPath(field) }, direction: direction === 'desc' ? 'DESCENDING' : 'ASCENDING' })) } : {}),
      ...(options.limit ? { limit: options.limit } : {}),
    };
    const rows = await this.request('POST', `${parent}:runQuery`, { structuredQuery });
    const docs = (rows as any[]).filter((row) => row.document);
    this.counters.reads += Math.max(1, docs.length);
    return docs.map((row) => {
      const path = String(row.document.name).split('/documents/')[1];
      return { id: path.split('/').at(-1)!, path, data: decodeFields(row.document.fields ?? {}) as T, updateTime: row.document.updateTime };
    });
  }

  /**
   * Transaktion wie in den offiziellen Firebase-SDKs: Sie beginnt mit dem ersten Lesen (batchGet mit newTransaction).
   * Hinweis: documents:beginTransaction wird von der produktiven Firestore-Datenbank für Endnutzer-Tokens mit
   * PERMISSION_DENIED abgelehnt (der Emulator erlaubt es) – deshalb wird es hier nicht verwendet.
   */
  async runTransaction<T>(fn: (tx: Transaction) => Promise<T>, attempts = 5): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let transaction: string | null = null;
      const writes: Write[] = [];
      const tx: Transaction = {
        get: async <D>(docPath: string) => {
          this.counters.reads += 1;
          const rows = await this.request('POST', `${this.root}:batchGet`, { documents: [this.name(docPath)], ...(transaction ? { transaction } : { newTransaction: { readWrite: {} } }) }) as Array<{ transaction?: string; found?: { fields?: Record<string, unknown>; updateTime: string } }>;
          transaction ??= rows.find((row) => row.transaction)?.transaction ?? null;
          const found = rows.find((row) => row.found)?.found;
          return found ? { id: docPath.split('/').at(-1)!, path: docPath, data: decodeFields(found.fields ?? {}) as D, updateTime: found.updateTime } : null;
        },
        set: (docPath, data) => { writes.push({ type: 'set', path: docPath, data }); },
        update: (docPath, data) => { writes.push({ type: 'update', path: docPath, data }); },
        delete: (docPath) => { writes.push({ type: 'delete', path: docPath }); },
      };
      try {
        const result = await fn(tx);
        if (writes.length) await this.commit(writes, transaction ?? undefined);
        else if (transaction) await this.request('POST', `${this.root}:rollback`, { transaction }).catch(() => undefined);
        return result;
      } catch (error) {
        lastError = error;
        if ((error as { aborted?: boolean }).aborted || error instanceof PreconditionFailed) { await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1))); continue; }
        if (transaction) await this.request('POST', `${this.root}:rollback`, { transaction }).catch(() => undefined);
        throw error;
      }
    }
    throw lastError;
  }
}
