import { listModels } from '../../core/providers/chat';
import { modelCostClass, providerTemplate } from '../../core/providers/registry';
import type { CatalogEntry } from '../../core/catalog';
export * from '../../core/catalog';
import { estimateTiers, modelRecordFromListing } from '../../core/providers/tiers';
import type { ModelCapability, ModelRecord, ProviderConfig } from '../../core/types';
import { browserEndpoint } from './chat';

/** Modellliste eines eingerichteten Providers (live, mit Schlüssel aus dem Tresor). */
export async function providerCatalog(provider: ProviderConfig): Promise<CatalogEntry[]> {
  const template = providerTemplate(provider.templateId)!;
  const listed = await listModels(browserEndpoint(provider));
  return listed.map((item): CatalogEntry => {
    const costClass = modelCostClass(provider.templateId, item.id, item.pricing);
    return {
      key: `${provider.id}::${item.id}`, source: 'provider', sourceLabel: template.label, providerTemplateId: provider.templateId, modelId: item.id, name: item.label || item.id, vendor: template.label, version: null, license: null,
      capabilities: item.capabilities.filter((cap): cap is ModelCapability => ['chat', 'tools', 'vision', 'reasoning'].includes(cap)), contextWindow: item.contextWindow, sizeBytes: null, parameters: null, quantizations: [],
      runtimes: ['hosted'], hosted: true, runnerCpuFit: 'unknown', hardware: 'Beim Anbieter gehostet', costClass, pricing: item.pricing,
      costNote: costClass === 'paid' ? 'Kostenpflichtig – im Zero-Cost-Modus blockiert' : template.freeTierSummary, description: item.description, url: template.docsUrl, downloads: null, updatedAt: null, rateLimitTier: null,
    };
  });
}

/** Registrierung = Eintrag in models/{id}; Installation erfolgt erst in der ausführenden Umgebung. */
export function recordFromCatalog(entry: CatalogEntry, providerId: string, options: { runtime?: 'hosted' | 'runner-ollama'; quantization?: { name: string; file: string; bytes: number | null } } = {}): ModelRecord {
  if (options.runtime === 'runner-ollama') {
    const tag = options.quantization ? `hf.co/${entry.modelId}:${options.quantization.name}` : `hf.co/${entry.modelId}`;
    // Tool-Fähigkeit wird hier nur vermutet (Modellfamilie) und vom Runner nach dem Download per /api/show verifiziert.
    const toolFamily = /qwen2\.5|qwen3|llama-?3\.[123]|mistral|hermes|granite|functionary|phi-?4/i.test(entry.modelId);
    const record = modelRecordFromListing('ollama-runner', 'ollama-runner', { id: tag, label: `${entry.name}${options.quantization ? ` · ${options.quantization.name}` : ''}`, contextWindow: Math.min(entry.contextWindow ?? 16_384, 16_384), pricing: null, capabilities: [...entry.capabilities, ...(toolFamily ? ['tools' as const] : [])] }, 'huggingface');
    return { ...record, sizeBytes: options.quantization?.bytes ?? null, quantization: options.quantization?.name ?? null, license: entry.license, runtimes: ['runner-ollama'], status: { catalog: true, downloaded: 'no', registered: true, inferenceReady: null } };
  }
  const templateId = entry.providerTemplateId ?? providerId;
  const record = modelRecordFromListing(providerId, templateId, { id: entry.modelId, label: entry.name, contextWindow: entry.contextWindow, pricing: entry.pricing, capabilities: entry.capabilities, rateLimitTier: entry.rateLimitTier }, entry.source === 'openrouter' ? 'openrouter-catalog' : entry.source === 'github-models' ? 'github-models-catalog' : entry.source === 'huggingface' ? 'huggingface' : 'provider');
  return { ...record, license: entry.license, ...estimateTiers(entry.modelId) };
}
