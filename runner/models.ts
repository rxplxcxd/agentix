import { chat, listModels, type ChatMsg, type ChatResponse, type Endpoint, type ToolSchema } from '../src/core/providers/chat';
import { providerTemplate } from '../src/core/providers/registry';
import { modelRecordFromListing } from '../src/core/providers/tiers';
import { ResourceManager, type GuardPurpose, type ResourceEvent } from '../src/core/resources/manager';
import { routeModel, type RouteRequest } from '../src/core/router';
import { DEFAULT_COST_POLICY, DEFAULT_RESOURCE_PROTECTION, type CostPolicy, type ModelRecord, type ProviderConfig, type ResourceProtection } from '../src/core/types';
import type { Repo } from './repo';
import { ensureModel, modelCapabilities } from './ollama';
import { ProviderError } from '../src/core/providers/chat';
import { modelDocId } from '../src/core/types';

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
    this.protection = { ...DEFAULT_RESOURCE_PROTECTION, ...(settings?.resourceProtection ?? {}), thresholds: { ...DEFAULT_RESOURCE_PROTECTION.thresholds, ...(settings?.resourceProtection?.thresholds ?? {}) } };
    this.providers = providers.filter((provider) => this.endpointReason(provider) === null);
    this.models = models.filter((model) => model.enabled);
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
    return routeModel(this.models, this.providers, this.policy, this.resources, { ...request, environment: this.environment });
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
    return this.resources.guard({ providerId: model.providerId, model: model.modelId, estimate: guard.estimate, purpose: guard.purpose, holder: guard.holder }, () => chat(endpoint, {
      model: model.modelId, messages: input.messages, tools: input.tools, maxTokens: input.maxTokens, temperature: input.temperature, reasoningEffort: input.reasoningEffort ?? undefined, signal: input.signal,
    }));
  }
}

/** Grobe, konservative Token-Schätzung (≈ 3,5 Zeichen pro Token). */
export function estimateTokens(value: unknown) { return Math.ceil(JSON.stringify(value ?? '').length / 3.5); }
