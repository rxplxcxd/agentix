import { computed, effect, signal } from '@preact/signals';
import type { User } from 'firebase/auth';
import { ResourceManager } from '../core/resources/manager';
import type { UsageLedger, UsageRecordInput } from '../core/resources/manager';
import { emptyUsageRow, usageRowId } from '../core/resources/manager';
import { DEFAULT_COST_POLICY, DEFAULT_RESOURCE_PROTECTION, DEFAULT_WORKER_BUDGET, type Chat, type ModelRecord, type Project, type ProviderConfig, type Run, type Settings, type UsageRow, type WorkerRecord } from '../core/types';
import { dayKey } from '../core/util';
import type { InstalledIntegration } from '../core/integrations/types';
import { LocalDB, type DocDB, type Unsub } from './services/db';
import { firebaseConfigured, observeAuth, openFirestore } from './services/firebase';
import { openVault, sealVault, type VaultBlob, type VaultSecrets } from './services/vault';

export const DEFAULT_SETTINGS: Settings = {
  costPolicy: DEFAULT_COST_POLICY, resourceProtection: DEFAULT_RESOURCE_PROTECTION, workerBudget: DEFAULT_WORKER_BUDGET,
  theme: 'system', defaultChatModel: null, defaultAgentModel: null, github: null, search: null, updatedAt: new Date(0).toISOString(),
};

export const user = signal<User | null | undefined>(undefined);
export const db = signal<DocDB | null>(null);
export const dataError = signal<string | null>(null);
export const settings = signal<Settings>(DEFAULT_SETTINGS);
export const providers = signal<ProviderConfig[]>([]);
export const models = signal<ModelRecord[]>([]);
export const chats = signal<Chat[]>([]);
/** Modellsammlungen (meta/collections). */
export const collections = signal<import('../core/collections').CollectionsDoc | null>(null);
/** Gemeinsames Sperrbuch für Provider/Modelle (meta/providerHealth). */
export const providerHealth = signal<import('../core/providers/health').HealthDoc | null>(null);
/** Verbrauch kostenpflichtiger Modelle (meta/budget). */
export const budgetDoc = signal<import('../core/budget').BudgetDoc | null>(null);
/** Gedächtnis über Chats hinweg (meta/memory). */
export const memory = signal<import('../core/memory').MemoryStore | null>(null);
export const projects = signal<Project[]>([]);
export const runs = signal<Run[]>([]);
export const workers = signal<WorkerRecord[]>([]);
export const usage = signal<UsageRow[]>([]);
export const integrations = signal<InstalledIntegration[]>([]);
/** Vorbelegung des Eingabefelds (Vorlagen, Befehlspalette). */
export const composerPreset = signal<{ text: string; agent: boolean; modes: import('../core/types').ModeId[]; capabilities?: string[]; projectId?: string | null; autoSend?: boolean; repo?: import('../core/types').RepoChoice | null } | null>(null);
export const quota = signal<{ reads: number; writes: number; day: string } | null>(null);
export const workerRuntimeToday = signal<number | null>(null);
export const vaultBlob = signal<VaultBlob | null>(null);
/** Passphrasen-Safe: die Tresor-Passphrase, verschlüsselt mit einem eigenen Safe-Passwort (vault/recovery). */
export const recoveryBlob = signal<VaultBlob | null>(null);
export const secrets = signal<VaultSecrets | null>(null);
export const online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
export const cloud = computed(() => db.value?.kind === 'firestore');

export interface Toast { id: number; tone: 'info' | 'success' | 'error'; title: string; text: string | null; details: string | null; at: string }
export const toasts = signal<Toast[]>([]);
/** Verlauf der letzten Meldungen (nur auf diesem Gerät, nicht gespeichert). */
export const toastLog = signal<Toast[]>([]);
import { humanizeError, splitMessage } from './messages';
export { humanizeError, splitMessage };

export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = Date.now() + Math.random();
  const parts = splitMessage(text);
  const item: Toast = { id, tone, ...parts, at: new Date().toISOString() };
  toasts.value = [...toasts.value, item];
  toastLog.value = [item, ...toastLog.value].slice(0, 30);
  setTimeout(() => dismissToast(id), tone === 'error' ? 8000 : parts.text ? 5500 : 4000);
}
export function dismissToast(id: number) { toasts.value = toasts.value.filter((item) => item.id !== id); }


export const effectiveSettings = computed<Settings>(() => {
  const value = settings.value;
  const costPolicy = { ...DEFAULT_COST_POLICY, ...value.costPolicy };
  if (costPolicy.zeroCostMode) Object.assign(costPolicy, { policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false });
  return { ...DEFAULT_SETTINGS, ...value, costPolicy, resourceProtection: { ...DEFAULT_RESOURCE_PROTECTION, ...value.resourceProtection, thresholds: { ...DEFAULT_RESOURCE_PROTECTION.thresholds, ...value.resourceProtection?.thresholds } }, workerBudget: { ...DEFAULT_WORKER_BUDGET, ...value.workerBudget } };
});

/** Verbrauchsbuch auf derselben Firestore-Struktur wie der Runner. */
/** Vortage ändern sich kaum – einmal laden und 30 Minuten merken. */
const pastUsage = new Map<string, { at: number; row: UsageRow | null }>();
function ledger(): UsageLedger {
  return {
    read: async (providerId, model, days) => {
      const store = db.value; if (!store) return [];
      const today = dayKey(new Date(), 'UTC');
      const rows = await Promise.all(days.map(async (day) => {
        // Heute: aus der Live-Beobachtung (kein Netzwerk-Roundtrip vor jeder Antwort).
        if (day === today && store.kind === 'firestore') return usage.value.find((row) => row.day === day && row.providerId === providerId && row.model === model) ?? null;
        const id = usageRowId(day, providerId, model);
        const cached = pastUsage.get(id);
        if (cached && Date.now() - cached.at < 30 * 60_000) return cached.row;
        const row = await store.get<UsageRow>(`usage/${id}`).catch(() => null);
        pastUsage.set(id, { at: Date.now(), row });
        return row;
      }));
      return rows.filter((row): row is UsageRow => Boolean(row)).map((row) => ({ ...emptyUsageRow(providerId, model, row.day), ...row }));
    },
    record: async (input: UsageRecordInput) => {
      const store = db.value; if (!store) return;
      const date = new Date(input.at); const day = dayKey(date, 'UTC'); const hour = String(date.getUTCHours()).padStart(2, '0');
      await store.increment(`usage/${usageRowId(day, input.providerId, input.model)}`, { id: usageRowId(day, input.providerId, input.model), day, providerId: input.providerId, model: input.model, lastAt: input.at, ...(input.live ? { live: input.live } : {}), ...(input.blockedUntil ? { blockedUntil: input.blockedUntil } : {}) }, { requests: input.requests, failed: input.failed, rateLimited: input.rateLimited, inputTokens: input.inputTokens, outputTokens: input.outputTokens, cachedTokens: input.cachedTokens, reasoningTokens: input.reasoningTokens, [`hourly.${hour}`]: input.requests });
    },
  };
}

/** Resource Manager des Browsers – dieselben Regeln wie im Runner. */
export const resources = new ResourceManager({
  ledger: ledger(), getPolicy: () => effectiveSettings.value.costPolicy, getProtection: () => effectiveSettings.value.resourceProtection,
  getProvider: (id) => providers.value.find((item) => item.id === id) ?? null,
  getModel: (providerId, model) => models.value.find((item) => item.providerId === providerId && item.modelId === model) ?? null,
  onEvent: (event) => { if (event.level === 'blocked' || event.level === 'critical') toast(event.message, event.level === 'blocked' ? 'error' : 'info'); },
  cacheTtlMs: 15_000,
  backgroundRecord: true,
});

let unsubs: Unsub[] = [];
function watch<T>(path: string, opts: Parameters<DocDB['watchQuery']>[1], target: { value: T[] }) {
  unsubs.push(db.value!.watchQuery<T>(path, opts, (rows) => { target.value = rows; }, (error) => { dataError.value = error.message; }));
}

/** Anzahl der live beobachteten Chats; „Ältere Chats laden“ erhöht sie. */
export const chatLimit = signal(100);
let chatUnsub: Unsub | null = null;
function watchChats() {
  chatUnsub?.();
  const store = db.value; if (!store) return;
  chatUnsub = store.watchQuery<Chat>('chats', { orderBy: ['lastMessageAt', 'desc'], limit: chatLimit.value }, (rows) => { chats.value = rows; }, (error) => { dataError.value = error.message; });
}
export function loadMoreChats() { chatLimit.value += 100; watchChats(); }

async function attach(store: DocDB) {
  for (const unsub of unsubs) unsub();
  unsubs = [];
  db.value = store;
  dataError.value = null;
  unsubs.push(store.watchDoc<Settings>('settings/main', (value) => { settings.value = value ? { ...DEFAULT_SETTINGS, ...value } : DEFAULT_SETTINGS; }, (error) => { dataError.value = error.message; }));
  unsubs.push(store.watchDoc<VaultBlob>('vault/main', (value) => { vaultBlob.value = value; }));
  unsubs.push(store.watchDoc<VaultBlob>('vault/recovery', (value) => { recoveryBlob.value = value; }));
  unsubs.push(store.watchDoc<import('../core/memory').MemoryStore>('meta/memory', (value) => { memory.value = value; }));
  unsubs.push(store.watchDoc<import('../core/providers/health').HealthDoc>('meta/providerHealth', (value) => { providerHealth.value = value; }));
  unsubs.push(store.watchDoc<import('../core/budget').BudgetDoc>('meta/budget', (value) => { budgetDoc.value = value; }));
  unsubs.push(store.watchDoc<import('../core/collections').CollectionsDoc>('meta/collections', (value) => { collections.value = value; }));
  watch<ProviderConfig>('providers', {}, providers);
  watch<ModelRecord>('models', {}, models);
  chatLimit.value = 100; watchChats();
  watch<Project>('projects', {}, projects);
  if (store.kind === 'firestore') {
    void migrateLegacy(store);
    watch<Run>('runs', { orderBy: ['updatedAt', 'desc'], limit: 60 }, runs);
    watch<WorkerRecord>('workers', { orderBy: ['heartbeatAt', 'desc'], limit: 12 }, workers);
    watch<InstalledIntegration>('integrations', {}, integrations);
    const today = dayKey(new Date(), 'UTC');
    watch<UsageRow>('usage', { where: [['day', '==', today]] }, usage);
    const pacific = dayKey(new Date(), 'America/Los_Angeles');
    unsubs.push(store.watchDoc<{ reads: number; writes: number; day: string }>(`meta/firestore_${pacific}`, (value) => { quota.value = value; }));
    unsubs.push(store.watchDoc<{ runtimeMs: number }>(`meta/worker_runtime_${today}`, (value) => { workerRuntimeToday.value = value?.runtimeMs ?? 0; }));
  } else { runs.value = []; workers.value = []; usage.value = []; integrations.value = []; }
}

/**
 * Einmalige Übernahme von Chats der Vorgängerversion (Nachrichten als Array im Chat-Dokument) in das neue Schema
 * (Unterkollektion messages, Feld lastMessageAt). Originaldaten bleiben als legacyMessageCount nachvollziehbar.
 */
async function migrateLegacy(store: DocDB) {
  try {
    const marker = await store.get<{ version: number }>('meta/migration');
    if (marker?.version === 2) return;
    if (marker?.version === 1) { await repairChats(store); return; }
    const legacy = (await store.query<Record<string, unknown>>('chats')).filter((chat) => Array.isArray(chat.messages) && !chat.lastMessageAt);
    for (const chat of legacy) {
      const messages = chat.messages as Array<{ id?: string; role?: string; text?: string; createdAt?: string }>;
      const id = String(chat.id);
      const writes: Parameters<DocDB['batch']>[0] = messages.filter((message) => message.text && (message.role === 'user' || message.role === 'assistant')).map((message, index) => ({ type: 'set' as const, path: `chats/${id}/messages/${message.id ?? `legacy_${index}`}`, data: { id: message.id ?? `legacy_${index}`, chatId: id, role: message.role!, text: String(message.text).slice(0, 300_000), createdAt: message.createdAt ?? String(chat.createdAt ?? new Date().toISOString()), status: 'done' } }));
      const last = messages.map((message) => message.createdAt).filter(Boolean).sort().at(-1) ?? String(chat.updatedAt ?? new Date().toISOString());
      writes.push({ type: 'set', path: `chats/${id}`, data: { id, title: String(chat.title ?? 'Gespräch').slice(0, 200), projectId: (chat.projectId as string | null) ?? null, archived: Boolean(chat.archived), lastMessageAt: last, createdAt: String(chat.createdAt ?? last), updatedAt: new Date().toISOString(), legacyMessageCount: messages.length } });
      await store.batch(writes);
    }
    if (legacy.length) toast(`${legacy.length} Gespräche aus der Vorgängerversion übernommen.`, 'success');
    await repairChats(store);
  } catch { /* Regeln noch nicht veröffentlicht – Migration beim nächsten Start */ }
}

/**
 * Chats ohne lastMessageAt fallen aus der sortierten Abfrage heraus und waren unsichtbar.
 * Einmalig nachtragen (aus updatedAt/createdAt), danach Marker Version 2.
 */
async function repairChats(store: DocDB) {
  const all = await store.query<Record<string, unknown>>('chats');
  const broken = all.filter((chat) => typeof chat.lastMessageAt !== 'string' || typeof chat.title !== 'string');
  const writes: Parameters<DocDB['batch']>[0] = broken.map((chat) => {
    const at = String(chat.lastMessageAt ?? chat.updatedAt ?? chat.createdAt ?? new Date().toISOString());
    return { type: 'update' as const, path: `chats/${String(chat.id)}`, data: { lastMessageAt: at, title: typeof chat.title === 'string' ? chat.title : 'Gespräch', archived: Boolean(chat.archived), createdAt: String(chat.createdAt ?? at) } };
  });
  if (writes.length) await store.batch(writes);
  await store.set('meta/migration', { version: 2, repairedChats: writes.length, at: new Date().toISOString() });
}

export async function startSession() {
  window.addEventListener('online', () => { online.value = true; });
  window.addEventListener('offline', () => { online.value = false; });
  if (!firebaseConfigured()) { user.value = null; await attach(new LocalDB()); return; }
  await observeAuth(async (next) => {
    user.value = next;
    secrets.value = null;
    try { await attach(next ? await openFirestore(next.uid) : new LocalDB()); }
    catch (error) { dataError.value = error instanceof Error ? error.message : String(error); await attach(new LocalDB()); }
  });
}

export async function saveSettings(patch: Partial<Settings>) {
  const store = db.value; if (!store) return;
  const next = { ...settings.value, ...patch, updatedAt: new Date().toISOString() };
  settings.value = next;
  await store.set('settings/main', next as unknown as Record<string, unknown>);
}

// ── Tresor ──
let passphraseCache: string | null = null;
export async function unlockVault(passphrase: string) {
  if (!vaultBlob.value) { secrets.value = {}; passphraseCache = passphrase; await persistVault({}); return; }
  secrets.value = await openVault(vaultBlob.value, passphrase);
  passphraseCache = passphrase;
}
/**
 * Legt den Passphrasen-Safe an: Die aktuelle Tresor-Passphrase wird mit dem Safe-Passwort verschlüsselt
 * (PBKDF2 600 000 Iterationen, AES-256-GCM) gespeichert. Ohne Safe-Passwort ist sie nicht lesbar.
 */
export async function createPassphraseSafe(safePassword: string) {
  if (!passphraseCache) throw new Error('Zuerst den Tresor entsperren.');
  if (safePassword === passphraseCache) throw new Error('Das Safe-Passwort muss sich von der Tresor-Passphrase unterscheiden.');
  const blob = await sealVault({ passphrase: passphraseCache, savedAt: new Date().toISOString() }, safePassword);
  recoveryBlob.value = blob;
  await db.value?.set('vault/recovery', blob as unknown as Record<string, unknown>);
}
export async function openPassphraseSafe(safePassword: string): Promise<string> {
  if (!recoveryBlob.value) throw new Error('Es ist kein Passphrasen-Safe angelegt.');
  try { return (await openVault(recoveryBlob.value, safePassword)).passphrase; }
  catch { throw new Error('Safe-Passwort falsch.'); }
}
export async function removePassphraseSafe() { recoveryBlob.value = null; await db.value?.delete('vault/recovery'); }
/** Tresor ohne Passphrase verwerfen (Schlüssel gehen verloren, Safe wird mit entfernt). */
export async function resetVault() { secrets.value = null; passphraseCache = null; vaultBlob.value = null; recoveryBlob.value = null; await db.value?.delete('vault/main'); await db.value?.delete('vault/recovery'); }
export const vaultPassphraseKnown = () => passphraseCache !== null;

export function lockVault() { secrets.value = null; passphraseCache = null; }
async function persistVault(next: VaultSecrets) {
  if (!passphraseCache) throw new Error('Tresor ist gesperrt.');
  const blob = await sealVault(next, passphraseCache);
  vaultBlob.value = blob;
  await db.value?.set('vault/main', blob as unknown as Record<string, unknown>);
}
export async function setSecret(name: string, value: string | null) {
  if (!secrets.value) throw new Error('Tresor ist gesperrt.');
  const next = { ...secrets.value };
  if (value) next[name] = value; else delete next[name];
  secrets.value = next;
  await persistVault(next);
}

// ── Theme ──
export function applyTheme(theme: Settings['theme']) {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', dark ? '#0f1312' : '#f3f5f1'));
  try { localStorage.setItem('agentix-theme', theme); } catch { /* privater Modus */ }
}
effect(() => { if (typeof document !== 'undefined') applyTheme(settings.value.theme ?? 'system'); });

/** Kostenregel inkl. aktuellem Verbrauch – für jede Modellwahl im Browser. */
export const costPolicyNow = () => ({ ...effectiveSettings.value.costPolicy, spentEur: budgetDoc.value?.spentEur ?? 0 });
