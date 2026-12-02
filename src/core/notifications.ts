/**
 * Benachrichtigungen: gemeinsame Kategorien, Texte und Regeln für Worker (Versand) und App (Einstellungen, Verlauf).
 * Texte entstehen aus echten Ergebnissen – kein „fertig“, wenn Prüfungen fehlschlugen; kein „Error 429“, sondern was los
 * ist und wie es weitergeht.
 */

export type NotifyCategory =
  | 'run-completed' | 'repo-changes' | 'tests-failed' | 'run-failed' | 'needs-input' | 'missing-key' | 'missing-permission'
  | 'model-unavailable' | 'quota-reset' | 'worker-problem' | 'automation-ran' | 'automation-failed' | 'security';

export interface CategoryInfo { label: string; description: string; priority: 'high' | 'normal' | 'low'; defaultOn: boolean }

export const CATEGORIES: Record<NotifyCategory, CategoryInfo> = {
  'run-completed': { label: 'Auftrag fertig', description: 'Agent hat abgeschlossen und die Prüfung bestanden.', priority: 'normal', defaultOn: true },
  'repo-changes': { label: 'Änderungen im Repository', description: 'Commits oder Pull Request wurden erstellt.', priority: 'normal', defaultOn: true },
  'tests-failed': { label: 'Prüfung fehlgeschlagen', description: 'Auftrag beendet, aber Tests/Prüfungen schlugen fehl.', priority: 'high', defaultOn: true },
  'run-failed': { label: 'Auftrag fehlgeschlagen', description: 'Agent konnte nicht weiterarbeiten.', priority: 'high', defaultOn: true },
  'needs-input': { label: 'Eingabe nötig', description: 'Freigabe oder Antwort von dir erforderlich.', priority: 'high', defaultOn: true },
  'missing-key': { label: 'Schlüssel fehlt', description: 'Ein API-Schlüssel fehlt oder wurde abgelehnt.', priority: 'high', defaultOn: true },
  'missing-permission': { label: 'Berechtigung fehlt', description: 'Zugriff (z. B. auf ein Repository) wurde verweigert.', priority: 'high', defaultOn: true },
  'model-unavailable': { label: 'Modelle ausgelastet', description: 'Kein passendes kostenloses Modell frei – Auftrag wartet.', priority: 'normal', defaultOn: true },
  'quota-reset': { label: 'Weiter nach Reset', description: 'Kontingent wieder frei, Auftrag läuft weiter.', priority: 'low', defaultOn: false },
  'worker-problem': { label: 'Worker-Problem', description: 'Cloud-Worker startet nicht oder wurde neu gestartet.', priority: 'normal', defaultOn: true },
  'automation-ran': { label: 'Automation ausgeführt', description: 'Eine Automation lief erfolgreich.', priority: 'low', defaultOn: false },
  'automation-failed': { label: 'Automation fehlgeschlagen', description: 'Eine Automation brach ab.', priority: 'high', defaultOn: true },
  security: { label: 'Sicherheit', description: 'Sicherheitsrelevante Ereignisse (z. B. neue Geräte, abgelehnte Zugriffe).', priority: 'high', defaultOn: true },
};

export interface NotifyPrefs {
  categories?: Partial<Record<NotifyCategory, boolean>>;
  /** Ruhezeit „22:00“–„07:00“ in der Zeitzone des Nutzers; dringende Meldungen optional trotzdem. */
  quiet?: { from: string; to: string; timeZone: string; allowUrgent: boolean } | null;
  mutedProjects?: string[];
  /** Ältere Einstellungen (completed/approval/failed/paused) – werden übernommen. */
  completed?: boolean; approval?: boolean; failed?: boolean; paused?: boolean;
}

const LEGACY: Partial<Record<NotifyCategory, 'completed' | 'approval' | 'failed' | 'paused'>> = { 'run-completed': 'completed', 'repo-changes': 'completed', 'needs-input': 'approval', 'run-failed': 'failed', 'tests-failed': 'failed', 'model-unavailable': 'paused' };

export function categoryEnabled(prefs: NotifyPrefs | null | undefined, category: NotifyCategory): boolean {
  const explicit = prefs?.categories?.[category];
  if (typeof explicit === 'boolean') return explicit;
  const legacy = LEGACY[category];
  if (legacy && typeof prefs?.[legacy] === 'boolean') return prefs[legacy]!;
  return CATEGORIES[category].defaultOn;
}

/** Minuten seit Mitternacht in einer Zeitzone. */
function minutesIn(timeZone: string, now: number) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(now));
  return (Number(parts.find((part) => part.type === 'hour')?.value ?? 0) % 24) * 60 + Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
}
const toMinutes = (value: string) => { const [h, m] = value.split(':').map(Number); return (h % 24) * 60 + (m || 0); };

export function inQuietHours(quiet: NotifyPrefs['quiet'], now = Date.now()): boolean {
  if (!quiet) return false;
  const current = minutesIn(quiet.timeZone || 'Europe/Berlin', now);
  const from = toMinutes(quiet.from); const to = toMinutes(quiet.to);
  return from <= to ? current >= from && current < to : current >= from || current < to;
}

/** Deterministische Versandentscheidung mit Grund (für Verlauf und Tests). */
export function shouldNotify(prefs: NotifyPrefs | null | undefined, category: NotifyCategory, context: { projectId?: string | null; now?: number } = {}): { send: boolean; reason: string | null } {
  if (!categoryEnabled(prefs, category)) return { send: false, reason: `${CATEGORIES[category].label} abgeschaltet` };
  if (context.projectId && prefs?.mutedProjects?.includes(context.projectId)) return { send: false, reason: 'Projekt stummgeschaltet' };
  if (inQuietHours(prefs?.quiet, context.now) && !(prefs?.quiet?.allowUrgent && CATEGORIES[category].priority === 'high')) return { send: false, reason: 'Ruhezeit' };
  return { send: true, reason: null };
}

export interface RunOutcomeContext {
  title: string;
  checks?: { passed: number; total: number; failed: number } | null;
  commits?: number; pullRequest?: string | null;
  error?: string | null;
  resumeAt?: string | null;
  waitingFor?: string | null;
}

const short = (text: string, max = 70) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const clock = (iso: string) => new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', ...(Date.parse(iso) - Date.now() > 20 * 3600_000 ? { day: '2-digit', month: '2-digit' } : {}) });

/** Kategorie und Text aus dem echten Ergebnis eines Auftrags. */
export function composeRunNotification(kind: 'completed' | 'failed' | 'paused' | 'approval' | 'resumed', ctx: RunOutcomeContext): { category: NotifyCategory; title: string; body: string } {
  const name = `„${short(ctx.title)}“`;
  if (kind === 'completed') {
    if (ctx.checks && ctx.checks.failed > 0) return { category: 'tests-failed', title: 'Fertig – aber Prüfungen fehlgeschlagen', body: `${name}: ${ctx.checks.failed} von ${ctx.checks.total} Prüfungen fehlgeschlagen. Bitte ansehen, bevor du die Ergebnisse nutzt.` };
    const checks = ctx.checks && ctx.checks.total ? ` ${ctx.checks.passed} ${ctx.checks.passed === 1 ? 'Prüfung' : 'Prüfungen'} bestanden, keine Fehler.` : ' Keine automatische Prüfung möglich – Ergebnis bitte kurz ansehen.';
    if (ctx.pullRequest) return { category: 'repo-changes', title: 'Pull Request erstellt', body: `${name} ist fertig.${checks} PR: ${ctx.pullRequest}` };
    if (ctx.commits) return { category: 'repo-changes', title: 'Änderungen committet', body: `${name} ist fertig – ${ctx.commits} ${ctx.commits === 1 ? 'Commit' : 'Commits'}.${checks}` };
    return { category: 'run-completed', title: 'Auftrag fertig', body: `${name} ist abgeschlossen.${checks}` };
  }
  if (kind === 'approval') return { category: 'needs-input', title: 'Deine Freigabe wird gebraucht', body: `${name} wartet: ${short(ctx.waitingFor ?? 'Freigabe erforderlich', 160)}` };
  if (kind === 'resumed') return { category: 'quota-reset', title: 'Geht weiter', body: `Kontingent wieder frei – ${name} läuft weiter.` };
  const text = ctx.error ?? ctx.waitingFor ?? '';
  if (/schlüssel|api[- ]?key|token.*(fehlt|abgelehnt|ungültig)|401\b/i.test(text)) return { category: 'missing-key', title: 'Schlüssel fehlt oder ungültig', body: `${name} kann nicht weiter: ${short(text, 160)}` };
  if (/403\b|berechtigung|permission|nicht erlaubt|zugriff verweigert|access denied/i.test(text)) return { category: 'missing-permission', title: 'Berechtigung fehlt', body: `${name} braucht Zugriff: ${short(text, 160)}` };
  if (kind === 'paused') {
    const when = ctx.resumeAt ? ` Agentix macht ab ${clock(ctx.resumeAt)} automatisch weiter.` : '';
    if (/modell|limit|kontingent|ausgelastet|gesperrt|keine weiteren aufgaben/i.test(text)) return { category: 'model-unavailable', title: 'Kostenlose Modelle ausgelastet', body: `${name} wartet auf ein freies Modell.${when}` };
    return { category: 'model-unavailable', title: 'Auftrag pausiert', body: `${name}: ${short(text, 140)}${when}` };
  }
  return { category: 'run-failed', title: 'Auftrag fehlgeschlagen', body: `${name}: ${short(text || 'unbekannter Fehler', 180)}` };
}

export interface NotificationRecord { at: string; category: NotifyCategory; title: string; body: string; runId?: string | null; sent: number; skipped: string | null }
