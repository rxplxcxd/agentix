import { afterEach, describe, expect, it, vi } from 'vitest';
import { budgetAllows, costEur, isOpenAIChatModel, priceFor } from '../../src/core/budget';
import { evaluateCost, fallbackAllowed } from '../../src/core/costPolicy';
import { chatOpenAICompatible } from '../../src/core/providers/chat';
import { providerTemplate } from '../../src/core/providers/registry';
import { routeModel } from '../../src/core/router';
import { DEFAULT_COST_POLICY, type CostPolicy, type ModelRecord, type ProviderConfig } from '../../src/core/types';

const provider: ProviderConfig = { id: 'openai', templateId: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', enabled: true, freeConfirmed: false, secretName: 'OPENAI_API_KEY', hasBrowserSecret: true } as ProviderConfig;
const paidOn = (budgetEur: number | null, spentEur = 0): CostPolicy => ({ zeroCostMode: false, policy: 'ALLOW_PAID', paidServicesAllowed: true, automaticPaidFallback: false, budgetEur, spentEur, usdToEur: 0.92 });

describe('OpenAI als optionaler kostenpflichtiger Anbieter (ohne echte Aufrufe)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('Standard: Zero-Cost → OpenAI gesperrt, auch mit Budget', () => {
    expect(evaluateCost(DEFAULT_COST_POLICY, provider, 'gpt-4.1-mini').allowed).toBe(false);
    expect(evaluateCost({ ...DEFAULT_COST_POLICY, budgetEur: 10 }, provider, 'gpt-4.1-mini').allowed).toBe(false);
  });

  it('Erlaubt nur mit Budget, Restbetrag und bekanntem Preis; nie als automatischer Ersatz', () => {
    expect(evaluateCost(paidOn(null), provider, 'gpt-4.1-mini').reason).toContain('Kein Budget');
    expect(evaluateCost(paidOn(5, 5), provider, 'gpt-4.1-mini').reason).toContain('Budget von 5.00 € erreicht');
    expect(evaluateCost(paidOn(5), provider, 'gpt-unbekannt-9').reason).toContain('Preis des Modells unbekannt');
    const ok = evaluateCost(paidOn(5, 1), provider, 'gpt-4.1-mini');
    expect(ok.allowed).toBe(true);
    expect(fallbackAllowed(paidOn(5), ok)).toBe(false);
  });

  it('Router wählt kostenpflichtige Modelle nie automatisch – nur ausdrücklich', async () => {
    const model = { id: 'openai::gpt-4.1-mini', providerId: 'openai', modelId: 'gpt-4.1-mini', label: 'gpt-4.1-mini', enabled: true, stale: false, capabilities: ['chat', 'tools'], costClass: 'paid', pricing: { inputPerMTok: 0.4, outputPerMTok: 1.6, source: null }, qualityTier: 4, speedTier: 3, contextWindow: 128000, runtimes: ['hosted'] } as unknown as ModelRecord;
    const auto = await routeModel([model], [provider], paidOn(5), null, { required: [], preferQuality: false, environment: 'browser' });
    expect(auto.chosen).toBeNull();
    const chosen = await routeModel([model], [provider], paidOn(5), null, { required: [], preferQuality: false, environment: 'browser', preferredKey: model.id });
    expect(chosen.chosen?.id).toBe(model.id);
  });

  it('Budget: Höchstkosten vor dem Aufruf, Kosten aus Tokens × Preis × Kurs', () => {
    const price = priceFor('openai', 'gpt-4.1-mini')!;
    expect(price).toEqual({ inputPerMTok: 0.4, outputPerMTok: 1.6 });
    expect(costEur({ inputTokens: 1_000_000, outputTokens: 500_000 }, price, 1)).toBeCloseTo(1.2);
    expect(budgetAllows({ limitEur: 1, usdToEur: 1 }, 0.99, 0.02).allowed).toBe(false);
    expect(budgetAllows({ limitEur: 1, usdToEur: 1 }, 0.5, 0.02).allowed).toBe(true);
    expect(priceFor('openai', 'gpt-5-mini-2025-08-07')).toEqual({ inputPerMTok: 0.25, outputPerMTok: 2 });
  });

  it('Nur Text-Chatmodelle werden angeboten', () => {
    expect(['gpt-4.1-mini', 'gpt-5', 'o4-mini', 'gpt-4o-mini-2024-07-18'].every(isOpenAIChatModel)).toBe(true);
    expect(['text-embedding-3-small', 'whisper-1', 'tts-1', 'gpt-4o-realtime-preview', 'dall-e-3', 'gpt-4o-mini-transcribe', 'omni-moderation-latest'].some(isOpenAIChatModel)).toBe(false);
  });

  it('Anfrageformat: Bearer-Schlüssel, /chat/completions, max_completion_tokens; Reasoning-Modelle ohne temperature', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const endpoint = { template: providerTemplate('openai')!, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-nicht-echt' };
    const result = await chatOpenAICompatible(endpoint, { model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'Hi' }], maxTokens: 50, temperature: 0.2 });
    expect(result.text).toBe('OK');
    expect(result.usage).toMatchObject({ inputTokens: 10, outputTokens: 1 });
    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe('Bearer sk-test-nicht-echt');
    expect(calls[0].body).toMatchObject({ model: 'gpt-4.1-mini', max_completion_tokens: 50, temperature: 0.2 });
    expect(calls[0].body.max_tokens).toBeUndefined();
    await chatOpenAICompatible(endpoint, { model: 'o4-mini', messages: [{ role: 'user', content: 'Hi' }], maxTokens: 50, temperature: 0.2, reasoningEffort: 'low' });
    expect(calls[1].body.temperature).toBeUndefined();
    expect(calls[1].body.reasoning_effort).toBe('low');
  });

  it('Fehler werden eingeordnet: 401 Schlüssel, 429 Kontingent (kein Budget-Kauf)', async () => {
    const endpoint = { template: providerTemplate('openai')!, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test' };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }), { status: 401 }));
    await expect(chatOpenAICompatible(endpoint, { model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'Hi' }] })).rejects.toMatchObject({ kind: 'auth' });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' } }), { status: 429 }));
    await expect(chatOpenAICompatible(endpoint, { model: 'gpt-4.1-mini', messages: [{ role: 'user', content: 'Hi' }] })).rejects.toMatchObject({ status: 429 });
  });
});
