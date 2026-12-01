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
export const projects = signal<Project[]>([]);
export const runs = signal<Run[]>([]);
export const workers = signal<WorkerRecord[]>([]);
export const usage = signal<UsageRow[]>([]);
export const integrations = signal<InstalledIntegration[]>([]);
/** Vorbelegung des Eingabefelds (Vorlagen, Befehlspalette). */
export const composerPreset = signal<{ text: string; agent: boolean; modes: import('../core/types').ModeId[]; projectId?: string | null; autoSend?: boolean } | null>(null);
export const quota = signal<{ reads: number; writes: number; day: string } | null>(null);
export const workerRuntimeToday = signal<number | null>(null);
export const vaultBlob = signal<VaultBlob | null>(null);
export const secrets = signal<VaultSecrets | null>(null);
export const online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
export const cloud = computed(() => db.value?.kind === 'firestore');

export interface Toast { id: number; text: string; tone: 'info' | 'success' | 'error' }
export const toasts = signal<Toast[]>([]);
export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = Date.now() + Math.random();
  toasts.value = [...toasts.value, { id, text, tone }];
  setTimeout(() => { toasts.value = toasts.value.filter((item) => item.id !== id); }, tone === 'error' ? 7000 : 4000);
}

export const effectiveSettings = computed<Settings>(() => {
  const value = settings.value;
  const costPolicy = { ...DEFAULT_COST_POLICY, ...value.costPolicy };
  if (costPolicy.zeroCostMode) Object.assign(costPolicy, { policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false });
  return { ...DEFAULT_SETTINGS, ...value, costPolicy, resourceProtection: { ...DEFAULT_RESOURCE_PROTECTION, ...value.resourceProtection, thresholds: { ...DEFAULT_RESOURCE_PROTECTION.thresholds, ...value.resourceProtection?.thresholds } }, workerBudget: { ...DEFAULT_WORKER_BUDGET, ...value.workerBudget } };
});

/** Verbrauchsbuch auf derselben Firestore-Struktur wie der Runner. */
function ledger(): UsageLedger {
  return {
    read: async (providerId, model, days) => {
      const store = db.value; if (!store) return [];
      const rows = await Promise.all(days.map((day) => store.get<UsageRow>(`usage/${usageRowId(day, providerId, model)}`)));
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
});

let unsubs: Unsub[] = [];
function watch<T>(path: string, opts: Parameters<DocDB['watchQuery']>[1], target: { value: T[] }) {
  unsubs.push(db.value!.watchQuery<T>(path, opts, (rows) => { target.value = rows; }, (error) => { dataError.value = error.message; }));
}

async function attach(store: DocDB) {
  for (const unsub of unsubs) unsub();
  unsubs = [];
  db.value = store;
  dataError.value = null;
  unsubs.push(store.watchDoc<Settings>('settings/main', (value) => { settings.value = value ? { ...DEFAULT_SETTINGS, ...value } : DEFAULT_SETTINGS; }, (error) => { dataError.value = error.message; }));
  unsubs.push(store.watchDoc<VaultBlob>('vault/main', (value) => { vaultBlob.value = value; }));
  watch<ProviderConfig>('providers', {}, providers);
  watch<ModelRecord>('models', {}, models);
  watch<Chat>('chats', { orderBy: ['lastMessageAt', 'desc'], limit: 100 }, chats);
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
    if (marker?.version === 1) return;
    const legacy = (await store.query<Record<string, unknown>>('chats')).filter((chat) => Array.isArray(chat.messages) && !chat.lastMessageAt);
    for (const chat of legacy) {
      const messages = chat.messages as Array<{ id?: string; role?: string; text?: string; createdAt?: string }>;
      const id = String(chat.id);
      const writes: Parameters<DocDB['batch']>[0] = messages.filter((message) => message.text && (message.role === 'user' || message.role === 'assistant')).map((message, index) => ({ type: 'set' as const, path: `chats/${id}/messages/${message.id ?? `legacy_${index}`}`, data: { id: message.id ?? `legacy_${index}`, chatId: id, role: message.role!, text: String(message.text).slice(0, 300_000), createdAt: message.createdAt ?? String(chat.createdAt ?? new Date().toISOString()), status: 'done' } }));
      const last = messages.map((message) => message.createdAt).filter(Boolean).sort().at(-1) ?? String(chat.updatedAt ?? new Date().toISOString());
      writes.push({ type: 'set', path: `chats/${id}`, data: { id, title: String(chat.title ?? 'Gespräch').slice(0, 200), projectId: (chat.projectId as string | null) ?? null, archived: Boolean(chat.archived), lastMessageAt: last, createdAt: String(chat.createdAt ?? last), updatedAt: new Date().toISOString(), legacyMessageCount: messages.length } });
      await store.batch(writes);
    }
    await store.set('meta/migration', { version: 1, migratedChats: legacy.length, at: new Date().toISOString() });
    if (legacy.length) toast(`${legacy.length} Gespräche aus der Vorgängerversion übernommen.`, 'success');
  } catch { /* Regeln noch nicht veröffentlicht – Migration beim nächsten Start */ }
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
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#141614' : '#f7f6f2');
  try { localStorage.setItem('agentix-theme', theme); } catch { /* privater Modus */ }
}
effect(() => { if (typeof document !== 'undefined') applyTheme(settings.value.theme ?? 'system'); });
