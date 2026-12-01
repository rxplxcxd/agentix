/**
 * Modellsammlungen: benannte Modellgruppen, gespeichert in meta/collections.
 * - statisch: genau die Modelle zum Zeitpunkt der Erstellung (plus manuelle Änderungen)
 * - dynamisch: Filter werden bei jeder Verwendung neu ausgewertet – neu entdeckte passende Modelle kommen automatisch hinzu
 * Sammlungen dienen als Modellgruppen für Agentenrollen und als Fallback-Gruppe.
 */
import { capabilityState } from './modelTests';
import { providerTemplate } from './providers/registry';
import type { ModelCapability, ModelRecord, ProviderConfig } from './types';

export interface ModelFilter {
  query?: string;
  providers?: string[];
  freeOnly?: boolean;
  /** Alle genannten Fähigkeiten müssen vorhanden (und nicht durch Test widerlegt) sein. */
  caps?: ModelCapability[];
  /** Fähigkeiten nur zählen, wenn durch Test bestätigt. */
  testedOnly?: boolean;
  minContext?: number | null;
  minSpeed?: number | null;
  minQuality?: number | null;
  /** Nur Anbieter, die ohne Kreditkarte nutzbar sind (laut Registry). */
  noCard?: boolean;
  /** Nur aktuell nicht gesperrte Modelle (Sperrbuch). */
  reachableOnly?: boolean;
  /** Nur Modelle mit letztem erfolgreichem Test. */
  testedOk?: boolean;
}

export interface ModelCollection {
  id: string;
  name: string;
  description: string;
  mode: 'static' | 'dynamic';
  filter: ModelFilter;
  /** Statisch: Mitglieder. Dynamisch: zusätzlich manuell hinzugefügte Modelle. */
  include: string[];
  exclude: string[];
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CollectionsDoc { items: ModelCollection[]; updatedAt: string | null }

/** Rollen, denen eine Sammlung zugeordnet werden kann. */
export const AGENT_ROLES = ['main', 'coding', 'research', 'reasoning', 'vision', 'subagent', 'summary', 'debugging', 'fallback'] as const;
export type AgentGroupRole = (typeof AGENT_ROLES)[number];
export const ROLE_LABEL: Record<AgentGroupRole, string> = { main: 'Hauptagent', coding: 'Coding-Agent', research: 'Research-Agent', reasoning: 'Reasoning-Agent', vision: 'Vision-Agent', subagent: 'Subagenten', summary: 'Zusammenfassungen', debugging: 'Fehleranalyse', fallback: 'Fallback' };

/** Anbieter, die laut Registry ohne Kreditkarte kostenlos nutzbar sind. */
const NO_CARD = new Set(['openrouter', 'gemini', 'groq', 'mistral', 'huggingface', 'ollama-cloud', 'ollama-runner', 'ollama-local', 'nvidia', 'ovhcloud', 'zai', 'cloudflare', 'cohere', 'sambanova']);

export interface FilterContext { providers: ProviderConfig[]; blocked?: (providerId: string, modelKey: string) => string | null }

export function matchesFilter(model: ModelRecord, filter: ModelFilter, context: FilterContext): boolean {
  if (!model.enabled || model.stale) return false;
  const provider = context.providers.find((item) => item.id === model.providerId);
  const templateId = provider?.templateId ?? model.providerId;
  if (filter.providers?.length && !filter.providers.includes(model.providerId) && !filter.providers.includes(templateId)) return false;
  // Kostenlos: laut Katalog kostenlos – oder vom Nutzer für diesen Anbieter ausdrücklich als kostenlos bestätigt (nie bei „paid“).
  if (filter.freeOnly && !(['free', 'free-tier', 'local'].includes(model.costClass) || (model.costClass === 'unknown' && provider?.freeConfirmed))) return false;
  if (filter.noCard && !NO_CARD.has(templateId)) return false;
  if (filter.minContext && (model.contextWindow ?? 0) < filter.minContext) return false;
  if (filter.minSpeed && model.speedTier < filter.minSpeed) return false;
  if (filter.minQuality && model.qualityTier < filter.minQuality) return false;
  if (filter.testedOk && !model.lastTest?.ok) return false;
  if (filter.reachableOnly && context.blocked?.(model.providerId, model.id)) return false;
  for (const cap of filter.caps ?? []) {
    const state = capabilityState(model, cap);
    if (state.state !== 'yes') return false;
    if (filter.testedOnly && state.source !== 'tested') return false;
  }
  if (filter.query) {
    const haystack = `${model.label} ${model.modelId} ${model.providerId} ${providerTemplate(templateId)?.label ?? ''}`.toLowerCase();
    if (!filter.query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word))) return false;
  }
  return true;
}

export function filterModels(models: ModelRecord[], filter: ModelFilter, context: FilterContext) { return models.filter((model) => matchesFilter(model, filter, context)); }

/** Aktuelle Mitglieder einer Sammlung (Modell-Keys, nur existierende Modelle). */
export function resolveCollection(collection: ModelCollection, models: ModelRecord[], context: FilterContext): ModelRecord[] {
  const byKey = new Map(models.map((model) => [model.id, model]));
  const keys = new Set<string>(collection.include);
  if (collection.mode === 'dynamic') for (const model of filterModels(models, collection.filter, context)) keys.add(model.id);
  for (const key of collection.exclude) keys.delete(key);
  return [...keys].map((key) => byKey.get(key)).filter((model): model is ModelRecord => Boolean(model && model.enabled && !model.stale));
}

export function describeFilter(filter: ModelFilter): string {
  const parts: string[] = [];
  if (filter.freeOnly) parts.push('kostenlos');
  if (filter.noCard) parts.push('ohne Kreditkarte');
  for (const cap of filter.caps ?? []) parts.push(CAP_LABEL[cap]);
  if (filter.testedOnly) parts.push('getestet');
  if (filter.minContext) parts.push(`≥ ${Math.round(filter.minContext / 1000)}K Kontext`);
  if (filter.minSpeed) parts.push('schnell');
  if (filter.reachableOnly) parts.push('erreichbar');
  if (filter.providers?.length) parts.push(filter.providers.join(', '));
  if (filter.query) parts.push(`„${filter.query}“`);
  return parts.join(' · ') || 'alle Modelle';
}

export const CAP_LABEL: Record<ModelCapability, string> = {
  chat: 'Chat', tools: 'Tool Calling', vision: 'Bildverständnis', reasoning: 'Reasoning', json: 'JSON/strukturiert', 'long-context': 'Großer Kontext', code: 'Coding', streaming: 'Streaming',
  'image-generation': 'Bildgenerierung', 'image-editing': 'Bildbearbeitung', 'audio-input': 'Audioeingabe', 'audio-output': 'Audioausgabe', 'video-input': 'Videoverständnis', embeddings: 'Embeddings', 'web-search': 'Websuche',
};

/** Vorlagen für einen Klick („Alle kostenlosen Modelle mit Tool Calling“ usw.) – immer dynamisch. */
export const COLLECTION_PRESETS: Array<{ name: string; description: string; filter: ModelFilter }> = [
  { name: 'Kostenlos + Tool Calling', description: 'Alle kostenlosen Modelle, die Werkzeuge aufrufen können – ideal als Agenten-Fallback.', filter: { freeOnly: true, caps: ['tools'] } },
  { name: 'Kostenlos + Tool Calling (getestet)', description: 'Nur Modelle, deren Tool Calling ein echter Test bestätigt hat.', filter: { freeOnly: true, caps: ['tools'], testedOnly: true } },
  { name: 'Kostenlose Coding-Modelle', description: 'Kostenlos, Tool Calling, Coding-Schwerpunkt.', filter: { freeOnly: true, caps: ['tools', 'code'] } },
  { name: 'Kostenloses Reasoning', description: 'Kostenlose Modelle mit Reasoning.', filter: { freeOnly: true, caps: ['reasoning'] } },
  { name: 'Bildverständnis', description: 'Kostenlose Modelle, die Bilder verstehen.', filter: { freeOnly: true, caps: ['vision'] } },
  { name: 'Bildgenerierung', description: 'Kostenlose Modelle, die Bilder erzeugen.', filter: { freeOnly: true, caps: ['image-generation'] } },
  { name: 'Bildbearbeitung', description: 'Kostenlose Modelle, die Bilder bearbeiten.', filter: { freeOnly: true, caps: ['image-editing'] } },
  { name: 'Großer Kontext', description: 'Kostenlos, mindestens 128K Kontext, Tool Calling.', filter: { freeOnly: true, caps: ['tools'], minContext: 128_000 } },
  { name: 'Schnelle Modelle', description: 'Kostenlose Modelle mit hoher Geschwindigkeit.', filter: { freeOnly: true, minSpeed: 4 } },
  { name: 'Alle OpenRouter-Modelle (kostenlos)', description: 'Alle kostenlosen OpenRouter-Modelle.', filter: { freeOnly: true, providers: ['openrouter'] } },
];

/** Welche Gruppe passt zu Rolle bzw. Auftrag? Agentenrolle direkt, sonst Hauptagent. */
export function groupForRole(role: string, groups: Partial<Record<AgentGroupRole, string>> | undefined): string | null {
  if (!groups) return null;
  const mapped: Record<string, AgentGroupRole> = { main: 'main', coding: 'coding', testing: 'coding', architecture: 'reasoning', research: 'research', design: 'vision', asset: 'vision', documentation: 'summary', qa: 'debugging' };
  const role2 = mapped[role] ?? 'subagent';
  return groups[role2] ?? (role !== 'main' ? groups.subagent ?? null : null) ?? null;
}

export function exportCollections(items: ModelCollection[]): string { return JSON.stringify({ format: 'agentix.collections/v1', items }, null, 2); }

export function importCollections(text: string, makeId: () => string): ModelCollection[] {
  const data = JSON.parse(text) as { format?: string; items?: unknown[] };
  if (data.format !== 'agentix.collections/v1' || !Array.isArray(data.items)) throw new Error('Keine Agentix-Sammlungsdatei (agentix.collections/v1).');
  const now = new Date().toISOString();
  return data.items.slice(0, 200).map((raw) => {
    const item = raw as Partial<ModelCollection>;
    return { id: makeId(), name: String(item.name ?? 'Importiert').slice(0, 80), description: String(item.description ?? '').slice(0, 400), mode: item.mode === 'static' ? 'static' : 'dynamic', filter: (item.filter ?? {}) as ModelFilter, include: (item.include ?? []).map(String).slice(0, 500), exclude: (item.exclude ?? []).map(String).slice(0, 500), favorite: Boolean(item.favorite), createdAt: now, updatedAt: now };
  });
}
