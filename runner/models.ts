import { modelCostClass } from '../src/core/providers/registry';
import { ResourceBlockedError } from '../src/core/resources/manager';
import { budgetAllows, costEur, DEFAULT_BUDGET, priceFor, type BudgetDoc } from '../src/core/budget';
import { isZeroCost } from '../src/core/costPolicy';
import { chat, likelyToolModel, listModels, type ChatMsg, type ChatResponse, type Endpoint, type ToolSchema } from '../src/core/providers/chat';
import { providerTemplate } from '../src/core/providers/registry';
import { modelRecordFromListing } from '../src/core/providers/tiers';
import { ResourceManager, type GuardPurpose, type ResourceEvent } from '../src/core/resources/manager';
import { routeModel, type RouteRequest } from '../src/core/router';
import { DEFAULT_COST_POLICY, DEFAULT_RESOURCE_PROTECTION, type CostPolicy, type ModelRecord, type ProviderConfig, type ResourceProtection } from '../src/core/types';
import type { Repo } from './repo';
import { ensureModel, modelCapabilities } from './ollama';
import { ProviderError } from '../src/core/providers/chat';
import { modelDocId } from '../src/core/types';
import { analyzeFailure, HealthBook, type FailureAnalysis } from '../src/core/providers/health';
import { groupForRole, resolveCollection, type CollectionsDoc } from '../src/core/collections';
import { applyTestResults, runModelTests } from '../src/core/modelTests';

export interface ModelCallInput { messages: ChatMsg[]; tools?: ToolSchema[]; maxTokens?: number; temperature?: number; reasoningEffort?: 'low' | 'medium' | 'high' | null; signal?: AbortSignal }

/**
 * Einziger Zugang des Orchestrators zu Modellen. Jeder Aufruf läuft über den Resource Manager.
 * Rohe Endpunkte werden nicht nach außen gegeben.
 */
export class ModelHub {
  readonly resources: ResourceManager;
  private policy: CostPolicy = DEFAULT_COST_POLICY;
  private protection: ResourceProtection = DEFAULT_RESOURCE_PROTECTION;
  providers: ProviderConfig[] = [];
  models: ModelRecord[] = [];

  private prepared = new Set<string>();
  /** Gemeinsames Sperrbuch (meta/providerHealth) – von Browser und allen Workern genutzt. */
  health = new HealthBook();
  private collections: CollectionsDoc | null = null;
  private groups: Record<string, string> = {};
  onFailureAnalysis: (model: ModelRecord, analysis: FailureAnalysis) => void = () => undefined;
  cacheDir: string | null = null;
  onStatus: (text: string) => void = () => undefined;

  constructor(private repo: Repo, private secrets: Record<string, string>, private environment: 'runner' | 'local', onResourceEvent: (event: ResourceEvent) => void) {
    this.resources = new ResourceManager({
      ledger: repo.ledger(), getPolicy: () => this.policy, getProtection: () => this.protection,
      getProvider: (id) => this.providers.find((item) => item.id === id) ?? null,
      getModel: (providerId, model) => this.models.find((item) => item.providerId === providerId && item.modelId === model) ?? null,
      onEvent: onResourceEvent,
    });
  }

  async load() {
    const [settings, providers, models] = await Promise.all([this.repo.settings(), this.repo.providers(), this.repo.models()]);
    this.policy = { ...DEFAULT_COST_POLICY, ...(settings?.costPolicy ?? {}) };
    // Zero-Cost-Grundeinstellungen sind nicht abschaltbar, solange zeroCostMode aktiv ist.
    if (this.policy.zeroCostMode) Object.assign(this.policy, { policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false });
    this.policy.spentEur = (await this.repo.store.get<BudgetDoc>(this.repo.path('meta', 'budget')).catch(() => null))?.data.spentEur ?? 0;
    this.protection = { ...DEFAULT_RESOURCE_PROTECTION, ...(settings?.resourceProtection ?? {}), thresholds: { ...DEFAULT_RESOURCE_PROTECTION.thresholds, ...(settings?.resourceProtection?.thresholds ?? {}) } };
    this.providers = providers.filter((provider) => this.endpointReason(provider) === null);
    // Ältere Einträge (vor 2.5, ohne Fähigkeitsnachweis) kennen Tool Calling bei Groq/Mistral/NVIDIA usw. nicht –
    // Schätzung nach Modellfamilie ergänzen, damit Agenten Ersatzmodelle finden. Ein späterer Test bestätigt oder widerlegt.
    this.models = models.filter((model) => model.enabled && !model.stale).map((model) => (!model.capEvidence && !model.capabilities.includes('tools') && model.runtimes.includes('hosted') && likelyToolModel(model.modelId)
      ? { ...model, capabilities: [...model.capabilities, 'tools'], capEvidence: { tools: { state: 'yes', source: 'heuristic', note: 'Modellfamilie' } } } : model));
    const healthDoc = await this.repo.store.get<{ entries?: Record<string, never> }>(this.repo.path('meta', 'providerHealth')).catch(() => null);
    this.health = new HealthBook(healthDoc?.data ?? null);
    this.collections = (await this.repo.store.get<CollectionsDoc>(this.repo.path('meta', 'collections')).catch(() => null))?.data ?? null;
    this.groups = (settings as { agentGroups?: Record<string, string> } | null)?.agentGroups ?? {};
    await this.discoverMissingModels();
    return { policy: this.policy, protection: this.protection, settings };
  }

  getPolicy() { return this.policy; }
  getProtection() { return this.protection; }

  private secretFor(provider: ProviderConfig): string | null {
    const template = providerTemplate(provider.templateId);
    if (!template?.keyRequired) return null;
    if (template.id === 'github-models') return this.secrets.GITHUB_MODELS_TOKEN || this.secrets.GITHUB_TOKEN || null;
    return provider.secretName ? this.secrets[provider.secretName] ?? null : null;
  }

  /** Grund, warum der Provider hier nicht nutzbar ist, oder null. */
  endpointReason(provider: ProviderConfig): string | null {
    const template = providerTemplate(provider.templateId);
    if (!template) return 'unbekannter Provider-Typ';
    if (!provider.enabled) return 'deaktiviert';
    if (template.id === 'ollama-runner' && this.environment !== 'runner') return 'nur im Cloud-Runner';
    if (template.id === 'ollama-local' && this.environment !== 'local') return 'nur auf dem lokalen Worker';
    if (template.keyRequired && !this.secretFor(provider)) return 'kein Schlüssel in dieser Umgebung';
    if ((provider.baseUrl || template.baseUrl).includes('{account}')) return 'Account-ID fehlt';
    if (template.id === 'custom' || provider.templateId.startsWith('custom')) {
      const url = provider.baseUrl;
      const isLocalTest = process.env.AGENTIX_ALLOW_TEST_PROVIDER === '1' && /^http:\/\/127\.0\.0\.1:\d+/.test(url);
      if (!isLocalTest && !/^https:\/\//.test(url)) return 'eigener Endpunkt muss HTTPS sein';
    }
    return null;
  }

  private endpoint(provider: ProviderConfig): Endpoint {
    const template = providerTemplate(provider.templateId)!;
    return { template, baseUrl: (provider.baseUrl || template.baseUrl).replace(/\/$/, ''), apiKey: this.secretFor(provider) };
  }

  /** Registriert Modelle für Provider ohne Modellliste (z. B. GitHub Models im Runner per Katalog). */
  private async discoverMissingModels() {
    for (const provider of this.providers) {
      if (this.models.some((model) => model.providerId === provider.id)) continue;
      const template = providerTemplate(provider.templateId)!;
      try {
        const listed = await listModels(this.endpoint(provider));
        const records = listed.slice(0, 200).map((item) => modelRecordFromListing(provider.id, provider.templateId, item, template.id === 'github-models' ? 'github-models-catalog' : 'provider'));
        this.models.push(...records.filter((record) => record.costClass !== 'paid'));
      } catch {
        for (const id of template.suggestedModels) this.models.push(modelRecordFromListing(provider.id, provider.templateId, { id, label: id, contextWindow: null, pricing: null, capabilities: ['tools'] }, 'manual'));
      }
    }
  }

  route(request: Omit<RouteRequest, 'environment'>) {
    return routeModel(this.models, this.providers, this.policy, this.resources, { ...request, environment: this.environment, blocked: (providerId, modelKey) => this.health.blocked(providerId, modelKey) });
  }

  /**
   * Modellgruppe einer Agentenrolle (Sammlung) und die Fallback-Gruppe – jeweils als Modell-Keys.
   * Leer, wenn keine Gruppe festgelegt ist (dann wählt der Router aus allen kostenlosen Modellen).
   */
  groupKeys(role: string): { group: string[] | null; fallback: string[] | null; names: { group: string | null; fallback: string | null } } {
    const items = this.collections?.items ?? [];
    const context = { providers: this.providers, blocked: (providerId: string, modelKey: string) => this.health.blocked(providerId, modelKey) };
    const resolve = (id: string | null | undefined) => { const collection = id ? items.find((item) => item.id === id) : null; return collection ? { keys: resolveCollection(collection, this.models, context).map((model) => model.id), name: collection.name } : null; };
    const group = resolve(groupForRole(role, this.groups));
    const fallback = resolve(this.groups.fallback);
    return { group: group?.keys ?? null, fallback: fallback?.keys ?? null, names: { group: group?.name ?? null, fallback: fallback?.name ?? null } };
  }

  /**
   * Worker-Sonderaufgabe für Anbieter ohne Browser-Zugriff: Modellliste synchronisieren und die wichtigsten Modelle
   * standardisiert testen (Text, Streaming, Tool Calling, JSON). Ergebnisse landen mit Quelle „runner“ im Modell.
   */
  async syncAndTest(providerId: string, limit = 6): Promise<string> {
    const provider = this.providers.find((item) => item.id === providerId);
    if (!provider) return `Anbieter ${providerId} hier nicht nutzbar.`;
    const endpoint = this.endpoint(provider);
    const template = providerTemplate(provider.templateId)!;
    let listed: ModelRecord[] = [];
    try { listed = (await listModels(endpoint)).map((item) => modelRecordFromListing(provider.id, provider.templateId, item, 'provider')).filter((record) => record.costClass !== 'paid'); }
    catch { listed = template.suggestedModels.map((id) => modelRecordFromListing(provider.id, provider.templateId, { id, label: id, contextWindow: null, pricing: null, capabilities: ['chat', 'tools'], heuristicCaps: ['tools'] }, 'manual')); }
    const existing = new Map((await this.repo.models()).filter((model) => model.providerId === provider.id).map((model) => [model.id, model]));
    const writes = listed.slice(0, 300).filter((record) => !existing.has(record.id)).map((record) => ({ type: 'set' as const, path: this.repo.path('models', modelDocId(record.id)), data: record as unknown as Record<string, unknown> }));
    if (writes.length) await this.repo.store.commit(writes);
    const pool = [...listed.map((record) => existing.get(record.id) ?? record)];
    const ordered = [...pool.filter((model) => template.suggestedModels.includes(model.modelId)), ...pool.filter((model) => !template.suggestedModels.includes(model.modelId) && model.capabilities.includes('tools'))].slice(0, limit);
    const lines: string[] = [];
    for (const model of ordered) {
      const guarded: typeof chat = (target, request) => this.resources.guard({ providerId: model.providerId, model: model.modelId, estimate: { inputTokens: 80, outputTokens: request.maxTokens ?? 40 }, purpose: 'test', holder: 'model-test' }, () => chat(target, request));
      const results = await runModelTests(endpoint, model, { call: guarded });
      const patch = applyTestResults(model, results, 'runner');
      await this.repo.store.commit([{ type: 'update', path: this.repo.path('models', modelDocId(model.id)), data: { ...patch, 'status.inferenceReady': results.some((item) => item.id === 'text' && item.ok), updatedAt: new Date().toISOString() } as Record<string, unknown> }]);
      lines.push(`${model.modelId}: ${results.map((item) => `${item.id} ${item.ok ? 'ok' : item.skipped ? '–' : 'fehlgeschlagen'}`).join(', ')}`);
    }
    return `${template.label}: ${writes.length} neue Modelle, ${ordered.length} getestet.\n${lines.join('\n')}`;
  }

  modelByKey(key: string | null) { return key ? this.models.find((model) => model.id === key) ?? null : null; }

  async chat(model: ModelRecord, input: ModelCallInput, guard: { purpose: GuardPurpose; holder: string; estimate: { inputTokens: number; outputTokens: number } }): Promise<ChatResponse> {
    const provider = this.providers.find((item) => item.id === model.providerId);
    if (!provider) throw new Error(`Provider ${model.providerId} ist in dieser Umgebung nicht verfügbar.`);
    const endpoint = this.endpoint(provider);
    // Open-Weights im Runner: Gewichte erst bei Bedarf laden (Katalog → Download → Cache → Registrierung → Inferenz).
    if (provider.templateId === 'ollama-runner' && !this.prepared.has(model.id)) {
      if (!this.cacheDir) throw new Error('Kein Werkzeug-Cache für Ollama konfiguriert.');
      const downloaded = await ensureModel(this.cacheDir, model.modelId, this.onStatus);
      this.prepared.add(model.id);
      const caps = await modelCapabilities(model.modelId);
      if (caps && !caps.includes('tools')) model.capabilities = model.capabilities.filter((cap) => cap !== 'tools');
      await this.repo.store.commit([{ type: 'update', path: this.repo.path('models', modelDocId(model.id)), data: { 'status.downloaded': 'runner-cache', ...(caps ? { capabilities: model.capabilities, 'status.inferenceReady': true } : {}), updatedAt: new Date().toISOString() } }]).catch(() => undefined);
      void downloaded;
    }
    if (provider.templateId === 'ollama-runner' && input.tools?.length && !model.capabilities.includes('tools')) {
      throw new ProviderError(`${model.label} unterstützt laut Ollama kein Tool Calling.`, 'unsupported');
    }
    // Kostenpflichtig: Höchstkosten dieses Aufrufs müssen ins Restbudget passen (sonst kein Aufruf).
    const paid = modelCostClass(provider.templateId, model.modelId, model.pricing) === 'paid';
    const price = paid ? priceFor(provider.templateId, model.modelId, model.pricing) : null;
    const rate = this.policy.usdToEur ?? DEFAULT_BUDGET.usdToEur;
    if (paid) {
      const worst = price ? costEur({ inputTokens: guard.estimate.inputTokens, outputTokens: input.maxTokens ?? guard.estimate.outputTokens }, price, rate) : null;
      const check = budgetAllows({ limitEur: this.policy.budgetEur ?? null, usdToEur: rate }, this.policy.spentEur ?? 0, worst);
      if (isZeroCost(this.policy) || !check.allowed) throw new ResourceBlockedError({ allowed: false, level: 'blocked', code: 'budget', reasons: [isZeroCost(this.policy) ? 'Kostenpflichtige Modelle sind ausgeschaltet.' : check.reason], cost: null, snapshots: [], resumeAt: null } as never);
    }
    try {
      const response = await this.resources.guard({ providerId: model.providerId, model: model.modelId, estimate: guard.estimate, purpose: guard.purpose, holder: guard.holder }, () => chat(endpoint, {
        model: model.modelId, messages: input.messages, tools: input.tools, maxTokens: input.maxTokens, temperature: input.temperature, reasoningEffort: input.reasoningEffort ?? undefined, signal: input.signal,
      }));
      this.health.success(model.providerId, model.id);
      void this.saveHealth();
      if (paid && price) {
        // Verbrauch buchen: gesamt und je Auftrag (Auftrags-ID aus dem Halter, z. B. „relay:run_…“).
        const eur = costEur(response.usage, price, rate);
        this.policy.spentEur = (this.policy.spentEur ?? 0) + eur;
        const runId = guard.holder.match(/run_[\w-]+/)?.[0];
        await this.repo.store.commit([{ type: 'update', path: this.repo.path('meta', 'budget'), data: { updatedAt: new Date().toISOString() }, increments: { spentEur: eur, ...(runId ? { [`byRun.${runId}`]: eur } : {}) } }]).catch(() => undefined);
        if (runId) await this.repo.store.commit([{ type: 'update', path: this.repo.path('runs', runId), data: {}, increments: { costEur: eur } }]).catch(() => undefined);
      }
      // Groq & Co. melden die Token-Grenze pro Minute im Header – merken, damit Anfragen von vornherein passen.
      if (response.rateLimit?.limitTokens && response.rateLimit.limitTokens < 200_000) void this.learnTokenBudget(model, response.rateLimit.limitTokens, 'x-ratelimit-limit-tokens');
      return response;
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'too-large' && error.tokenLimit) void this.learnTokenBudget(model, error.tokenLimit, `HTTP ${error.status ?? 413}`);
      const template = providerTemplate(provider.templateId);
      const analysis = analyzeFailure(error, { dailyResetTimeZone: template?.dailyResetTimeZone ?? null, accountWideDaily: template?.accountWideDailyLimit ?? false, failures: this.health.failures(model.providerId, model.id) + 1 });
      this.health.record(analysis, model.providerId, model.id);
      if (analysis.markModelStale) {
        this.models = this.models.filter((item) => item.id !== model.id);
        await this.repo.store.commit([{ type: 'update', path: this.repo.path('models', modelDocId(model.id)), data: { lastTest: { at: new Date().toISOString(), ok: false, message: 'HTTP 404: Modell-ID beim Anbieter nicht mehr vorhanden.' }, enabled: false, updatedAt: new Date().toISOString() } }]).catch(() => undefined);
      }
      this.onFailureAnalysis(model, analysis);
      void this.saveHealth();
      throw error;
    }
  }

  /** Token-Grenze pro Minute eines Modells (null = unbekannt bzw. großzügig). */
  tokenBudget(model: ModelRecord): number | null {
    const provider = this.providers.find((item) => item.id === model.providerId);
    // Groq-Gratisplan: 6–12 K Tokens/Minute je Modell (konsole.groq.com/settings/limits) – bis zur ersten Messung vorsichtig 6 K.
    const fallback = provider?.templateId === 'groq' ? 6000 : null;
    const known = this.budgets.get(model.id) ?? model.tokenBudget?.perMinute ?? fallback;
    return known && known < 200_000 ? known : null;
  }
  private budgets = new Map<string, number>();
  async learnTokenBudget(model: ModelRecord, perMinute: number, source: string) {
    if (this.budgets.get(model.id) === perMinute || (!this.budgets.has(model.id) && model.tokenBudget?.perMinute === perMinute)) return;
    this.budgets.set(model.id, perMinute);
    model.tokenBudget = { perMinute, source, at: new Date().toISOString() };
    await this.repo.store.commit([{ type: 'update', path: this.repo.path('models', modelDocId(model.id)), data: { tokenBudget: model.tokenBudget } }]).catch(() => undefined);
  }

  /** Geänderte Sperren gebündelt speichern (Merge – mehrere Worker überschreiben sich nicht gegenseitig). */
  private saving: Promise<void> = Promise.resolve();
  saveHealth() {
    const patch = this.health.takeDirty();
    if (!Object.keys(patch).length) return this.saving;
    this.saving = this.saving.then(() => this.repo.store.commit([{ type: 'update', path: this.repo.path('meta', 'providerHealth'), data: patch }])).catch(() => undefined);
    return this.saving;
  }
}

/** Grobe, konservative Token-Schätzung (≈ 3,5 Zeichen pro Token). */
export function estimateTokens(value: unknown) { return Math.ceil(JSON.stringify(value ?? '').length / 3.5); }
