import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../src/core/providers/chat';
import { analyzeFailure, HealthBook, nextMidnight } from '../../src/core/providers/health';
import { classifyFailure } from '../../src/core/supervisor/switch';

const now = Date.parse('2026-12-01T12:00:00Z');
const err = (status: number, kind: ConstructorParameters<typeof ProviderError>[1], message: string, retryAfterMs: number | null = null) => new ProviderError(`HTTP ${status}: ${message}`, kind, status, retryAfterMs);

describe('Fehleranalyse', () => {
  it('429 Minutenlimit sperrt nur das Modell kurz', () => {
    const result = analyzeFailure(err(429, 'rate-limit', 'Too many requests', 20_000), { now });
    expect(result).toMatchObject({ cls: 'rate-limit', scope: 'model', switchModel: true });
    expect(Date.parse(result.blockedUntil!) - now).toBe(20_000);
  });
  it('Tageslimit bei Gemini gilt bis Mitternacht Pacific, bei OpenRouter für den ganzen Anbieter', () => {
    const gemini = analyzeFailure(err(429, 'quota', 'Quota exceeded: requests per day'), { now, dailyResetTimeZone: 'America/Los_Angeles' });
    expect(gemini.cls).toBe('quota-day');
    expect(gemini.blockedUntil).toBe(nextMidnight('America/Los_Angeles', now));
    expect(gemini.blockedUntil).toBe('2026-12-02T08:00:00.000Z');
    const router = analyzeFailure(err(429, 'quota', 'free-models-per-day limit'), { now, accountWideDaily: true });
    expect(router.scope).toBe('provider');
  });
  it('402 und 401 sperren den Anbieter und verlangen eine Nutzeraktion', () => {
    expect(analyzeFailure(err(402, 'quota', 'Payment required'), { now })).toMatchObject({ cls: 'payment-required', scope: 'provider', temporary: false });
    expect(analyzeFailure(err(401, 'auth', 'invalid api key'), { now }).userAction).toMatch(/Schlüssel/);
  });
  it('404 markiert das Modell als veraltet', () => {
    expect(analyzeFailure(err(404, 'not-found', 'model not found'), { now })).toMatchObject({ cls: 'model-gone', markModelStale: true });
  });
  it('503 wächst exponentiell, gedeckelt auf eine Stunde', () => {
    const first = analyzeFailure(err(503, 'server', 'overloaded'), { now, failures: 1 });
    const fifth = analyzeFailure(err(503, 'server', 'overloaded'), { now, failures: 9 });
    expect(Date.parse(first.blockedUntil!) - now).toBe(120_000);
    expect(Date.parse(fifth.blockedUntil!) - now).toBe(3_600_000);
  });
  it('400 wird nach Inhalt unterschieden', () => {
    expect(analyzeFailure(err(400, 'bad-request', 'tools[0].function_declarations[4].parameters.required[0]: property is not defined'), { now }).cls).toBe('tool-schema');
    expect(analyzeFailure(err(400, 'bad-request', 'maximum context length is 8192 tokens'), { now }).cls).toBe('context');
    expect(classifyFailure(err(400, 'bad-request', 'property is not defined'))?.trigger).toBe('model-error');
    expect(classifyFailure(err(400, 'bad-request', 'prompt is too long'))?.trigger).toBe('context-window');
  });
});

describe('Sperrbuch', () => {
  it('sperrt, gibt nach Ablauf frei und setzt nach Erfolg zurück', () => {
    const book = new HealthBook();
    book.record(analyzeFailure(err(429, 'rate-limit', 'slow down', 60_000), { now }), 'groq', 'groq::m', now);
    expect(book.blocked('groq', 'groq::m', now + 1000)).toMatch(/Minutenlimit/);
    expect(book.blocked('groq', 'groq::other', now + 1000)).toBeNull();
    expect(book.blocked('groq', 'groq::m', now + 61_000)).toBeNull();
    const patch = book.takeDirty();
    expect(Object.keys(patch)).toContain('entries.m_groq__m');
    book.success('groq', 'groq::m', now + 70_000);
    expect(book.failures('groq', 'groq::m')).toBe(0);
  });
});
