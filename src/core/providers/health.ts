/**
 * Fehleranalyse und Sperrbuch für Provider und Modelle (Browser und alle Worker teilen sich meta/providerHealth).
 *
 * Jeder fehlgeschlagene Modellaufruf wird klassifiziert: Was ist betroffen (ein Modell oder der ganze Anbieter)?
 * Ist der Fehler vorübergehend? Wie lange wird gesperrt? Muss der Katalog aktualisiert werden? Braucht es eine
 * Nutzeraktion? Gesperrte Einträge werden vom Router nicht gewählt – bis die Sperre abläuft. Danach entscheidet der
 * nächste echte Aufruf; schlägt er wieder fehl, wächst die Sperre exponentiell (kein aggressives Wiederholen).
 */
import { ResourceBlockedError } from '../resources/manager';
import { ProviderError } from './chat';

export type FailureClass =
  | 'rate-limit' | 'quota-day' | 'quota-month' | 'payment-required' | 'auth' | 'model-gone' | 'outage' | 'timeout' | 'network'
  | 'context' | 'tool-schema' | 'unsupported' | 'content-filter' | 'bad-request' | 'resource-guard' | 'aborted' | 'unknown' | 'too-large';

export interface FailureAnalysis {
  cls: FailureClass;
  /** Betroffen ist nur dieses Modell oder der ganze Anbieter (z. B. Schlüssel ungültig, Konto ohne Guthaben). */
  scope: 'model' | 'provider' | 'none';
  temporary: boolean;
  /** Sperre bis (ISO) – null: keine Sperre. */
  blockedUntil: string | null;
  /** Mit einem anderen Modell weiterarbeiten? */
  switchModel: boolean;
  /** Modell-ID existiert nicht mehr → Katalog aktualisieren. */
  markModelStale: boolean;
  /** Was der Nutzer tun muss (z. B. Schlüssel prüfen) – null, wenn nichts. */
  userAction: string | null;
  summary: string;
  /** Woher die Sperrdauer stammt – nur so darf eine Reset-Zeit angezeigt werden. */
  resetOrigin: ResetOrigin;
}

/**
 * provider-header: Retry-After/Rate-Limit-Header des Anbieters · provider-doc: dokumentierter Tagesreset (z. B. 00:00 Pacific)
 * agentix-backoff: eigene Wartezeit nach Fehlern (kein Anbieterwert) · agentix-rule: feste Regel (z. B. Modell entfernt)
 * estimate: Tageslimit ohne bekannten Reset – Schätzung
 */
export type ResetOrigin = 'provider-header' | 'provider-doc' | 'agentix-backoff' | 'agentix-rule' | 'estimate';

const MIN = 60_000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;

/** Nächste Mitternacht in einer Zeitzone (z. B. Gemini: Tageslimits werden um 00:00 Pacific zurückgesetzt). */
export function nextMidnight(timeZone: string, now = Date.now()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(now));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const secondsIntoDay = (get('hour') % 24) * 3600 + get('minute') * 60 + get('second');
  return new Date(now + (86_400 - secondsIntoDay) * 1000).toISOString();
}

/** Exponentieller Backoff: base · 2^(n-1), gedeckelt. */
export function backoff(baseMs: number, failures: number, capMs: number) { return Math.min(capMs, baseMs * 2 ** Math.max(0, failures - 1)); }

export function analyzeFailure(error: unknown, context: { dailyResetTimeZone?: string | null; accountWideDaily?: boolean; failures?: number; now?: number } = {}): FailureAnalysis {
  const now = context.now ?? Date.now();
  const failures = Math.max(1, context.failures ?? 1);
  const at = (ms: number) => new Date(now + ms).toISOString();
  const make = (cls: FailureClass, scope: FailureAnalysis['scope'], blockMs: number | null, rest: Partial<FailureAnalysis> = {}): FailureAnalysis => ({
    cls, scope, temporary: rest.temporary ?? true, blockedUntil: blockMs == null ? null : at(blockMs), switchModel: rest.switchModel ?? true, markModelStale: rest.markModelStale ?? false, userAction: rest.userAction ?? null, summary: rest.summary ?? cls, resetOrigin: rest.resetOrigin ?? 'agentix-backoff',
  });
  const dailyOrigin = (): ResetOrigin => (context.dailyResetTimeZone ? 'provider-doc' : retryMs != null ? 'provider-header' : 'estimate');
  if (error instanceof ResourceBlockedError) {
    // Eigene Schutzregel (Kontingent fast verbraucht): kein Fehler des Anbieters – Sperre bis zum gemeldeten Reset.
    const resume = error.decision.resumeAt ? Math.max(MIN, Date.parse(error.decision.resumeAt) - now) : null;
    return make('resource-guard', 'model', resume, { summary: error.message, resetOrigin: 'agentix-rule' });
  }
  if (!(error instanceof ProviderError)) return make('unknown', 'none', null, { switchModel: false, summary: error instanceof Error ? error.message : String(error) });
  const message = error.message;
  const lower = message.toLowerCase();
  const retryMs = error.retryAfterMs ?? (error.rateLimit?.resetRequestsAt ? Math.max(0, Date.parse(error.rateLimit.resetRequestsAt) - now) : null);
  switch (error.kind) {
    case 'blocked': return make('aborted', 'none', null, { switchModel: false, summary: 'Abgebrochen.' });
    case 'rate-limit': {
      const daily = error.rateLimit?.window === 'day' || (retryMs ?? 0) > 3 * HOUR || /per day|daily|rpd|requests per day/.test(lower);
      if (daily) {
        const until = context.dailyResetTimeZone ? Date.parse(nextMidnight(context.dailyResetTimeZone, now)) - now : retryMs ?? 6 * HOUR;
        return make('quota-day', context.accountWideDaily ? 'provider' : 'model', Math.max(MIN, until), { summary: `Tageslimit erreicht${context.accountWideDaily ? ' (gilt für alle kostenlosen Modelle des Anbieters)' : ''}.`, resetOrigin: dailyOrigin() });
      }
      return make('rate-limit', 'model', Math.max(15_000, retryMs ?? backoff(MIN, failures, 15 * MIN)), { summary: 'Minutenlimit erreicht – kurze Pause für dieses Modell.', resetOrigin: retryMs != null ? 'provider-header' : 'agentix-backoff' });
    }
    case 'quota': {
      // Nur echte Zahlungsaufforderungen. Google schreibt bei JEDEM Free-Tier-Limit „check your plan and billing details“ –
      // das ist ein Kontingent, keine Zahlungspflicht (früher fälschlich als „Guthaben nötig“ 24 h für alle Gemini-Modelle gesperrt).
      if (error.status === 402 || (/insufficient.?(balance|credits?|funds)|requires? (a )?(payment|credit card)|add (a )?payment method|purchase credits|top.?up|prepaid|pay.as.you.go only/.test(lower) && !/quota exceeded for metric|retry in|try again in|free.?tier/.test(lower))) {
        return make('payment-required', 'provider', DAY, { resetOrigin: 'agentix-rule', temporary: false, summary: 'Der Anbieter verlangt Guthaben oder eine Zahlungsmethode – kostenlos nicht nutzbar.', userAction: 'Konto beim Anbieter prüfen. Agentix aktiviert nie kostenpflichtige Nutzung.' });
      }
      if (/month|monat/.test(lower)) return make('quota-month', 'provider', retryMs ?? 7 * DAY, { summary: 'Monatskontingent erschöpft.', resetOrigin: retryMs != null ? 'provider-header' : 'estimate' });
      const until = context.dailyResetTimeZone ? Date.parse(nextMidnight(context.dailyResetTimeZone, now)) - now : retryMs ?? 6 * HOUR;
      return make('quota-day', context.accountWideDaily ? 'provider' : 'model', Math.max(MIN, until), { summary: 'Kostenloses Kontingent für heute erschöpft.', resetOrigin: dailyOrigin() });
    }
    case 'auth':
      return make('auth', 'provider', backoff(6 * HOUR, failures, 2 * DAY), { temporary: false, summary: 'Schlüssel abgelehnt (401/403).', userAction: 'API-Schlüssel des Anbieters prüfen oder erneuern.' });
    case 'not-found':
      return make('model-gone', 'model', 7 * DAY, { resetOrigin: 'agentix-rule', temporary: false, markModelStale: true, summary: 'Modell-ID nicht mehr vorhanden (404) – Katalog wird aktualisiert.' });
    case 'server': {
      const overloaded = error.status === 503 || /overload|unavailable|capacity|busy/.test(lower);
      return make('outage', overloaded ? 'model' : 'provider', backoff(2 * MIN, failures, HOUR), { summary: overloaded ? 'Modell vorübergehend überlastet (503).' : `Serverfehler beim Anbieter (${error.status ?? '5xx'}).` });
    }
    case 'timeout': return make('timeout', 'model', backoff(5 * MIN, failures, 2 * HOUR), { summary: 'Keine Antwort innerhalb der Zeitgrenze.' });
    case 'network': return make('network', 'provider', backoff(2 * MIN, failures, HOUR), { summary: 'Anbieter nicht erreichbar (Netzwerk).' });
    case 'unsupported':
      if (/limit: 0\b/.test(lower)) return make('unsupported', 'model', 7 * DAY, { resetOrigin: 'agentix-rule', temporary: false, summary: 'Im kostenlosen Kontingent nicht enthalten (Limit 0) – wird nicht genutzt.' });
      return make('unsupported', 'model', 7 * DAY, { resetOrigin: 'agentix-rule', temporary: false, summary: message });
    case 'too-large':
      // Anfrage größer als das Gratis-Token-Limit dieses Modells: Anfrage verkleinern; nur kurz meiden, nicht stundenlang sperren.
      return make('too-large', 'model', 10 * MIN, { resetOrigin: 'agentix-rule', summary: `Anfrage zu groß für das Gratis-Limit${error.tokenLimit ? ` (${error.tokenLimit.toLocaleString('de-DE')} Tokens/Min.)` : ''} – wird verkleinert.` });
    case 'bad-request': {
      // HTTP 400 nach Inhalt einordnen – nicht pauschal als Ausfall.
      if (/context|too long|maximum.*tokens|token limit|prompt is too long|reduce the length/.test(lower)) return make('context', 'none', null, { summary: 'Kontextfenster überschritten.' });
      if (/tool|function|schema|parameters|required\[|property is not defined|tool_choice|json schema/.test(lower)) return make('tool-schema', 'model', DAY, { resetOrigin: 'agentix-rule', summary: 'Das Modell lehnt die Werkzeugdefinitionen ab – für Agenten vorerst ungeeignet.' });
      if (/not supported|does not support|unsupported|not available for|modality/.test(lower)) return make('unsupported', 'model', 7 * DAY, { resetOrigin: 'agentix-rule', temporary: false, summary: message.slice(0, 200) });
      if (/safety|content policy|content_filter|blocked by|moderation/.test(lower)) return make('content-filter', 'none', null, { summary: 'Antwort vom Inhaltsfilter des Anbieters blockiert.' });
      return make('bad-request', 'model', backoff(HOUR, failures, DAY), { summary: message.slice(0, 200) });
    }
  }
  return make('unknown', 'none', null, { switchModel: false, summary: message });
}

export interface HealthEntry { until: string | null; cls: FailureClass; reason: string; failures: number; lastFailureAt: string; lastOkAt: string | null; userAction: string | null; v?: number; resetOrigin?: ResetOrigin }

/** Einträge vor Version 2 konnten Gemini-Minutenlimits fälschlich als „Zahlung nötig“ (24 h, ganzer Anbieter) führen – ignorieren. */
const live = (entry: HealthEntry | undefined, now: number): entry is HealthEntry => Boolean(entry?.until && Date.parse(entry.until) > now && !(entry.cls === 'payment-required' && !entry.v));
export interface HealthDoc { entries: Record<string, HealthEntry>; updatedAt: string | null }

export const healthKey = (scope: 'provider' | 'model', id: string) => `${scope === 'provider' ? 'p' : 'm'}_${id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 300)}`;

/** Gemeinsames Sperrbuch. Reine Logik – Laden/Speichern übernehmen Browser bzw. Runner. */
export class HealthBook {
  entries: Record<string, HealthEntry>;
  dirty = new Set<string>();
  constructor(doc?: Partial<HealthDoc> | null) { this.entries = { ...(doc?.entries ?? {}) }; }

  /** Grund der Sperre oder null. */
  blocked(providerId: string, modelKey: string, now = Date.now()): string | null {
    for (const key of [healthKey('provider', providerId), healthKey('model', modelKey)]) {
      const entry = this.entries[key];
      if (live(entry, now)) return `${entry.reason} (gesperrt bis ${new Date(entry.until!).toLocaleString('de-DE', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })})`;
    }
    return null;
  }

  /** Aktiver Sperreintrag (Anbieter vor Modell) oder null – z. B. für „wieder ab …“ in der Modellauswahl. */
  entry(providerId: string, modelKey: string, now = Date.now()): HealthEntry | null {
    for (const key of [healthKey('provider', providerId), healthKey('model', modelKey)]) {
      const entry = this.entries[key];
      if (live(entry, now)) return entry;
    }
    return null;
  }

  failures(providerId: string, modelKey: string) {
    return Math.max(this.entries[healthKey('provider', providerId)]?.failures ?? 0, this.entries[healthKey('model', modelKey)]?.failures ?? 0);
  }

  record(analysis: FailureAnalysis, providerId: string, modelKey: string, now = Date.now()) {
    if (analysis.scope === 'none' || !analysis.blockedUntil) return null;
    const key = healthKey(analysis.scope, analysis.scope === 'provider' ? providerId : modelKey);
    const previous = this.entries[key];
    this.entries[key] = { until: analysis.blockedUntil, cls: analysis.cls, reason: analysis.summary.slice(0, 300), failures: (previous?.failures ?? 0) + 1, lastFailureAt: new Date(now).toISOString(), lastOkAt: previous?.lastOkAt ?? null, userAction: analysis.userAction, v: 2, resetOrigin: analysis.resetOrigin };
    this.dirty.add(key);
    return key;
  }

  /** Erfolgreicher Aufruf: Fehlerzähler zurücksetzen (nur wenn es etwas zurückzusetzen gibt – spart Schreibvorgänge). */
  success(providerId: string, modelKey: string, now = Date.now()) {
    for (const key of [healthKey('provider', providerId), healthKey('model', modelKey)]) {
      const entry = this.entries[key];
      if (entry && (entry.failures > 0 || entry.until)) { this.entries[key] = { ...entry, failures: 0, until: null, lastOkAt: new Date(now).toISOString() }; this.dirty.add(key); }
    }
  }

  /** Aktive Sperren, z. B. für die Anzeige im Model Hub. */
  active(now = Date.now()) { return Object.entries(this.entries).filter(([, entry]) => live(entry, now)); }

  /** Geänderte Felder für einen Merge-Write (Punkt-Notation). */
  takeDirty(): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    for (const key of this.dirty) patch[`entries.${key}`] = this.entries[key];
    this.dirty.clear();
    if (Object.keys(patch).length) patch.updatedAt = new Date().toISOString();
    return patch;
  }
}
