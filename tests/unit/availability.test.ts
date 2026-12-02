import { describe, expect, it } from 'vitest';
import { describeAvailability, freeShare, whenText } from '../../src/core/resources/availability';
import type { ResourceSnapshot } from '../../src/core/resources/model';
import { analyzeFailure, type HealthEntry } from '../../src/core/providers/health';
import { ProviderError } from '../../src/core/providers/chat';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const snap = (over: Partial<ResourceSnapshot>): ResourceSnapshot => ({ providerId: 'g', resourceId: 'g:m:requests-day', type: 'requests', label: 'Anfragen / Tag', account: null, subject: 'm', limit: 100, used: 70, remaining: 30, reserved: 0, period: 'rolling-24h', resetAt: null, resetKind: 'rolling', resetTimeZone: null, resetReliability: 'LOCALLY_ESTIMATED', updatedAt: new Date(NOW).toISOString(), source: 'Dokumentation', quality: 'LOCALLY_ESTIMATED', forecast: null, status: 'ok', ratio: 0.7, ...over });

describe('Verfügbarkeit: eine Wahrheit aus Messwerten und Anbieterantworten', () => {
  it('Fall aus der Praxis: 30 % geschätzt frei, aber der Anbieter sperrt (429) → gesperrt, nicht 30 %', () => {
    const health: HealthEntry = { until: '2026-12-03T08:00:00Z', cls: 'quota-day', reason: 'Kostenloses Kontingent für heute erschöpft.', failures: 1, lastFailureAt: new Date(NOW).toISOString(), lastOkAt: null, userAction: null, v: 2, resetOrigin: 'provider-doc' };
    const result = describeAvailability([snap({})], health, NOW, 'UTC');
    expect(result.state).toBe('blocked');
    expect(freeShare(result)).toBe(0);
    expect(result.lines[0].label).toBe('Tageskontingent');
    expect(result.lines[0].reset?.origin).toBe('täglicher Reset laut Anbieter-Dokumentation');
    expect(result.headline).toContain('wieder verfügbar um 03.12., 08:00');
    // Die geschätzte Zeile bleibt sichtbar, gewinnt aber nicht.
    expect(result.lines.some((line) => line.value.startsWith('30 % frei'))).toBe(true);
  });

  it('Agentix-Wartezeit nach Netzwerkfehler wird nicht als Kontingent-Reset ausgegeben', () => {
    const health: HealthEntry = { until: new Date(NOW + 2 * 60_000).toISOString(), cls: 'network', reason: 'Anbieter nicht erreichbar (Netzwerk).', failures: 1, lastFailureAt: new Date(NOW).toISOString(), lastOkAt: null, userAction: null, v: 2, resetOrigin: 'agentix-backoff' };
    const result = describeAvailability([], health, NOW);
    expect(result.lines[0].label).toBe('Vorübergehende Sperre');
    expect(result.lines[0].reset?.text).toBe('erneuter Versuch in 2 min');
    expect(result.lines[0].reset?.origin).toContain('kein Anbieterwert');
  });

  it('geschätzter Tagesreset ohne Anbieterangabe wird als Schätzung markiert', () => {
    const health: HealthEntry = { until: new Date(NOW + 6 * 3600_000).toISOString(), cls: 'quota-day', reason: 'Tageslimit erreicht.', failures: 1, lastFailureAt: new Date(NOW).toISOString(), lastOkAt: null, userAction: null, v: 2, resetOrigin: 'estimate' };
    expect(describeAvailability([], health, NOW, 'UTC').untilText).toBe('voraussichtlich um 16:00 (geschätzt)');
  });

  it('abgelaufene Sperre zählt nicht mehr', () => {
    const health: HealthEntry = { until: new Date(NOW - 1000).toISOString(), cls: 'rate-limit', reason: 'x', failures: 1, lastFailureAt: new Date(NOW - 60_000).toISOString(), lastOkAt: null, userAction: null };
    expect(describeAvailability([snap({})], health, NOW).state).toBe('available');
  });

  it('Limitarten bleiben getrennt: Anfragen/Tag erschöpft, Tokens/Minute frei', () => {
    const result = describeAvailability([
      snap({ remaining: 0, used: 100, status: 'exhausted', ratio: 1, resetAt: '2026-12-03T08:00:00Z', resetKind: 'daily' }),
      snap({ resourceId: 'g:m:tokens-minute', type: 'tokens', label: 'Tokens / Fenster', period: 'minute', limit: 10000, remaining: 7200, used: 2800, ratio: 0.28, resetAt: new Date(NOW + 45_000).toISOString(), resetKind: 'provider', resetReliability: 'PROVIDER_CONFIRMED', quality: 'PROVIDER_CONFIRMED' }),
    ], null, NOW, 'UTC');
    expect(result.state).toBe('blocked');
    expect(result.blockedBy).toBe('Anfragen / Tag erschöpft');
    const tokens = result.lines.find((line) => line.kind === 'tokens-window')!;
    expect(tokens.value).toBe('72 % frei (7.200 von 10.000)');
    expect(tokens.reset?.text).toBe('frei in 45 s');
    expect(tokens.reset?.origin).toBe('Angabe des Anbieters');
    expect(result.lines[0].reset?.text).toBe('Tagesreset um 03.12., 08:00');
  });

  it('ohne Daten: unbekannt statt erfundener Zahl', () => {
    const result = describeAvailability([snap({ limit: null, remaining: null, ratio: null, status: 'unknown', used: 3 })], null, NOW);
    expect(result.state).toBe('unknown');
    expect(result.lines[0].value).toBe('3 genutzt · Limit unbekannt');
    expect(freeShare(result)).toBeNull();
  });

  it('Zeittexte', () => {
    expect(whenText(new Date(NOW + 30_000).toISOString(), NOW)).toBe('in 30 s');
    expect(whenText(new Date(NOW + 25 * 60_000).toISOString(), NOW)).toBe('in 25 min');
    expect(whenText(new Date(NOW - 1).toISOString(), NOW)).toBe('jetzt');
  });

  it('Fehleranalyse nennt die Herkunft der Sperrdauer', () => {
    const header = analyzeFailure(new ProviderError('rate limited', 'rate-limit', 429, 45_000), { now: NOW });
    expect(header.resetOrigin).toBe('provider-header');
    const doc = analyzeFailure(new ProviderError('quota exceeded per day', 'quota', 429), { now: NOW, dailyResetTimeZone: 'America/Los_Angeles' });
    expect(doc.resetOrigin).toBe('provider-doc');
    const est = analyzeFailure(new ProviderError('quota exceeded', 'quota', 429), { now: NOW });
    expect(est.resetOrigin).toBe('estimate');
    expect(analyzeFailure(new ProviderError('down', 'server', 500), { now: NOW }).resetOrigin).toBe('agentix-backoff');
  });
});
