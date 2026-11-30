import { EMPTY_WORKSPACE, type Workspace } from './types';
import { syncWorkspace } from './firebase';

let database: IDBDatabase | null = null;
let currentWorkspace: Workspace = EMPTY_WORKSPACE();
let syncStatus: 'local' | 'synced' | 'error' = 'local';
let syncMessage = 'Nur lokal gespeichert';
const listeners = new Set<() => void>();

export function subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }
function notify() { listeners.forEach((listener) => listener()); }
export function getWorkspace() { return currentWorkspace; }
export function getSyncStatus() { return { state: syncStatus, message: syncMessage }; }

function openDatabase(uid: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(`freiraum-${uid}`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('workspace');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readLocal(db: IDBDatabase) {
  return new Promise<Workspace | null>((resolve, reject) => {
    const request = db.transaction('workspace', 'readonly').objectStore('workspace').get('main');
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error);
  });
}

function writeLocal(db: IDBDatabase, value: Workspace) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('workspace', 'readwrite');
    tx.objectStore('workspace').put(value, 'main');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function switchWorkspace(uid: string | null) {
  const oldDatabase = database;
  let localCarry: Workspace | null = null;
  if (uid && oldDatabase?.name === 'freiraum-local') localCarry = await readLocal(oldDatabase);
  oldDatabase?.close();
  database = await openDatabase(uid ?? 'local');
  const saved = await readLocal(database);
  currentWorkspace = saved?.schemaVersion === 1 ? saved : EMPTY_WORKSPACE();
  syncStatus = uid ? 'synced' : 'local';
  syncMessage = uid ? 'Mit Google-Konto verbunden' : 'Nur lokal gespeichert';
  if (uid) {
    try {
      const cloud = await syncWorkspace(null);
      if (cloud) {
        const cloudEmpty = !cloud.projects.length && !cloud.chats.length && !cloud.tasks.length;
        const localHasData = Boolean(localCarry && (localCarry.projects.length || localCarry.chats.length || localCarry.tasks.length));
        if (cloudEmpty && localHasData && window.confirm('In diesem Google-Konto ist noch kein Workspace gespeichert. Möchtest du deine lokalen Chats, Projekte und Aufgaben in dieses Konto übertragen?')) {
          currentWorkspace = mergeWorkspace(currentWorkspace, localCarry!);
        }
        currentWorkspace = mergeWorkspace(currentWorkspace, cloud);
        await writeLocal(database, currentWorkspace);
        await syncWorkspace(currentWorkspace);
      }
    } catch (error) {
      syncStatus = 'error'; syncMessage = readableError(error);
    }
  }
  const recovered = recoverInterruptedTasks();
  if (recovered && database) {
    await writeLocal(database, currentWorkspace);
    if (uid) {
      try { await syncWorkspace(currentWorkspace); }
      catch (error) { syncStatus = 'error'; syncMessage = readableError(error); }
    }
  }
  notify();
}

function recoverInterruptedTasks() {
  let changed = false;
  for (const task of currentWorkspace.tasks) {
    if (task.status !== 'running' && task.status !== 'waiting') continue;
    task.status = 'paused';
    task.updatedAt = new Date().toISOString();
    task.checkpoints = (task.checkpoints ?? 0) + 1;
    task.journal ??= [];
    task.journal.push({ id: crypto.randomUUID(), at: task.updatedAt, kind: 'checkpoint', text: 'Browser-Sitzung unterbrochen. Letzter gespeicherter Stand wurde geladen; Fortsetzung braucht eine manuelle Freigabe.' });
    changed = true;
  }
  return changed;
}

export function mergeWorkspace(local: Workspace, cloud: Workspace): Workspace {
  const merge = <T extends { id: string; updatedAt: string }>(left: T[], right: T[]) => {
    const rows = new Map(left.map((row) => [row.id, row]));
    for (const row of right) {
      const existing = rows.get(row.id);
      if (!existing || row.updatedAt > existing.updatedAt) rows.set(row.id, row);
    }
    return [...rows.values()];
  };
  return {
    schemaVersion: 1, projects: merge(local.projects, cloud.projects), chats: merge(local.chats, cloud.chats), tasks: merge(local.tasks, cloud.tasks),
    settings: cloud.updatedAt > local.updatedAt ? cloud.settings : local.settings,
    updatedAt: local.updatedAt > cloud.updatedAt ? local.updatedAt : cloud.updatedAt,
  };
}

export async function saveWorkspace() {
  currentWorkspace.updatedAt = new Date().toISOString();
  if (database) await writeLocal(database, currentWorkspace);
  notify();
  if (database?.name !== 'freiraum-local') {
    try {
      await syncWorkspace(currentWorkspace);
      syncStatus = 'synced'; syncMessage = 'Lokal gespeichert und mit Firestore synchronisiert';
    } catch (error) {
      syncStatus = 'error'; syncMessage = readableError(error);
    }
    notify();
  }
}

export async function replaceWorkspace(value: unknown) {
  if (!isWorkspace(value)) throw new Error('Die Datei enthält keinen unterstützten Workspace.');
  currentWorkspace = value;
  await saveWorkspace();
}

export function exportWorkspace() {
  return new Blob([JSON.stringify(currentWorkspace, null, 2)], { type: 'application/json' });
}

function isWorkspace(value: unknown): value is Workspace {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Workspace>;
  return candidate.schemaVersion === 1 && Array.isArray(candidate.projects) && Array.isArray(candidate.chats) && Array.isArray(candidate.tasks) && !!candidate.settings && typeof candidate.settings.model === 'string' && typeof candidate.settings.providerId === 'string';
}

function readableError(error: unknown) {
  if (error instanceof Error) return error.message;
  return 'Cloud-Synchronisierung fehlgeschlagen';
}
