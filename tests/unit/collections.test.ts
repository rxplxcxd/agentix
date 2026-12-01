import { describe, expect, it } from 'vitest';
import { filterModels, groupForRole, importCollections, exportCollections, resolveCollection, type ModelCollection } from '../../src/core/collections';
import { applyTestResults, capabilityState } from '../../src/core/modelTests';
import { capsFromOpenRouterStyle } from '../../src/core/providers/chat';
import type { ModelRecord, ProviderConfig } from '../../src/core/types';

const model = (id: string, extra: Partial<ModelRecord> = {}): ModelRecord => ({ id, providerId: id.split('::')[0], modelId: id.split('::')[1], label: id, source: 'provider', capabilities: ['chat'], contextWindow: 32_000, maxOutputTokens: null, license: null, sizeBytes: null, quantization: null, costClass: 'free', pricing: { inputPerMTok: 0, outputPerMTok: 0, source: null }, rateLimitTier: null, qualityTier: 3, speedTier: 3, runtimes: ['hosted'], status: { catalog: true, downloaded: 'not-required', registered: true, inferenceReady: null }, enabled: true, updatedAt: '2026-12-01T00:00:00Z', ...extra });
const providers = [{ id: 'groq', templateId: 'groq' }, { id: 'openrouter', templateId: 'openrouter' }, { id: 'openai', templateId: 'openai' }] as ProviderConfig[];
const models = [
  model('groq::gpt-oss-120b', { capabilities: ['chat', 'tools', 'reasoning'], capEvidence: { tools: { state: 'yes', source: 'tested' } }, contextWindow: 131_072, speedTier: 5 }),
  model('openrouter::qwen3-coder:free', { capabilities: ['chat', 'tools', 'code'], capEvidence: { tools: { state: 'yes', source: 'heuristic' } }, contextWindow: 262_000 }),
  model('openrouter::flux-image:free', { capabilities: ['chat', 'image-generation'] }),
  model('openai::gpt-5', { capabilities: ['chat', 'tools'], costClass: 'paid' }),
];

describe('Modellfilter und Sammlungen', () => {
  it('kombiniert Filter: kostenlos + Tool Calling + Kontext', () => {
    expect(filterModels(models, { freeOnly: true, caps: ['tools'], minContext: 64_000 }, { providers }).map((item) => item.id)).toEqual(['groq::gpt-oss-120b', 'openrouter::qwen3-coder:free']);
    expect(filterModels(models, { freeOnly: true, caps: ['tools'], testedOnly: true }, { providers }).map((item) => item.id)).toEqual(['groq::gpt-oss-120b']);
    expect(filterModels(models, { caps: ['image-generation'] }, { providers }).map((item) => item.id)).toEqual(['openrouter::flux-image:free']);
    expect(filterModels(models, { freeOnly: true, reachableOnly: true }, { providers, blocked: (p) => (p === 'groq' ? 'gesperrt' : null) }).map((item) => item.providerId)).not.toContain('groq');
  });
  it('dynamische Sammlungen nehmen neue Modelle auf, statische nicht', () => {
    const base = { id: 'c', name: 'Tools', description: '', filter: { freeOnly: true, caps: ['tools' as const] }, exclude: [], favorite: false, createdAt: '', updatedAt: '' };
    const dynamic: ModelCollection = { ...base, mode: 'dynamic', include: [] };
    const fixed: ModelCollection = { ...base, mode: 'static', include: ['groq::gpt-oss-120b'] };
    const later = [...models, model('groq::new-tool-model', { capabilities: ['chat', 'tools'] })];
    expect(resolveCollection(dynamic, later, { providers }).map((item) => item.id)).toContain('groq::new-tool-model');
    expect(resolveCollection(fixed, later, { providers }).map((item) => item.id)).toEqual(['groq::gpt-oss-120b']);
    expect(resolveCollection({ ...dynamic, exclude: ['groq::gpt-oss-120b'] }, later, { providers }).map((item) => item.id)).not.toContain('groq::gpt-oss-120b');
  });
  it('Export/Import und Rollenzuordnung', () => {
    const collection: ModelCollection = { id: 'x', name: 'A', description: '', mode: 'dynamic', filter: { freeOnly: true }, include: [], exclude: [], favorite: true, createdAt: '', updatedAt: '' };
    const imported = importCollections(exportCollections([collection]), () => 'new');
    expect(imported[0]).toMatchObject({ id: 'new', name: 'A', mode: 'dynamic' });
    expect(() => importCollections('{}', () => 'z')).toThrow(/agentix.collections/);
    expect(groupForRole('coding', { coding: 'c1', subagent: 's' })).toBe('c1');
    expect(groupForRole('qa', { subagent: 's' })).toBe('s');
    expect(groupForRole('main', { subagent: 's' })).toBeNull();
  });
});

describe('Fähigkeiten mit Nachweis', () => {
  it('liest Modalitäten und Parameter getrennt (Bildverständnis ≠ Bildgenerierung)', () => {
    const vision = capsFromOpenRouterStyle({ id: 'a', supported_parameters: ['tools', 'structured_outputs'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } });
    expect(vision.caps).toEqual(expect.arrayContaining(['tools', 'json', 'vision']));
    expect(vision.caps).not.toContain('image-generation');
    const image = capsFromOpenRouterStyle({ id: 'b', architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] } });
    expect(image.caps).toEqual(expect.arrayContaining(['image-generation', 'image-editing']));
    const groq = capsFromOpenRouterStyle({ id: 'openai/gpt-oss-120b' });
    expect(groq.caps).toContain('tools');
    expect(groq.heuristic).toContain('tools');
  });
  it('Testergebnisse überschreiben Herstellerangaben', () => {
    const before = model('groq::m', { capabilities: ['chat', 'tools'], capEvidence: { tools: { state: 'yes', source: 'heuristic' } } });
    const after = applyTestResults(before, [{ id: 'text', ok: true, ms: 100, message: 'ok' }, { id: 'tools', ok: false, ms: 120, message: 'Kein Werkzeugaufruf' }], 'browser');
    expect(after.capabilities).not.toContain('tools');
    expect(capabilityState({ ...before, ...after }, 'tools')).toEqual({ state: 'no', source: 'tested' });
    expect(after.lastTest?.ok).toBe(true);
  });
});
