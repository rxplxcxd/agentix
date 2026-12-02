import type { DataQuality } from '../types';

export type ResourceType = 'requests' | 'tokens' | 'input-tokens-per-request' | 'output-tokens-per-request' | 'worker-session' | 'worker-runtime-day' | 'cpu' | 'ram' | 'disk' | 'gpu' | 'network' | 'firestore-writes' | 'firestore-reads' | 'concurrency';
export type ResourceStatus = 'ok' | 'warn' | 'critical' | 'blocked' | 'exhausted' | 'unknown';

export interface Range { low: number; high: number }
export interface Forecast {
  /** Geschätzte Zeit bis zum Limit in ms (Unsicherheitsbereich). */
  timeToLimitMs: Range | null;
  /** Geschätzte verbleibende Kapazität in Einheiten der Ressource. */
  remainingCapacity: Range | null;
  timeToResetMs: number | null;
  quality: DataQuality;
  basis: string;
}

/** Einheitliches Resource Data Model laut Anforderung. */
export interface ResourceSnapshot {
  providerId: string;
  resourceId: string;
  type: ResourceType;
  label: string;
  account: string | null;
  subject: string | null; // Modell oder Worker
  limit: number | null;
  used: number | null;
  remaining: number | null;
  reserved: number;
  period: 'minute' | 'day' | 'month' | 'session' | 'request' | 'rolling-24h' | 'instant' | 'none';
  resetAt: string | null;
  resetKind: 'daily' | 'weekly' | 'monthly' | 'rolling' | 'provider' | 'session-end' | 'unknown';
  resetTimeZone: string | null;
  resetReliability: DataQuality;
  updatedAt: string;
  source: string;
  quality: DataQuality;
  forecast: Forecast | null;
  status: ResourceStatus;
  ratio: number | null;
}

export const QUALITY_LABEL: Record<DataQuality, string> = {
  PROVIDER_CONFIRMED: 'vom Anbieter bestätigt',
  DIRECTLY_MEASURED: 'direkt gemessen',
  LOCALLY_ESTIMATED: 'geschätzt',
  UNKNOWN: 'unbekannt',
  STALE: 'veraltet',
};

/** Live-Werte veralten nach 24 h, Dokumentationswerte nach 90 Tagen. */
export function ageQuality(base: DataQuality, updatedAt: string | null, now: number, maxAgeMs: number): DataQuality {
  if (base === 'UNKNOWN') return base;
  if (!updatedAt) return 'UNKNOWN';
  return now - Date.parse(updatedAt) > maxAgeMs ? 'STALE' : base;
}

export function statusForRatio(ratio: number | null, thresholds: { warn: number; critical: number; blockNew: number; pauseActive: number }): ResourceStatus {
  if (ratio == null || !Number.isFinite(ratio)) return 'unknown';
  if (ratio >= 1) return 'exhausted';
  if (ratio >= thresholds.blockNew) return 'blocked';
  if (ratio >= thresholds.critical) return 'critical';
  if (ratio >= thresholds.warn) return 'warn';
  return 'ok';
}
