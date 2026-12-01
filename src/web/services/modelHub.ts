import { exportCollections, importCollections, type ModelCollection, type ModelFilter } from '../../core/collections';
import { applyTestResults, runModelTests, type TestResult } from '../../core/modelTests';
import { chat, listModels } from '../../core/providers/chat';
import { HealthBook } from '../../core/providers/health';
import { providerTemplate } from '../../core/providers/registry';
import { modelRecordFromListing } from '../../core/providers/tiers';
import { modelDocId, type ModelRecord, type ModelTestId, type ProviderConfig } from '../../core/types';
import { errorMessage, makeId } from '../../core/util';
import { browserEndpoint } from './chat';
import { collections, db, models, providerHealth, providers, resources, saveSettings, secrets } from '../state';

// ───────────── Sammlungen ─────────────

const items = () => collections.value?.items ?? [];
async function saveItems(next: ModelCollection[]) {
  const doc = { items: next, updatedAt: new Date().toISOString() };
  collections.value = doc;
  await db.value?.set('meta/collections', doc as unknown as Record<string, unknown>);
}

export function healthBlocked() { const book = new HealthBook(providerHealth.value); return (providerId: string, modelKey: string) => book.blocked(providerId, modelKey); }

export async function createCollection(input: { name: string; description?: string; mode: 'static' | 'dynamic'; filter: ModelFilter; members?: string[] }) {
  const now = new Date().toISOString();
  const collection: ModelCollection = { id: makeId('col'), name: input.name.trim().slice(0, 80) || 'Sammlung', description: (input.description ?? '').slice(0, 400), mode: input.mode, filter: input.filter, include: input.mode === 'static' ? [...new Set(input.members ?? [])] : [], exclude: [], favorite: false, createdAt: now, updatedAt: now };
  await saveItems([collection, ...items()]);
  return collection;
}
export const updateCollection = (id: string, patch: Partial<ModelCollection>) => saveItems(items().map((item) => (item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item)));
export const deleteCollection = (id: string) => saveItems(items().filter((item) => item.id !== id));
export async function duplicateCollection(id: string) { const source = items().find((item) => item.id === id); if (!source) return; const now = new Date().toISOString(); await saveItems([{ ...structuredClone(source), id: makeId('col'), name: `${source.name} (Kopie)`, favorite: false, createdAt: now, updatedAt: now }, ...items()]); }
export function exportAll() { return exportCollections(items()); }
export async function importFromText(text: string) { const imported = importCollections(text, () => makeId('col')); await saveItems([...imported, ...items()]); return imported.length; }
export async function setAgentGroup(role: string, collectionId: string | null, current: Record<string, string> | undefined) {
  const next = { ...(current ?? {}) }; if (collectionId) next[role] = collectionId; else delete next[role];
  await saveSettings({ agentGroups: next });
}

// ───────────── Katalog-Synchronisierung ─────────────

export interface SyncReport { provider: string; added: number; updated: number; stale: number; error: string | null }

/**
 * Liest die echten Modelllisten aller eingerichteten Anbieter (im Browser, sofern der Anbieter das erlaubt) und
 * gleicht das Verzeichnis ab: neue kostenlose Modelle werden registriert, Metadaten aktualisiert, nicht mehr gelistete
 * als veraltet markiert. Testergebnisse und durch Tests bestätigte Fähigkeiten bleiben erhalten.
 */
export async function syncModelCatalog(onProgress?: (text: string) => void): Promise<SyncReport[]> {
  const reports: SyncReport[] = [];
  for (const provider of providers.value.filter((item) => item.enabled)) {
    const template = providerTemplate(provider.templateId);
    if (!template || template.retired || template.local || !template.modelsEndpoint) continue;
    if (template.keyRequired && !secrets.value?.[provider.secretName ?? '']) { reports.push({ provider: template.label, added: 0, updated: 0, stale: 0, error: 'Tresor gesperrt oder kein Schlüssel' }); continue; }
    if (template.browserCors === false) { reports.push({ provider: template.label, added: 0, updated: 0, stale: 0, error: 'Nur im Worker abrufbar (Anbieter erlaubt keine Browser-Aufrufe)' }); continue; }
    onProgress?.(`${template.label} …`);
    try {
      const listed = await listModels(browserEndpoint(provider));
      const fresh = listed.map((item) => modelRecordFromListing(provider.id, provider.templateId, item, 'provider')).filter((record) => record.costClass !== 'paid');
      const existing = models.value.filter((model) => model.providerId === provider.id);
      const byKey = new Map(existing.map((model) => [model.id, model]));
      const writes: Array<{ type: 'set' | 'update'; path: string; data: Record<string, unknown> }> = [];
      let added = 0; let updated = 0;
      for (const record of fresh.slice(0, 400)) {
        const before = byKey.get(record.id);
        if (!before) { writes.push({ type: 'set', path: `models/${modelDocId(record.id)}`, data: record as unknown as Record<string, unknown> }); added += 1; continue; }
        // Getestete Fähigkeiten haben Vorrang vor Herstellerangaben.
        const capEvidence = { ...(record.capEvidence ?? {}), ...Object.fromEntries(Object.entries(before.capEvidence ?? {}).filter(([, value]) => value?.source === 'tested')) };
        const capabilities = [...new Set([...record.capabilities.filter((cap) => capEvidence[cap]?.state !== 'no'), ...Object.entries(capEvidence).filter(([, value]) => value?.state === 'yes').map(([cap]) => cap)])];
        writes.push({ type: 'update', path: `models/${modelDocId(record.id)}`, data: { label: record.label, contextWindow: record.contextWindow ?? before.contextWindow, capabilities, capEvidence, costClass: record.costClass, pricing: record.pricing, stale: false, updatedAt: record.updatedAt } });
        updated += 1;
      }
      const freshKeys = new Set(fresh.map((record) => record.id));
      const staleModels = existing.filter((model) => model.source === 'provider' && !freshKeys.has(model.id) && !model.stale);
      for (const model of staleModels) writes.push({ type: 'update', path: `models/${modelDocId(model.id)}`, data: { stale: true, updatedAt: new Date().toISOString() } });
      if (writes.length) await db.value!.batch(writes as Parameters<NonNullable<typeof db.value>['batch']>[0]);
      reports.push({ provider: template.label, added, updated, stale: staleModels.length, error: null });
    } catch (error) {
      reports.push({ provider: template.label, added: 0, updated: 0, stale: 0, error: errorMessage(error).slice(0, 160) });
    }
  }
  await saveSettings({ modelSyncAt: new Date().toISOString() });
  return reports;
}

// ───────────── Modelltests ─────────────

/** Testet ein Modell im Browser; jeder Testaufruf läuft über den Resource Manager (Verbrauch wird gebucht, Limits gelten). */
export async function testModel(model: ModelRecord, which?: ModelTestId[]): Promise<TestResult[]> {
  const provider: ProviderConfig | undefined = providers.value.find((item) => item.id === model.providerId);
  if (!provider) throw new Error('Anbieter nicht eingerichtet.');
  const endpoint = browserEndpoint(provider);
  const guarded: typeof chat = (target, request) => resources.guard({ providerId: model.providerId, model: model.modelId, estimate: { inputTokens: 80, outputTokens: request.maxTokens ?? 40 }, purpose: 'test', holder: 'model-test' }, () => chat(target, request));
  const results = await runModelTests(endpoint, model, { which, call: guarded });
  const patch = applyTestResults(model, results, 'browser');
  await db.value!.update(`models/${modelDocId(model.id)}`, { ...patch, 'status.inferenceReady': results.some((item) => item.id === 'text' && item.ok) } as Record<string, unknown>);
  return results;
}

/** Katalog-Sync und Modelltests im Cloud-Worker (für Anbieter, die keine Browser-Aufrufe erlauben). */
export async function testProviderInWorker(providerId: string) {
  const { githubClient } = await import('./runs');
  const { WORKFLOW_FILE } = await import('./github');
  const { effectiveSettings } = await import('../state');
  const setup = effectiveSettings.value.github; const client = githubClient();
  if (!setup?.installedAt || !client) throw new Error('Kein Cloud-Worker eingerichtet (Einrichtung → Cloud-Worker).');
  await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: '', chain: '0', task: `model-tests:${providerId}` });
}
