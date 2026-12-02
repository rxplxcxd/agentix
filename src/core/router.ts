import { evaluateCost, fallbackAllowed } from './costPolicy';
import { providerTemplate } from './providers/registry';
import type { ResourceManager } from './resources/manager';
import type { CostPolicy, ModelCapability, ModelRecord, ProviderConfig } from './types';

export type ExecutionEnvironment = 'browser' | 'runner' | 'local';

export interface RouteRequest {
  required: ModelCapability[];
  minContext?: number;
  preferQuality: boolean;
  preferSpeed?: boolean;
  preferredKey?: string | null;
  exclude?: string[];
  /** Nur diese Modelle zulassen (Manual Model Lock). */
  only?: string[] | null;
  environment: ExecutionEnvironment;
  /** Bei automatischem Ersatz (Fallback) gelten strengere Kostenregeln. */
  isFallback?: boolean;
  estimate?: { inputTokens: number; outputTokens: number };
  /** Gemeinsames Sperrbuch: Grund, wenn Anbieter oder Modell gerade gesperrt ist. */
  blocked?: (providerId: string, modelKey: string) => string | null;
}

export interface RouteCandidate { model: ModelRecord; score: number; rejected: string | null }
export interface RouteResult { chosen: ModelRecord | null; candidates: RouteCandidate[]; explanation: string }

/** Kann diese Umgebung den Provider tatsächlich aufrufen? */
export function providerReachable(provider: ProviderConfig, environment: ExecutionEnvironment): string | null {
  const template = providerTemplate(provider.templateId);
  if (!template) return 'Unbekannter Provider-Typ.';
  if (template.id === 'ollama-runner') return environment === 'runner' ? null : 'Nur im Cloud-Runner verfügbar.';
  if (template.id === 'ollama-local') return environment === 'local' ? null : 'Nur mit lokalem PC-Worker verfügbar.';
  if (environment === 'browser') {
    if (template.browserCors === false) return 'Anbieter erlaubt keine direkten Browser-Aufrufe.';
    if (template.keyRequired && !provider.hasBrowserSecret) return 'Kein Schlüssel im Browser-Tresor.';
    return null;
  }
  if (template.runnerBuiltin) return null;
  if (template.keyRequired && !provider.secretName) return 'Kein Runner-Secret hinterlegt.';
  return null;
}

/**
 * Wählt das geeignetste verfügbare Modell. Reihenfolge: Pflichtfähigkeiten → Kostenpolitik → Erreichbarkeit →
 * Ressourcenstatus → Bewertung (Qualität/Geschwindigkeit/Kontingent).
 */
export async function routeModel(models: ModelRecord[], providers: ProviderConfig[], policy: CostPolicy, resources: ResourceManager | null, request: RouteRequest): Promise<RouteResult> {
  const providerById = new Map(providers.map((provider) => [provider.id, provider]));
  const candidates: RouteCandidate[] = [];
  for (const model of models) {
    const provider = providerById.get(model.providerId) ?? null;
    let rejected: string | null = null;
    if (!model.enabled) rejected = 'Modell deaktiviert.';
    else if (model.stale) rejected = 'Vom Anbieter eingestellt oder nicht mehr gelistet.';
    else if (request.exclude?.includes(model.id)) rejected = 'Ausgeschlossen (bereits fehlgeschlagen oder limitiert).';
    else if (request.only && !request.only.includes(model.id)) rejected = 'Manual Model Lock: anderes Modell festgelegt.';
    else if (!provider) rejected = 'Provider nicht eingerichtet.';
    else if (request.blocked?.(model.providerId, model.id)) rejected = `Vorübergehend gesperrt: ${request.blocked(model.providerId, model.id)}`;
    else {
      const missing = request.required.filter((capability) => capability !== 'long-context' && !model.capabilities.includes(capability));
      if (missing.length) rejected = `Fehlende Fähigkeiten: ${missing.join(', ')}.`;
      else if (request.minContext && model.contextWindow != null && model.contextWindow < request.minContext) rejected = `Kontextfenster ${model.contextWindow} < ${request.minContext}.`;
      else {
        const cost = evaluateCost(policy, provider, model.modelId, model.pricing);
        if (!cost.allowed) rejected = cost.reason;
        else if (request.isFallback && !fallbackAllowed(policy, cost)) rejected = 'Kostenpflichtiger automatischer Ersatz ist deaktiviert.';
        // Kostenpflichtige Modelle nie automatisch wählen – nur wenn ausdrücklich gewählt bzw. festgelegt.
        else if (cost.costClass === 'paid' && request.preferredKey !== model.id && !request.only?.includes(model.id)) rejected = 'Kostenpflichtig – wird nur genutzt, wenn du es ausdrücklich wählst.';
        else rejected = providerReachable(provider, request.environment);
      }
    }
    let score = 0;
    if (!rejected && resources) {
      const decision = await resources.check({ providerId: model.providerId, model: model.modelId, estimate: request.estimate ?? { inputTokens: 2000, outputTokens: 1000 }, purpose: 'agent-step', holder: 'router' });
      if (!decision.allowed) rejected = decision.reasons[0] ?? 'Ressource nicht verfügbar.';
      else {
        const ratios = decision.snapshots.map((snapshot) => snapshot.ratio).filter((ratio): ratio is number => ratio != null);
        const headroom = ratios.length ? 1 - Math.max(...ratios) : 0.5;
        score += headroom * 3;
      }
    }
    if (!rejected) {
      score += request.preferQuality ? model.qualityTier * 2 + model.speedTier * 0.5 : model.qualityTier + model.speedTier * (request.preferSpeed ? 2 : 1);
      if (model.lastTest?.ok) score += 1;
      if (model.lastTest && !model.lastTest.ok) score -= 2;
      if (model.costClass === 'local') score -= request.preferQuality ? 3 : 1; // lokale CPU-Modelle sind langsam
      if (request.preferredKey && model.id === request.preferredKey) score += 100;
    }
    candidates.push({ model, score, rejected });
  }
  const usable = candidates.filter((candidate) => !candidate.rejected).sort((a, b) => b.score - a.score);
  const chosen = usable[0]?.model ?? null;
  const explanation = chosen
    ? `${chosen.label} (${chosen.providerId}) gewählt${request.preferredKey && chosen.id !== request.preferredKey ? ' – bevorzugtes Modell nicht verfügbar' : ''}.`
    : `Kein Modell erfüllt die Anforderungen: ${candidates.slice(0, 4).map((candidate) => `${candidate.model.label}: ${candidate.rejected}`).join(' · ') || 'keine Modelle registriert'}`;
  return { chosen, candidates, explanation };
}
