import type { ModelCapability, ModelRecord } from '../types';
import { modelCostClass, providerTemplate } from './registry';
import { modelKey, nowIso } from '../types';

/**
 * Heuristische Einordnung (1–5) für das Routing, falls der Anbieter keine Bewertung liefert.
 * Wird in der UI als „heuristisch“ gekennzeichnet.
 */
export function estimateTiers(modelId: string): { qualityTier: 1 | 2 | 3 | 4 | 5; speedTier: 1 | 2 | 3 | 4 | 5 } {
  const id = modelId.toLowerCase();
  const size = Number(id.match(/(\d+(?:\.\d+)?)b\b/)?.[1] ?? NaN);
  if (/nano|tiny|0\.5b|1b\b|1\.5b|lite/.test(id) || (size && size <= 2)) return { qualityTier: 1, speedTier: 5 };
  if (/mini|small|flash|haiku|3b\b|4b\b|7b\b|8b\b|9b\b/.test(id) || (size && size <= 12)) return { qualityTier: 2, speedTier: 4 };
  if (/70b|72b|120b|235b|405b|r1|v3|large|pro|gpt-4\.1$|gpt-4o$|gpt-5|o3|o4|opus|sonnet|maverick|kimi-k2|qwen3-coder|glm-4\.5|glm-4\.6/.test(id) || (size && size >= 60)) return { qualityTier: 4, speedTier: 2 };
  return { qualityTier: 3, speedTier: 3 };
}

export function modelRecordFromListing(providerId: string, templateId: string, listing: { id: string; label: string; contextWindow: number | null; pricing: { inputPerMTok: number | null; outputPerMTok: number | null } | null; capabilities: string[]; rateLimitTier?: string | null; heuristicCaps?: string[] }, source: ModelRecord['source']): ModelRecord {
  const template = providerTemplate(templateId);
  const tiers = estimateTiers(listing.id);
  const known: ModelCapability[] = ['chat', 'tools', 'vision', 'reasoning', 'json', 'long-context', 'code', 'streaming', 'image-generation', 'image-editing', 'audio-input', 'audio-output', 'video-input', 'embeddings', 'web-search'];
  const capabilities = [...new Set(listing.capabilities.filter((cap): cap is ModelCapability => (known as string[]).includes(cap)))] as ModelCapability[];
  if (!capabilities.length) capabilities.push('chat');
  if ((listing.contextWindow ?? 0) >= 100_000 && !capabilities.includes('long-context')) capabilities.push('long-context');
  const capEvidence: NonNullable<ModelRecord['capEvidence']> = {};
  for (const cap of capabilities) capEvidence[cap] = { state: 'yes', source: listing.heuristicCaps?.includes(cap) ? 'heuristic' : 'declared' };
  return {
    id: modelKey(providerId, listing.id), providerId, modelId: listing.id, label: listing.label || listing.id, source,
    capabilities, contextWindow: listing.contextWindow, maxOutputTokens: null, license: null, sizeBytes: null, quantization: null,
    costClass: modelCostClass(templateId, listing.id, listing.pricing), pricing: { inputPerMTok: listing.pricing?.inputPerMTok ?? null, outputPerMTok: listing.pricing?.outputPerMTok ?? null, source: listing.pricing ? 'Anbieter-Modellliste' : null },
    rateLimitTier: listing.rateLimitTier ?? null, ...tiers, runtimes: [template?.local ? (templateId === 'ollama-runner' ? 'runner-ollama' : 'local-ollama') : 'hosted'],
    status: { catalog: true, downloaded: template?.local ? 'no' : 'not-required', registered: true, inferenceReady: null }, enabled: true, updatedAt: nowIso(), capEvidence,
  };
}
