import { evaluateCost, type CostDecision } from '../costPolicy';
import { ProviderError, type ChatResponse } from '../providers/chat';
import { providerTemplate, type DocumentedLimit } from '../providers/registry';
import type { CostPolicy, ModelRecord, ProviderConfig, RateLimitSnapshot, ResourceProtection, UsageRow } from '../types';
import { dayKey, nextMidnight, safeDocId } from '../util';
import { forecastFromSamples } from './forecast';
import { ageQuality, statusForRatio, type ResourceSnapshot } from './model';

export interface UsageRecordInput {
  providerId: string; model: string; at: string;
  requests: number; failed: number; rateLimited: number;
  inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number;
  live: RateLimitSnapshot | null; blockedUntil: string | null;
}

/** Persistenz des Verbrauchsbuchs (Firestore im Produktivbetrieb, Speicher in Tests). */
export interface UsageLedger {
  read(providerId: string, model: string, days: string[]): Promise<UsageRow[]>;
  record(input: UsageRecordInput): Promise<void>;
}

export type GuardPurpose = 'chat' | 'agent-step' | 'new-task' | 'subagent' | 'checkpoint' | 'summary' | 'test';
export interface GuardRequest { providerId: string; model: string; estimate: { inputTokens: number; outputTokens: number }; purpose: GuardPurpose; holder: string }
export interface GuardDecision {
  allowed: boolean;
  level: 'ok' | 'warn' | 'critical' | 'blocked';
  code: 'ok' | 'cost' | 'quota' | 'rate-limit' | 'protection' | 'request-too-large' | 'provider';
  reasons: string[];
  cost: CostDecision;
  snapshots: ResourceSnapshot[];
  resumeAt: string | null;
}

export class ResourceBlockedError extends Error {
  constructor(public decision: GuardDecision) {
    super(decision.reasons[0] ?? 'Ressource blockiert.');
    this.name = 'ResourceBlockedError';
  }
}

export interface ResourceEvent { level: 'warn' | 'critical' | 'blocked' | 'info'; providerId: string; model: string; message: string; snapshot?: ResourceSnapshot }

export interface ResourceManagerDeps {
  ledger: UsageLedger;
  getPolicy: () => CostPolicy;
  getProtection: () => ResourceProtection;
  getProvider: (id: string) => ProviderConfig | null;
  getModel: (providerId: string, model: string) => ModelRecord | null;
  now?: () => number;
  onEvent?: (event: ResourceEvent) => void;
  cacheTtlMs?: number;
  /** Verbrauch nach erfolgreichen Aufrufen im Hintergrund buchen (Browser: Antwort nicht auf den Schreibvorgang warten lassen). */
  backgroundRecord?: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Status für Anfrage-Kontingente. Die Quote enthält den geplanten Aufruf (+1): genau 1,0 bedeutet
 * „das ist die letzte erlaubte Anfrage“ – erst darüber ist das Kontingent erschöpft.
 */
function requestStatus(ratio: number | null, thresholds: ResourceProtection['thresholds']) {
  if (ratio != null && ratio > 1 + 1e-9) return 'exhausted' as const;
  return statusForRatio(ratio == null ? null : Math.min(ratio, 0.9999), thresholds);
}
const LIVE_MINUTE_MAX_AGE = 2 * 60_000;
const LIVE_DAY_MAX_AGE = 60 * 60_000;

export function emptyUsageRow(providerId: string, model: string, day: string): UsageRow {
  return { id: usageRowId(day, providerId, model), day, providerId, model, requests: 0, failed: 0, rateLimited: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, hourly: {}, lastAt: null, live: null, blockedUntil: null };
}
export function usageRowId(day: string, providerId: string, model: string) { return `${day}__${safeDocId(providerId)}__${safeDocId(model)}`; }

/** Einfaches In-Memory-Verbrauchsbuch (Tests, Browser-Fallback). */
export class MemoryLedger implements UsageLedger {
  rows = new Map<string, UsageRow>();
  async read(providerId: string, model: string, days: string[]) {
    return days.map((day) => this.rows.get(usageRowId(day, providerId, model))).filter((row): row is UsageRow => Boolean(row)).map((row) => structuredClone(row));
  }
  async record(input: UsageRecordInput) { applyRecord(this.rows, input); }
}

export function applyRecord(rows: Map<string, UsageRow>, input: UsageRecordInput) {
  const date = new Date(input.at);
  const day = dayKey(date, 'UTC');
  const id = usageRowId(day, input.providerId, input.model);
  const row = rows.get(id) ?? emptyUsageRow(input.providerId, input.model, day);
  const hour = String(date.getUTCHours()).padStart(2, '0');
  row.requests += input.requests; row.failed += input.failed; row.rateLimited += input.rateLimited;
  row.inputTokens += input.inputTokens; row.outputTokens += input.outputTokens; row.cachedTokens += input.cachedTokens; row.reasoningTokens += input.reasoningTokens;
  row.hourly[hour] = (row.hourly[hour] ?? 0) + input.requests;
  row.lastAt = input.at;
  if (input.live) row.live = input.live;
  if (input.blockedUntil !== undefined && input.blockedUntil !== null) row.blockedUntil = input.blockedUntil;
  rows.set(id, row);
  return row;
}

/**
 * Intelligent Resource Manager. Sitzt zwischen Orchestrator und allen Providern.
 * Jeder Modellaufruf läuft über guard(): Kostenpolitik → Limits/Schwellen/Reservierungen → Aufruf → Verbuchung.
 */
export class ResourceManager {
  private reservations = new Map<string, Map<string, number>>();
  private recentCalls = new Map<string, number[]>();
  private samples = new Map<string, Array<{ at: number; amount: number }>>();
  private cache = new Map<string, { at: number; rows: UsageRow[] }>();
  private warned = new Map<string, string>();
  private readonly now: () => number;

  constructor(private deps: ResourceManagerDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  private key(providerId: string, model: string) { return `${providerId}::${model}`; }

  private async rows(providerId: string, model: string, force = false): Promise<UsageRow[]> {
    const key = this.key(providerId, model);
    const cached = this.cache.get(key);
    const now = this.now();
    if (!force && cached && now - cached.at < (this.deps.cacheTtlMs ?? 20_000)) return cached.rows;
    const today = dayKey(new Date(now), 'UTC');
    const yesterday = dayKey(new Date(now - DAY_MS), 'UTC');
    const rows = await this.deps.ledger.read(providerId, model, [yesterday, today]);
    this.cache.set(key, { at: now, rows });
    return rows;
  }

  /** Verbrauchsbuch (gestern + heute) – z. B. für gemessene Zuverlässigkeit im Fähigkeitsprofil. */
  usageRows(providerId: string, model: string) { return this.rows(providerId, model); }

  reserved(providerId: string, model: string) {
    let total = 0;
    for (const amount of this.reservations.get(this.key(providerId, model))?.values() ?? []) total += amount;
    return total;
  }

  private rolling24h(rows: UsageRow[], now: number) {
    let total = 0;
    for (const row of rows) {
      for (const [hour, count] of Object.entries(row.hourly ?? {})) {
        const start = Date.parse(`${row.day}T${hour}:00:00Z`);
        if (start + 3_600_000 > now - DAY_MS && start <= now) total += count;
      }
    }
    return total;
  }

  private callsLastMinute(providerId: string, model: string, now: number) {
    const list = (this.recentCalls.get(this.key(providerId, model)) ?? []).filter((at) => at > now - 60_000);
    this.recentCalls.set(this.key(providerId, model), list);
    return list.length;
  }

  private documentedLimits(providerId: string, model: string): DocumentedLimit[] {
    const provider = this.deps.getProvider(providerId);
    const template = providerTemplate(provider?.templateId ?? providerId);
    if (!template) return [];
    const record = this.deps.getModel(providerId, model);
    const tier = record?.rateLimitTier ?? null;
    const byMetric = new Map<string, DocumentedLimit>();
    for (const limit of template.limits) {
      if (limit.tier && tier && limit.tier !== tier) continue;
      const id = `${limit.metric}:${limit.window}`;
      const existing = byMetric.get(id);
      // Ohne bekannte Stufe den strengsten dokumentierten Wert verwenden (konservativ).
      if (!existing || limit.value < existing.value) byMetric.set(id, { ...limit, note: limit.tier && !tier ? `${limit.note ?? ''} · konservativ, Stufe unbekannt`.trim() : limit.note });
    }
    return [...byMetric.values()];
  }

  /** Einheitliche Ressourcenschnappschüsse für ein Modell. */
  async snapshots(providerId: string, model: string, estimate = { inputTokens: 0, outputTokens: 0 }, force = false): Promise<ResourceSnapshot[]> {
    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const protection = this.deps.getProtection();
    const rows = await this.rows(providerId, model, force);
    const provider = this.deps.getProvider(providerId);
    const template = providerTemplate(provider?.templateId ?? providerId);
    const limits = this.documentedLimits(providerId, model);
    const verifiedAt = template?.limitsVerifiedAt ?? null;
    const reserved = this.reserved(providerId, model);
    const latest = rows.map((row) => row.live).filter((live): live is RateLimitSnapshot => Boolean(live)).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
    const blockedUntil = rows.map((row) => row.blockedUntil).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
    const result: ResourceSnapshot[] = [];
    const base = { providerId, account: null, subject: model, reserved, resetTimeZone: template?.dailyResetTimeZone ?? null } as const;
    const sampleKey = this.key(providerId, model);
    const history = this.samples.get(sampleKey) ?? [];

    // Anfragen pro Tag
    const liveDay = latest && latest.window === 'day' && now - Date.parse(latest.at) < LIVE_DAY_MAX_AGE ? latest : null;
    const dayLimit = limits.find((limit) => limit.metric === 'requests' && limit.window === 'day');
    const used24h = this.rolling24h(rows, now);
    if (liveDay && liveDay.limitRequests != null) {
      const remaining = liveDay.remainingRequests;
      const ratio = remaining != null ? (liveDay.limitRequests - remaining + reserved + 1) / liveDay.limitRequests : null;
      result.push({ ...base, resourceId: `${providerId}:${model}:requests-day`, type: 'requests', label: 'Anfragen / Tag', limit: liveDay.limitRequests, used: remaining != null ? liveDay.limitRequests - remaining : null, remaining, period: 'day', resetAt: liveDay.resetRequestsAt, resetKind: 'provider', resetReliability: 'PROVIDER_CONFIRMED', updatedAt: liveDay.at, source: 'Rate-Limit-Header des Anbieters', quality: ageQuality('PROVIDER_CONFIRMED', liveDay.at, now, DAY_MS), forecast: forecastFromSamples(history, remaining, now, { resetAt: liveDay.resetRequestsAt }), status: requestStatus(ratio, protection.thresholds), ratio });
    } else if (dayLimit) {
      const remaining = Math.max(0, dayLimit.value - used24h);
      const ratio = (used24h + reserved + 1) / dayLimit.value;
      const resetAt = template?.dailyResetTimeZone ? nextMidnight(new Date(now), template.dailyResetTimeZone).toISOString() : null;
      result.push({ ...base, resourceId: `${providerId}:${model}:requests-day`, type: 'requests', label: 'Anfragen / Tag', limit: dayLimit.value, used: used24h, remaining, period: 'rolling-24h', resetAt, resetKind: template?.dailyResetTimeZone ? 'daily' : 'rolling', resetReliability: template?.dailyResetTimeZone ? 'LOCALLY_ESTIMATED' : 'UNKNOWN', updatedAt: verifiedAt ?? nowIso, source: `Dokumentation (${verifiedAt ?? 'ohne Datum'})${dayLimit.note ? ` · ${dayLimit.note}` : ''}; Verbrauch über Agentix gemessen`, quality: ageQuality('LOCALLY_ESTIMATED', verifiedAt, now, 90 * DAY_MS), forecast: forecastFromSamples(history, remaining, now), status: requestStatus(ratio, protection.thresholds), ratio });
    } else {
      result.push({ ...base, resourceId: `${providerId}:${model}:requests-day`, type: 'requests', label: 'Anfragen / Tag', limit: null, used: used24h, remaining: null, period: 'rolling-24h', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: rows.at(-1)?.lastAt ?? nowIso, source: 'Kein Limit vom Anbieter bekannt; Verbrauch über Agentix gemessen', quality: 'UNKNOWN', forecast: null, status: 'unknown', ratio: null });
    }

    // Anfragen pro Minute
    const liveMinute = latest && latest.window === 'minute' && now - Date.parse(latest.at) < LIVE_MINUTE_MAX_AGE ? latest : null;
    const minuteLimit = limits.find((limit) => limit.metric === 'requests' && limit.window === 'minute');
    const lastMinute = this.callsLastMinute(providerId, model, now);
    if (liveMinute && liveMinute.limitRequests != null) {
      const ratio = liveMinute.remainingRequests != null ? (liveMinute.limitRequests - liveMinute.remainingRequests + 1) / liveMinute.limitRequests : null;
      result.push({ ...base, resourceId: `${providerId}:${model}:requests-minute`, type: 'requests', label: 'Anfragen / Minute', limit: liveMinute.limitRequests, used: liveMinute.remainingRequests != null ? liveMinute.limitRequests - liveMinute.remainingRequests : null, remaining: liveMinute.remainingRequests, period: 'minute', resetAt: liveMinute.resetRequestsAt, resetKind: 'provider', resetReliability: 'PROVIDER_CONFIRMED', updatedAt: liveMinute.at, source: 'Rate-Limit-Header des Anbieters', quality: 'PROVIDER_CONFIRMED', forecast: null, status: requestStatus(ratio, protection.thresholds), ratio });
    } else if (minuteLimit) {
      const ratio = (lastMinute + 1) / minuteLimit.value;
      result.push({ ...base, resourceId: `${providerId}:${model}:requests-minute`, type: 'requests', label: 'Anfragen / Minute', limit: minuteLimit.value, used: lastMinute, remaining: Math.max(0, minuteLimit.value - lastMinute), period: 'minute', resetAt: null, resetKind: 'rolling', resetReliability: 'LOCALLY_ESTIMATED', updatedAt: nowIso, source: `Dokumentation (${verifiedAt ?? 'ohne Datum'}); Zählung in diesem Prozess`, quality: 'LOCALLY_ESTIMATED', forecast: null, status: requestStatus(ratio, protection.thresholds), ratio });
    }

    // Tokens pro Minute (nur live verfügbar)
    if (latest && latest.limitTokens != null && now - Date.parse(latest.at) < LIVE_MINUTE_MAX_AGE) {
      const ratio = latest.remainingTokens != null ? (latest.limitTokens - latest.remainingTokens + estimate.inputTokens + estimate.outputTokens) / latest.limitTokens : null;
      result.push({ ...base, resourceId: `${providerId}:${model}:tokens-minute`, type: 'tokens', label: 'Tokens / Fenster', limit: latest.limitTokens, used: latest.remainingTokens != null ? latest.limitTokens - latest.remainingTokens : null, remaining: latest.remainingTokens, period: 'minute', resetAt: latest.resetTokensAt, resetKind: 'provider', resetReliability: 'PROVIDER_CONFIRMED', updatedAt: latest.at, source: 'Rate-Limit-Header des Anbieters', quality: 'PROVIDER_CONFIRMED', forecast: null, status: requestStatus(ratio, protection.thresholds), ratio });
    }

    // Tokens pro Anfrage (dokumentiert)
    for (const metric of ['input-tokens-per-request', 'output-tokens-per-request'] as const) {
      const limit = limits.find((item) => item.metric === metric);
      if (!limit) continue;
      const requested = metric === 'input-tokens-per-request' ? estimate.inputTokens : estimate.outputTokens;
      const ratio = requested / limit.value;
      result.push({ ...base, resourceId: `${providerId}:${model}:${metric}`, type: metric, label: metric === 'input-tokens-per-request' ? 'Input-Tokens / Anfrage' : 'Output-Tokens / Anfrage', limit: limit.value, used: requested, remaining: Math.max(0, limit.value - requested), period: 'request', resetAt: null, resetKind: 'unknown', resetReliability: 'UNKNOWN', updatedAt: verifiedAt ?? nowIso, source: `Dokumentation (${verifiedAt ?? 'ohne Datum'})`, quality: ageQuality('LOCALLY_ESTIMATED', verifiedAt, now, 90 * DAY_MS), forecast: null, status: ratio > 1 ? 'exhausted' : statusForRatio(ratio, protection.thresholds), ratio });
    }

    // Vom Anbieter gemeldete Sperre (HTTP 429)
    if (blockedUntil && Date.parse(blockedUntil) > now) {
      result.push({ ...base, resourceId: `${providerId}:${model}:blocked`, type: 'requests', label: 'Anbieter-Sperre (429)', limit: null, used: null, remaining: 0, period: 'none', resetAt: blockedUntil, resetKind: 'provider', resetReliability: 'PROVIDER_CONFIRMED', updatedAt: rows.find((row) => row.blockedUntil === blockedUntil)?.lastAt ?? nowIso, source: 'Antwort HTTP 429 des Anbieters', quality: 'PROVIDER_CONFIRMED', forecast: null, status: 'exhausted', ratio: 1 });
    }
    return result;
  }

  /** Prüft einen geplanten Aufruf ohne ihn auszuführen. */
  async check(request: GuardRequest): Promise<GuardDecision> {
    const policy = this.deps.getPolicy();
    const protection = this.deps.getProtection();
    const provider = this.deps.getProvider(request.providerId);
    const record = this.deps.getModel(request.providerId, request.model);
    const cost = evaluateCost(policy, provider, request.model, record?.pricing ?? null);
    if (!cost.allowed) return { allowed: false, level: 'blocked', code: 'cost', reasons: [cost.reason], cost, snapshots: [], resumeAt: null };
    const snapshots = await this.snapshots(request.providerId, request.model, request.estimate);
    const reasons: string[] = [];
    let level: GuardDecision['level'] = 'ok';
    let code: GuardDecision['code'] = 'ok';
    let resumeAt: string | null = null;
    const critical = request.purpose === 'checkpoint';
    for (const snapshot of snapshots) {
      if (snapshot.status === 'exhausted') {
        if (snapshot.type === 'input-tokens-per-request' || snapshot.type === 'output-tokens-per-request') {
          return { allowed: false, level: 'blocked', code: 'request-too-large', reasons: [`${snapshot.label}: ${snapshot.used} > Limit ${snapshot.limit}. Kontext muss verkleinert werden.`], cost, snapshots, resumeAt: null };
        }
        reasons.push(`${snapshot.label} erschöpft (${snapshot.source}).`);
        resumeAt = snapshot.resetAt ?? resumeAt;
        return { allowed: false, level: 'blocked', code: snapshot.label.includes('429') ? 'rate-limit' : 'quota', reasons, cost, snapshots, resumeAt };
      }
      if (!protection.enabled) continue;
      if (snapshot.ratio != null && snapshot.ratio >= protection.thresholds.pauseActive && !critical) {
        return { allowed: false, level: 'blocked', code: 'protection', reasons: [`Resource Protection: ${snapshot.label} bei ${(snapshot.ratio * 100).toFixed(0)} % – aktive Aufgaben werden gesichert und pausiert.`], cost, snapshots, resumeAt: snapshot.resetAt };
      }
      if (snapshot.status === 'blocked' && (request.purpose === 'new-task' || request.purpose === 'subagent')) {
        return { allowed: false, level: 'blocked', code: 'protection', reasons: [`Resource Protection: ${snapshot.label} bei ${(snapshot.ratio! * 100).toFixed(0)} % – keine neuen ressourcenintensiven Aufgaben.`], cost, snapshots, resumeAt: snapshot.resetAt };
      }
      if (snapshot.status === 'critical' || snapshot.status === 'blocked') { level = 'critical'; reasons.push(`${snapshot.label}: kritisch (${(snapshot.ratio! * 100).toFixed(0)} %).`); }
      else if (snapshot.status === 'warn' && level === 'ok') { level = 'warn'; reasons.push(`${snapshot.label}: Warnung (${(snapshot.ratio! * 100).toFixed(0)} %).`); }
    }
    return { allowed: true, level, code, reasons, cost, snapshots, resumeAt };
  }

  /** Führt einen Modellaufruf ausschließlich nach erfolgreicher Prüfung aus und verbucht ihn. */
  async guard(request: GuardRequest, call: () => Promise<ChatResponse>): Promise<ChatResponse> {
    const decision = await this.check(request);
    if (!decision.allowed) {
      this.deps.onEvent?.({ level: 'blocked', providerId: request.providerId, model: request.model, message: decision.reasons[0] });
      throw new ResourceBlockedError(decision);
    }
    if (decision.level !== 'ok') this.warnOnce(request, decision);
    const key = this.key(request.providerId, request.model);
    const holderMap = this.reservations.get(key) ?? new Map<string, number>();
    holderMap.set(request.holder, (holderMap.get(request.holder) ?? 0) + 1);
    this.reservations.set(key, holderMap);
    const startedAt = this.now();
    const calls = this.recentCalls.get(key) ?? []; calls.push(startedAt); this.recentCalls.set(key, calls);
    try {
      const response = await call();
      const samples = this.samples.get(key) ?? []; samples.push({ at: this.now(), amount: 1 }); this.samples.set(key, samples.slice(-500));
      const recording = this.recordSafe({ providerId: request.providerId, model: request.model, at: new Date(this.now()).toISOString(), requests: 1, failed: 0, rateLimited: 0, inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens, cachedTokens: response.usage.cachedTokens, reasoningTokens: response.usage.reasoningTokens, live: response.rateLimit, blockedUntil: null });
      if (this.deps.backgroundRecord) { this.cache.delete(key); void recording; } else await recording;
      return response;
    } catch (error) {
      const providerError = error instanceof ProviderError ? error : null;
      const limited = providerError && (providerError.kind === 'rate-limit' || providerError.kind === 'quota');
      let blockedUntil: string | null = null;
      if (limited) {
        const retry = providerError.retryAfterMs ?? null;
        const reset = providerError.rateLimit?.resetRequestsAt ?? null;
        blockedUntil = reset ?? new Date(this.now() + (retry ?? (providerError.kind === 'quota' ? 60 * 60_000 : 60_000))).toISOString();
        this.deps.onEvent?.({ level: 'blocked', providerId: request.providerId, model: request.model, message: `Anbieterlimit erreicht (HTTP ${providerError.status ?? '429'}). Gesperrt bis ${blockedUntil}.` });
      }
      await this.recordSafe({ providerId: request.providerId, model: request.model, at: new Date(this.now()).toISOString(), requests: 1, failed: 1, rateLimited: limited ? 1 : 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, live: providerError?.rateLimit ?? null, blockedUntil });
      throw error;
    } finally {
      const map = this.reservations.get(key);
      if (map) { const next = (map.get(request.holder) ?? 1) - 1; if (next <= 0) map.delete(request.holder); else map.set(request.holder, next); }
    }
  }

  private async recordSafe(input: UsageRecordInput) {
    const key = this.key(input.providerId, input.model);
    const cached = this.cache.get(key);
    if (cached) { const map = new Map(cached.rows.map((row) => [row.id, row])); applyRecord(map, input); cached.rows = [...map.values()]; }
    try { await this.deps.ledger.record(input); } catch (error) { this.deps.onEvent?.({ level: 'warn', providerId: input.providerId, model: input.model, message: `Verbrauch konnte nicht gespeichert werden: ${error instanceof Error ? error.message : String(error)}` }); }
  }

  private warnOnce(request: GuardRequest, decision: GuardDecision) {
    const key = this.key(request.providerId, request.model);
    const signature = `${decision.level}:${decision.reasons.join('|')}`;
    if (this.warned.get(key) === signature) return;
    this.warned.set(key, signature);
    this.deps.onEvent?.({ level: decision.level === 'critical' ? 'critical' : 'warn', providerId: request.providerId, model: request.model, message: decision.reasons.join(' ') });
  }
}
