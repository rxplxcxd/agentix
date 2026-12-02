import { describe, expect, it } from 'vitest';

import { splitMessage } from '../../src/web/messages';

describe('Meldungen: Titel zuerst, Technisches in Details', () => {
  it('kurze Meldung bleibt ein Titel', () => {
    expect(splitMessage('Chat archiviert.')).toEqual({ title: 'Chat archiviert.', text: null, details: null });
  });
  it('lange Meldung: erster Satz als Titel, Rest als Erklärung', () => {
    const result = splitMessage('Agentenmodus wurde aktiviert: Die Anfrage verändert Code oder führt etwas aus – das kann nur der Agent.');
    expect(result.title).toBe('Agentenmodus wurde aktiviert');
    expect(result.text).toBe('Die Anfrage verändert Code oder führt etwas aus – das kann nur der Agent.');
    expect(result.details).toBeNull();
  });
  it('technische Fehlertexte wandern in die Details, nichts geht verloren', () => {
    const raw = 'Worker konnte nicht gestartet werden: GitHub antwortete mit HTTP 422 {"message":"Workflow does not have workflow_dispatch trigger"}';
    const result = splitMessage(raw);
    expect(result.title).toBe('Worker konnte nicht gestartet werden');
    expect(result.text).toBeNull();
    expect(result.details).toContain('HTTP 422');
  });
  it('Klammerzusatz wird zur Erklärung statt abgeschnitten', () => {
    const result = splitMessage('Das sieht nicht wie ein VAPID-Schlüssel aus (Firebase → Projekteinstellungen → Cloud Messaging → Web-Push-Zertifikate).');
    expect(result.title).toBe('Das sieht nicht wie ein VAPID-Schlüssel aus');
    expect(result.text).toBe('(Firebase → Projekteinstellungen → Cloud Messaging → Web-Push-Zertifikate).');
  });
  it('verständlicher Satz nach technischem Teil bleibt sichtbar (Diktat-Fehler)', () => {
    const result = splitMessage('Transkriptionsdienst gerade gestört (HTTP 503). Die Aufnahme bleibt erhalten – Mikrofon erneut tippen, um sie noch einmal zu senden.');
    expect(result.title).toBe('Transkriptionsdienst gerade gestört');
    expect(result.text).toBe('Die Aufnahme bleibt erhalten – Mikrofon erneut tippen, um sie noch einmal zu senden.');
    expect(result.details).toContain('HTTP 503');
  });
  it('Browser-Netzwerkfehler wird verständlich', () => {
    expect(splitMessage('TypeError: Failed to fetch').title).toBe('Keine Verbindung');
  });
});
