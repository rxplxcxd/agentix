/** Echte Fehlertexte von Google und Groq (Dezember 2026) – Einordnung entscheidet über Sperren und Ausweichen. */
import { describe, expect, it } from 'vitest';
import { providerErrorFrom } from '../../src/core/providers/chat';
import { analyzeFailure, HealthBook } from '../../src/core/providers/health';
import { compactToolSpec, selectToolsForBudget } from '../../runner/agent';
import { TOOL_SPECS } from '../../src/core/tools/spec';
import { estimateTokens } from '../../runner/models';

const NOW = Date.parse('2026-12-01T23:08:00Z');
const gemini = (quotaId: string, metric: string, limit: number, retry: string) => JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: `You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/${metric}, limit: ${limit}, model: gemini-3.5-flash\nPlease retry in ${retry}.`, details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: `generativelanguage.googleapis.com/${metric}`, quotaId }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: retry }] } });
const ctx = { dailyResetTimeZone: 'America/Los_Angeles', accountWideDaily: false, failures: 1, now: NOW };

describe('Fehlereinordnung echter Anbieterantworten', () => {
  it('Gemini-Minutenlimit ist ein kurzes Limit für ein Modell – keine Zahlungspflicht, kein Anbieter-Bann', () => {
    const error = providerErrorFrom(429, gemini('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 'generate_content_free_tier_requests', 10, '33s'), new Headers());
    expect(error.kind).toBe('rate-limit');
    expect(error.retryAfterMs).toBe(33_000);
    const analysis = analyzeFailure(error, ctx);
    expect(analysis.cls).toBe('rate-limit');
    expect(analysis.scope).toBe('model');
    expect(Date.parse(analysis.blockedUntil!) - NOW).toBeLessThan(2 * 60_000);
  });
  it('Gemini-Tageslimit sperrt nur das Modell bis Mitternacht Pacific', () => {
    const analysis = analyzeFailure(providerErrorFrom(429, gemini('GenerateRequestsPerDayPerProjectPerModel-FreeTier', 'generate_content_free_tier_requests', 250, '7h'), new Headers()), ctx);
    expect(analysis.cls).toBe('quota-day');
    expect(analysis.scope).toBe('model');
    expect(analysis.blockedUntil).toBe('2026-12-02T08:00:00.000Z');
  });
  it('Gemini „limit: 0“ = Modell nicht im Gratis-Kontingent: nur dieses Modell meiden', () => {
    const analysis = analyzeFailure(providerErrorFrom(429, gemini('GenerateRequestsPerDayPerProjectPerModel-FreeTier', 'generate_content_free_tier_requests', 0, '20s'), new Headers()), ctx);
    expect(analysis.cls).toBe('unsupported');
    expect(analysis.scope).toBe('model');
    expect(analysis.summary).toContain('Limit 0');
  });
  it('Groq 413 (TPM zu klein für die Anfrage): Grenze wird gelesen, nur kurz gemieden', () => {
    const body = JSON.stringify({ error: { message: 'Request too large for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 11598, please reduce your message size and try again.', type: 'tokens', code: 'rate_limit_exceeded' } });
    const error = providerErrorFrom(413, body, new Headers());
    expect(error.kind).toBe('too-large');
    expect(error.tokenLimit).toBe(8000);
    const analysis = analyzeFailure(error, ctx);
    expect(analysis.cls).toBe('too-large');
    expect(Date.parse(analysis.blockedUntil!) - NOW).toBeLessThanOrEqual(10 * 60_000);
  });
  it('Groq 429 TPM mit Wartezeit: Minutenlimit mit gelesener Wartezeit', () => {
    const body = JSON.stringify({ error: { message: 'Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 6000, Used 5200, Requested 1900. Please try again in 11.02s.' } });
    const error = providerErrorFrom(429, body, new Headers());
    expect(error.kind).toBe('rate-limit');
    expect(error.retryAfterMs).toBe(11_020);
  });
  it('echte Zahlungsaufforderung (402) bleibt „Zahlung nötig“', () => {
    const analysis = analyzeFailure(providerErrorFrom(402, JSON.stringify({ error: { message: 'Insufficient credits. Add more using https://openrouter.ai/credits' } }), new Headers()), ctx);
    expect(analysis.cls).toBe('payment-required');
  });
  it('alte, falsch eingeordnete „Zahlung nötig“-Sperren werden ignoriert', () => {
    const book = new HealthBook({ entries: { p_google: { until: '2026-12-02T23:08:00Z', cls: 'payment-required', reason: 'Der Anbieter verlangt Guthaben', failures: 1, lastFailureAt: '2026-12-01T23:08:00Z', lastOkAt: null, userAction: null } } });
    expect(book.blocked('google', 'google::gemini-3.5-flash', NOW)).toBeNull();
  });
});

describe('Agent-Anfragen passen in kleine Gratis-Limits', () => {
  it('Kurzfassung aller Werkzeuge ist deutlich kleiner; bei 8K TPM passen die Kernwerkzeuge', () => {
    const full = estimateTokens(TOOL_SPECS.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    const compact = TOOL_SPECS.map(compactToolSpec);
    const small = estimateTokens(compact.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    expect(small).toBeLessThan(full);
    const chosen = selectToolsForBudget(compact, Math.floor(((8000 * 0.9) - 1760) * 0.4));
    const names = chosen.map((tool) => tool.name);
    for (const name of ['plan_tasks', 'read_file', 'write_file', 'edit_file', 'run_command']) expect(names).toContain(name);
    expect(estimateTokens(chosen.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })))).toBeLessThan(2400);
  });
});
