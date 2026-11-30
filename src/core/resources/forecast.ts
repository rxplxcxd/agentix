import type { Forecast, Range } from './model';

/**
 * Prognose aus beobachteten Verbrauchsereignissen (Zeitstempel in ms, Menge).
 * Gibt bewusst einen Unsicherheitsbereich zurück; bei zu wenig Daten UNKNOWN.
 */
export function forecastFromSamples(samples: Array<{ at: number; amount: number }>, remaining: number | null, now: number, opts: { windowMs?: number; minSamples?: number; resetAt?: string | null } = {}): Forecast {
  const windowMs = opts.windowMs ?? 60 * 60_000;
  const minSamples = opts.minSamples ?? 4;
  const timeToResetMs = opts.resetAt ? Math.max(0, Date.parse(opts.resetAt) - now) : null;
  const recent = samples.filter((sample) => sample.at >= now - windowMs && sample.at <= now).sort((a, b) => a.at - b.at);
  if (remaining == null) return { timeToLimitMs: null, remainingCapacity: null, timeToResetMs, quality: 'UNKNOWN', basis: 'Kein bekanntes Limit – Restmenge UNKNOWN.' };
  if (recent.length < minSamples) return { timeToLimitMs: null, remainingCapacity: { low: remaining, high: remaining }, timeToResetMs, quality: 'UNKNOWN', basis: `Zu wenige Messpunkte (${recent.length}/${minSamples}) für eine Verbrauchsprognose.` };

  // Rate pro Teilfenster, um Schwankungen abzubilden.
  const slices = 6;
  const sliceMs = windowMs / slices;
  const rates: number[] = [];
  const first = recent[0].at;
  const effectiveStart = Math.max(now - windowMs, first);
  const span = Math.max(now - effectiveStart, 60_000);
  for (let index = 0; index < slices; index += 1) {
    const start = now - (index + 1) * sliceMs; const end = now - index * sliceMs;
    if (end <= effectiveStart) break;
    const sum = recent.filter((sample) => sample.at > start && sample.at <= end).reduce((total, sample) => total + sample.amount, 0);
    rates.push(sum / Math.min(sliceMs, end - Math.max(start, effectiveStart)));
  }
  const total = recent.reduce((sum, sample) => sum + sample.amount, 0);
  const mean = total / span; // Einheiten pro ms
  const variance = rates.length > 1 ? rates.reduce((sum, rate) => sum + (rate - mean) ** 2, 0) / (rates.length - 1) : (mean * 0.5) ** 2;
  const sd = Math.sqrt(variance);
  const fast = mean + sd; // pessimistisch
  const slow = Math.max(mean - sd, mean * 0.25); // optimistisch, nie 0
  if (mean <= 0) return { timeToLimitMs: null, remainingCapacity: { low: remaining, high: remaining }, timeToResetMs, quality: 'LOCALLY_ESTIMATED', basis: 'Kein Verbrauch im Beobachtungsfenster.' };
  const range: Range = { low: remaining / fast, high: remaining / slow };
  const reachesLimitBeforeReset = timeToResetMs == null || range.low < timeToResetMs;
  return {
    timeToLimitMs: reachesLimitBeforeReset ? range : null,
    remainingCapacity: { low: remaining, high: remaining },
    timeToResetMs,
    quality: 'LOCALLY_ESTIMATED',
    basis: `${recent.length} Messpunkte, Ø ${(mean * 3_600_000).toFixed(1)} pro Stunde (±${(sd * 3_600_000).toFixed(1)}).${reachesLimitBeforeReset ? '' : ' Reset erfolgt voraussichtlich vor Erreichen des Limits.'}`,
  };
}

/** Kombiniert mehrere Restlaufzeiten (Worker, Modellkontingent, Budget) zur geschätzten Agentenlaufzeit. */
export function combineRuntime(ranges: Array<Range | null>): Range | null {
  const known = ranges.filter((range): range is Range => Boolean(range));
  if (!known.length) return null;
  return { low: Math.min(...known.map((range) => range.low)), high: Math.min(...known.map((range) => range.high)) };
}

export function formatRange(range: Range | null, format: (value: number) => string): string {
  if (!range) return 'UNKNOWN';
  const low = format(range.low); const high = format(range.high);
  return low === high ? `≈ ${low}` : `${low} – ${high}`;
}
