/**
 * Eine Wahrheit für „kann dieses Modell gerade arbeiten?“. Führt Kontingent-Messwerte (Resource Manager) und Sperren
 * nach echten Anbieterantworten (Sperrbuch) zusammen. Verschiedene Limitarten werden nie zu einer Prozentzahl
 * vermischt; jede Reset-Zeit nennt ihre Herkunft – ohne bekannte Herkunft wird keine Uhrzeit behauptet.
 */
import type { HealthEntry, ResetOrigin } from '../providers/health';
import { QUALITY_LABEL, type ResourceSnapshot } from './model';

export type LimitKind = 'requests-minute' | 'requests-day' | 'tokens-window' | 'request-size' | 'provider-block' | 'other';

export interface LimitLine {
  id: string;
  kind: LimitKind;
  label: string;
  /** Verständlicher Wert, z. B. „erschöpft“, „72 % frei“, „12 von 50 genutzt“, „unbekannt“. */
  value: string;
  /** Anteil frei (0–1) oder null, wenn unbekannt. */
  free: number | null;
  state: 'ok' | 'low' | 'exhausted' | 'unknown';
  source: string;
  reset: { at: string | null; text: string; origin: string } | null;
}

export interface Availability {
  state: 'available' | 'low' | 'blocked' | 'unknown';
  /** Kurzer Satz für Listen und Mitteilungen. */
  headline: string;
  /** Was ausgeschöpft ist bzw. warum gesperrt (null = nichts). */
  blockedBy: string | null;
  /** Wann wieder nutzbar (null = unbekannt oder sofort). */
  until: string | null;
  untilText: string | null;
  lines: LimitLine[];
}

export const RESET_ORIGIN_TEXT: Record<ResetOrigin, string> = {
  'provider-header': 'Angabe des Anbieters (Antwort-Header)',
  'provider-doc': 'täglicher Reset laut Anbieter-Dokumentation',
  'agentix-backoff': 'Wartezeit von Agentix nach Fehlern – kein Anbieterwert',
  'agentix-rule': 'Regel von Agentix',
  estimate: 'geschätzt – der Anbieter nennt keinen Zeitpunkt',
};

const kindOf = (snapshot: ResourceSnapshot): LimitKind => {
  if (snapshot.resourceId.endsWith(':blocked')) return 'provider-block';
  if (snapshot.type === 'requests') return snapshot.period === 'minute' ? 'requests-minute' : 'requests-day';
  if (snapshot.type === 'tokens') return 'tokens-window';
  if (snapshot.type === 'input-tokens-per-request' || snapshot.type === 'output-tokens-per-request') return 'request-size';
  return 'other';
};

/** Uhrzeit (bei > 20 h mit Datum) in der Zeitzone des Geräts. */
export function clock(iso: string, now: number, locale = 'de-DE', timeZone?: string): string {
  const far = Date.parse(iso) - now > 20 * 3600_000;
  return new Date(iso).toLocaleString(locale, { hour: '2-digit', minute: '2-digit', ...(far ? { day: '2-digit', month: '2-digit' } : {}), ...(timeZone ? { timeZone } : {}) });
}

/** „in 45 s“, „in 12 min“, sonst Uhrzeit. */
export function whenText(iso: string, now: number, timeZone?: string): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'jetzt';
  if (ms < 90_000) return `in ${Math.ceil(ms / 1000)} s`;
  if (ms < 60 * 60_000) return `in ${Math.round(ms / 60_000)} min`;
  return `um ${clock(iso, now, 'de-DE', timeZone)}`;
}

function resetFor(snapshot: ResourceSnapshot, now: number, timeZone?: string): LimitLine['reset'] {
  if (snapshot.period === 'request') return null;
  if (!snapshot.resetAt) {
    if (snapshot.resetKind === 'rolling') return { at: null, text: snapshot.period === 'minute' ? 'laufendes 60-s-Fenster' : 'laufendes 24-h-Fenster', origin: 'Agentix-Messung' };
    return { at: null, text: 'Reset unbekannt', origin: 'keine Angabe des Anbieters' };
  }
  const origin = snapshot.resetReliability === 'PROVIDER_CONFIRMED' ? 'Angabe des Anbieters' : snapshot.resetKind === 'daily' ? 'täglicher Reset laut Dokumentation' : 'geschätzt';
  const label = snapshot.period === 'minute' ? 'frei' : snapshot.resetKind === 'daily' ? 'Tagesreset' : 'Reset';
  return { at: snapshot.resetAt, text: `${label} ${whenText(snapshot.resetAt, now, timeZone)}`, origin };
}

function lineFor(snapshot: ResourceSnapshot, now: number, timeZone?: string): LimitLine {
  const kind = kindOf(snapshot);
  const exhausted = snapshot.status === 'exhausted' || snapshot.remaining === 0;
  const free = snapshot.limit != null && snapshot.remaining != null && snapshot.limit > 0 ? Math.max(0, Math.min(1, snapshot.remaining / snapshot.limit)) : snapshot.ratio != null ? Math.max(0, 1 - snapshot.ratio) : null;
  const state: LimitLine['state'] = exhausted ? 'exhausted' : free == null ? 'unknown' : free <= 0.15 ? 'low' : 'ok';
  let value: string;
  if (kind === 'provider-block') value = 'gesperrt';
  else if (kind === 'request-size') value = snapshot.limit != null ? `max. ${snapshot.limit.toLocaleString('de-DE')} Tokens je Anfrage` : 'unbekannt';
  else if (exhausted) value = 'erschöpft';
  else if (free != null && snapshot.limit != null) value = `${Math.round(free * 100)} % frei (${(snapshot.remaining ?? 0).toLocaleString('de-DE')} von ${snapshot.limit.toLocaleString('de-DE')})`;
  else if (snapshot.used != null) value = `${snapshot.used.toLocaleString('de-DE')} genutzt · Limit unbekannt`;
  else value = 'unbekannt';
  return { id: snapshot.resourceId, kind, label: snapshot.label, value, free, state, source: `${QUALITY_LABEL[snapshot.quality]} · ${snapshot.source}`, reset: resetFor(snapshot, now, timeZone) };
}

const live = (entry: HealthEntry | null | undefined, now: number) => Boolean(entry?.until && Date.parse(entry.until) > now);

/**
 * Zusammenführung. Eine aktive Sperre aus einer echten Anbieterantwort gewinnt immer über Restkontingent-Schätzungen
 * (Fall „30 % frei, aber Anbieter lehnt ab“). Ein späterer Erfolg hebt die Sperre im Sperrbuch auf.
 */
export function describeAvailability(snapshots: ResourceSnapshot[], health: HealthEntry | null | undefined, now = Date.now(), timeZone?: string): Availability {
  const lines = snapshots.filter((snapshot) => !(kindOf(snapshot) === 'provider-block' && snapshot.resetAt && Date.parse(snapshot.resetAt) <= now)).map((snapshot) => lineFor(snapshot, now, timeZone));
  if (live(health, now)) {
    const origin = RESET_ORIGIN_TEXT[health!.resetOrigin ?? 'agentix-backoff'];
    const temporary = health!.cls === 'rate-limit' || health!.cls === 'outage' || health!.cls === 'timeout' || health!.cls === 'network';
    const untilText = health!.resetOrigin === 'estimate' ? `voraussichtlich ${whenText(health!.until!, now, timeZone)} (geschätzt)` : whenText(health!.until!, now, timeZone);
    const blockLine: LimitLine = { id: 'health', kind: 'provider-block', label: temporary ? 'Vorübergehende Sperre' : health!.cls === 'quota-day' ? 'Tageskontingent' : 'Gesperrt', value: health!.reason, free: 0, state: 'exhausted', source: `Antwort des Anbieters (${health!.cls})`, reset: { at: health!.until, text: `${temporary ? 'erneuter Versuch' : 'wieder verfügbar'} ${untilText}`, origin } };
    return { state: 'blocked', headline: `${health!.reason} – ${temporary ? 'erneuter Versuch' : 'wieder verfügbar'} ${untilText}.`, blockedBy: health!.reason, until: health!.until, untilText, lines: [blockLine, ...lines.filter((line) => line.kind !== 'provider-block')] };
  }
  const exhausted = lines.find((line) => line.state === 'exhausted' && line.kind !== 'request-size');
  if (exhausted) {
    const until = exhausted.reset?.at ?? null;
    const untilText = until ? whenText(until, now, timeZone) : null;
    return { state: 'blocked', headline: `${exhausted.label}: erschöpft${untilText ? ` – ${exhausted.reset!.text}` : ' – Reset unbekannt'}.`, blockedBy: `${exhausted.label} erschöpft`, until, untilText, lines };
  }
  const low = lines.find((line) => line.state === 'low');
  if (low) return { state: 'low', headline: `${low.label}: ${low.value}`, blockedBy: null, until: null, untilText: null, lines };
  if (!lines.length || lines.every((line) => line.state === 'unknown')) return { state: 'unknown', headline: 'Kontingent unbekannt – der Anbieter meldet keine Werte.', blockedBy: null, until: null, untilText: null, lines };
  return { state: 'available', headline: 'Verfügbar', blockedBy: null, until: null, untilText: null, lines };
}

/** Engster freier Anteil über alle bekannten Limits (für den Ring) – 0 bei Sperre, null wenn nichts bekannt. */
export function freeShare(availability: Availability): number | null {
  if (availability.state === 'blocked') return 0;
  const known = availability.lines.filter((line) => line.free != null && line.kind !== 'request-size');
  return known.length ? Math.min(...known.map((line) => line.free!)) : null;
}
