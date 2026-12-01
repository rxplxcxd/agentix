import { listModels } from '../../core/providers/chat';
import { modelCostClass, providerTemplate } from '../../core/providers/registry';
import { estimateTiers, modelRecordFromListing } from '../../core/providers/tiers';
import type { CostClass, ModelCapability, ModelRecord, ProviderConfig } from '../../core/types';
import { browserEndpoint } from './chat';

/** Einheitlicher Katalogeintrag für den Model Hub (Discovery – keine Installation). */
export interface CatalogEntry {
  key: string;
  source: 'openrouter' | 'github-models' | 'huggingface' | 'provider';
  sourceLabel: string;
  providerTemplateId: string | null;
  modelId: string;
  name: string;
  vendor: string;
  version: string | null;
  license: string | null;
  capabilities: ModelCapability[];
  contextWindow: number | null;
  sizeBytes: number | null;
  parameters: string | null;
  quantizations: Array<{ name: string; file: string; bytes: number | null }>;
  runtimes: Array<'hosted' | 'runner-ollama' | 'local-ollama'>;
  hosted: boolean;
  runnerCpuFit: 'yes' | 'tight' | 'no' | 'unknown';
  hardware: string;
  costClass: CostClass;
  pricing: { inputPerMTok: number | null; outputPerMTok: number | null } | null;
  costNote: string;
  description: string | null;
  url: string | null;
  downloads: number | null;
  updatedAt: string | null;
  rateLimitTier: string | null;
}

const RUNNER_RAM = 16 * 1024 ** 3; // GitHub-hosted ubuntu-latest (öffentliche Repos), laut Doku

export function runnerFit(bytes: number | null): CatalogEntry['runnerCpuFit'] {
  if (!bytes) return 'unknown';
  if (bytes * 1.25 < RUNNER_RAM * 0.55) return 'yes';
  if (bytes * 1.2 < RUNNER_RAM * 0.8) return 'tight';
  return 'no';
}

async function getJson(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${new URL(url).hostname}: HTTP ${response.status}`);
  return response.json();
}

/** OpenRouter-Modellliste (öffentlich, mit Preisen). */
export async function openRouterCatalog(): Promise<CatalogEntry[]> {
  const data = await getJson('https://openrouter.ai/api/v1/models');
  return (data.data ?? []).map((item: any): CatalogEntry => {
    const input = item.pricing?.prompt != null ? Number(item.pricing.prompt) * 1e6 : null;
    const output = item.pricing?.completion != null ? Number(item.pricing.completion) * 1e6 : null;
    const params: string[] = item.supported_parameters ?? [];
    const costClass = modelCostClass('openrouter', item.id, { inputPerMTok: input, outputPerMTok: output });
    return {
      key: `openrouter::${item.id}`, source: 'openrouter', sourceLabel: 'OpenRouter', providerTemplateId: 'openrouter', modelId: item.id, name: item.name ?? item.id,
      vendor: String(item.id).split('/')[0], version: item.created ? new Date(item.created * 1000).toISOString().slice(0, 10) : null, license: null,
      capabilities: ['chat', ...(params.includes('tools') ? ['tools' as const] : []), ...(params.includes('reasoning') ? ['reasoning' as const] : []), ...((item.architecture?.input_modalities ?? []).includes('image') ? ['vision' as const] : []), ...((item.context_length ?? 0) >= 100_000 ? ['long-context' as const] : [])],
      contextWindow: item.context_length ?? null, sizeBytes: null, parameters: null, quantizations: [], runtimes: ['hosted'], hosted: true, runnerCpuFit: 'unknown', hardware: 'Beim Anbieter gehostet',
      costClass, pricing: { inputPerMTok: input, outputPerMTok: output },
      costNote: costClass === 'free' ? 'Kostenlos (:free) – 50 Anfragen/Tag ohne gekauftes Guthaben' : `Kostenpflichtig: ${input?.toFixed(2) ?? '?'} $ / ${output?.toFixed(2) ?? '?'} $ pro 1 M Tokens`,
      description: item.description ?? null, url: `https://openrouter.ai/${item.id}`, downloads: null, updatedAt: null, rateLimitTier: null,
    };
  });
}

/** GitHub-Models-Katalog (dokumentierter Endpunkt). */
export async function githubModelsCatalog(token: string | null): Promise<CatalogEntry[]> {
  const data = await getJson('https://models.github.ai/catalog/models', token ? { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } } : undefined);
  return (Array.isArray(data) ? data : []).map((item: any): CatalogEntry => ({
    key: `github-models::${item.id}`, source: 'github-models', sourceLabel: 'GitHub Models', providerTemplateId: 'github-models', modelId: item.id, name: item.name ?? item.id,
    vendor: item.publisher ?? String(item.id).split('/')[0], version: item.version ?? null, license: item.license ?? null,
    capabilities: ['chat', ...((item.capabilities ?? []) as string[]).includes('tool-calling') ? ['tools' as const] : [], ...((item.supported_input_modalities ?? []).includes('image') ? ['vision' as const] : []), ...((item.tags ?? []).includes('reasoning') ? ['reasoning' as const] : [])],
    contextWindow: item.limits?.max_input_tokens ?? null, sizeBytes: null, parameters: null, quantizations: [], runtimes: ['hosted'], hosted: true, runnerCpuFit: 'unknown', hardware: 'Bei GitHub gehostet',
    costClass: 'free-tier', pricing: null, costNote: `Kostenloses Kontingent (Stufe ${item.rate_limit_tier ?? 'unbekannt'}); kostenpflichtig nur mit Paid-Opt-in`,
    description: item.summary ?? null, url: item.html_url ?? null, downloads: null, updatedAt: null, rateLimitTier: item.rate_limit_tier ?? null,
  }));
}

/** Hugging Face Hub: Open-Weights-Modelle; GGUF-Dateien sind über Ollama (hf.co/…) im Runner ausführbar. */
export async function huggingFaceSearch(query: string, options: { ggufOnly: boolean }): Promise<CatalogEntry[]> {
  const params = new URLSearchParams({ search: query, limit: '30', sort: 'downloads', direction: '-1' });
  if (options.ggufOnly) params.append('filter', 'gguf');
  for (const expand of ['downloads', 'likes', 'lastModified', 'pipeline_tag', 'library_name', 'cardData', 'safetensors', 'gguf', 'inferenceProviderMapping', 'tags']) params.append('expand[]', expand);
  const data = await getJson(`https://huggingface.co/api/models?${params}`);
  return (data as any[]).map((item): CatalogEntry => {
    const gguf = item.gguf ?? null;
    const sizeBytes = gguf?.total ? null : item.safetensors?.total ? item.safetensors.total * 2 : null;
    const params = item.safetensors?.total ? `${(item.safetensors.total / 1e9).toFixed(1)} B` : gguf?.total ? `${(gguf.total / 1e9).toFixed(1)} B` : null;
    const hostedProviders = Object.keys(item.inferenceProviderMapping ?? {});
    const tags: string[] = item.tags ?? [];
    return {
      key: `huggingface::${item.id}`, source: 'huggingface', sourceLabel: 'Hugging Face Hub', providerTemplateId: hostedProviders.length ? 'huggingface' : null, modelId: item.id, name: item.id.split('/').pop() ?? item.id,
      vendor: item.id.split('/')[0], version: item.lastModified?.slice(0, 10) ?? null, license: item.cardData?.license ?? tags.find((tag) => tag.startsWith('license:'))?.slice(8) ?? null,
      capabilities: ['chat', ...(tags.some((tag) => /tool|function/.test(tag)) ? ['tools' as const] : []), ...(item.pipeline_tag === 'image-text-to-text' ? ['vision' as const] : [])],
      contextWindow: gguf?.context_length ?? null, sizeBytes, parameters: params, quantizations: [], runtimes: [...(hostedProviders.length ? ['hosted' as const] : []), ...(options.ggufOnly || tags.includes('gguf') ? ['runner-ollama' as const, 'local-ollama' as const] : [])],
      hosted: hostedProviders.length > 0, runnerCpuFit: 'unknown', hardware: params ? `ca. ${params} Parameter` : 'unbekannt',
      costClass: hostedProviders.length ? 'free-tier' : 'local', pricing: null,
      costNote: hostedProviders.length ? `Gehostet bei: ${hostedProviders.join(', ')} (HF-Gratisguthaben, danach kostenpflichtig)` : 'Open Weights – Ausführung im eigenen Runner (keine API-Kosten)',
      description: item.pipeline_tag ?? null, url: `https://huggingface.co/${item.id}`, downloads: item.downloads ?? null, updatedAt: item.lastModified ?? null, rateLimitTier: null,
    };
  });
}

/** Echte GGUF-Dateien eines Repos inkl. Größe (für Quantisierungsauswahl und Hardwareprüfung). */
export async function huggingFaceGgufFiles(repo: string): Promise<CatalogEntry['quantizations']> {
  const files = await getJson(`https://huggingface.co/api/models/${repo}/tree/main?recursive=1`);
  return (files as any[]).filter((file) => file.type === 'file' && String(file.path).toLowerCase().endsWith('.gguf') && !/mmproj/i.test(file.path)).map((file) => {
    const quant = String(file.path).match(/(IQ\d_[A-Z]+|Q\d_K(?:_[SML])?|Q\d_\d|F16|BF16|F32)/i)?.[1]?.toUpperCase() ?? file.path;
    return { name: quant, file: file.path, bytes: file.lfs?.size ?? file.size ?? null };
  }).sort((a, b) => (a.bytes ?? 0) - (b.bytes ?? 0));
}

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
    const record = modelRecordFromListing('ollama-runner', 'ollama-runner', { id: tag, label: `${entry.name}${options.quantization ? ` · ${options.quantization.name}` : ''}`, contextWindow: entry.contextWindow, pricing: null, capabilities: entry.capabilities }, 'huggingface');
    return { ...record, sizeBytes: options.quantization?.bytes ?? null, quantization: options.quantization?.name ?? null, license: entry.license, runtimes: ['runner-ollama'], status: { catalog: true, downloaded: 'no', registered: true, inferenceReady: null } };
  }
  const templateId = entry.providerTemplateId ?? providerId;
  const record = modelRecordFromListing(providerId, templateId, { id: entry.modelId, label: entry.name, contextWindow: entry.contextWindow, pricing: entry.pricing, capabilities: entry.capabilities, rateLimitTier: entry.rateLimitTier }, entry.source === 'openrouter' ? 'openrouter-catalog' : entry.source === 'github-models' ? 'github-models-catalog' : entry.source === 'huggingface' ? 'huggingface' : 'provider');
  return { ...record, license: entry.license, ...estimateTiers(entry.modelId) };
}
