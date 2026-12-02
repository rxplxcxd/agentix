import { describe, expect, it } from 'vitest';
import { categoryEnabled, composeRunNotification, inQuietHours, shouldNotify } from '../../src/core/notifications';

describe('Benachrichtigungen', () => {
  it('Erfolg nur mit bestandener Prüfung – sonst eigene Kategorie, keine irreführende Erfolgsmeldung', () => {
    const ok = composeRunNotification('completed', { title: 'Projekt bauen', checks: { passed: 18, failed: 0, total: 18 } });
    expect(ok).toEqual({ category: 'run-completed', title: 'Auftrag fertig', body: '„Projekt bauen“ ist abgeschlossen. 18 Prüfungen bestanden, keine Fehler.' });
    const bad = composeRunNotification('completed', { title: 'Projekt bauen', checks: { passed: 3, failed: 2, total: 5 } });
    expect(bad.category).toBe('tests-failed');
    expect(bad.body).toContain('2 von 5 Prüfungen fehlgeschlagen');
    expect(composeRunNotification('completed', { title: 'X', checks: null }).body).toContain('Keine automatische Prüfung möglich');
  });

  it('Pause wegen Limits wird verständlich statt „Error 429“, mit Zeitpunkt', () => {
    const paused = composeRunNotification('paused', { title: 'Recherche', waitingFor: 'Derzeit sind keine weiteren Aufgaben ausführbar … Modell mit Tool Calling', resumeAt: '2026-12-03T08:00:00Z' });
    expect(paused.category).toBe('model-unavailable');
    expect(paused.title).toBe('Kostenlose Modelle ausgelastet');
    expect(paused.body).toContain('09:00');
  });

  it('fehlender Schlüssel und fehlende Berechtigung werden erkannt', () => {
    expect(composeRunNotification('failed', { title: 'A', error: 'Für Groq liegt kein Schlüssel vor.' }).category).toBe('missing-key');
    expect(composeRunNotification('failed', { title: 'A', error: 'git push: HTTP 403 Permission denied' }).category).toBe('missing-permission');
    expect(composeRunNotification('failed', { title: 'A', error: 'Absturz' }).category).toBe('run-failed');
  });

  it('Einstellungen: Kategorien, alte Einstellungen, stummgeschaltete Projekte, Ruhezeit mit dringenden Ausnahmen', () => {
    expect(categoryEnabled(null, 'quota-reset')).toBe(false);
    expect(categoryEnabled({ completed: false }, 'run-completed')).toBe(false); // ältere Einstellung übernommen
    expect(categoryEnabled({ completed: false, categories: { 'run-completed': true } }, 'run-completed')).toBe(true);
    expect(shouldNotify({ mutedProjects: ['p1'] }, 'run-completed', { projectId: 'p1' })).toEqual({ send: false, reason: 'Projekt stummgeschaltet' });
    const night = Date.parse('2026-12-02T22:30:00Z'); // 23:30 in Berlin
    const quiet = { quiet: { from: '22:00', to: '07:00', timeZone: 'Europe/Berlin', allowUrgent: true } };
    expect(inQuietHours(quiet.quiet, night)).toBe(true);
    expect(inQuietHours(quiet.quiet, Date.parse('2026-12-02T12:00:00Z'))).toBe(false);
    expect(shouldNotify(quiet, 'run-completed', { now: night })).toEqual({ send: false, reason: 'Ruhezeit' });
    expect(shouldNotify(quiet, 'needs-input', { now: night }).send).toBe(true);
    expect(shouldNotify({ quiet: { ...quiet.quiet, allowUrgent: false } }, 'needs-input', { now: night }).send).toBe(false);
  });
});
