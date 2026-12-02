import { describe, expect, it } from 'vitest';
import { personalizationPrompt } from '../../src/core/personalization';
import { joinSpeech, sessionTranscript } from '../../src/web/services/speechText';
import { groupEvents } from '../../src/core/events';
import type { AgentEvent } from '../../src/core/types';

describe('Eigene Anweisungen', () => {
  it('erzeugt einen abgegrenzten Block mit Name, Anrede und Freitext', () => {
    const prompt = personalizationPrompt({ enabled: true, assistantName: 'Nova', userName: 'Alex', text: 'Antworte in Stichpunkten.', updatedAt: null }, 'agent');
    expect(prompt).toContain('Dein Name: Nova');
    expect(prompt).toContain('Sprich den Nutzer so an: Alex');
    expect(prompt).toContain('<user_instructions>\nDein Name: Nova');
    expect(prompt).toContain('Antworte in Stichpunkten.\n</user_instructions>');
    expect(prompt).toMatch(/Vorrang/);
  });
  it('ist leer, wenn nichts eingetragen oder ausgeschaltet ist', () => {
    expect(personalizationPrompt(undefined, 'chat')).toBe('');
    expect(personalizationPrompt({ enabled: true, assistantName: ' ', userName: '', text: '  ', updatedAt: null }, 'chat')).toBe('');
    expect(personalizationPrompt({ enabled: false, assistantName: 'Nova', userName: '', text: 'x', updatedAt: null }, 'chat')).toBe('');
  });
  it('kürzt sehr lange Texte auf das Maximum', () => {
    const prompt = personalizationPrompt({ enabled: true, assistantName: '', userName: '', text: 'a'.repeat(20_000), updatedAt: null }, 'chat');
    expect(prompt.length).toBeLessThan(12_600);
  });
});

describe('Diktat', () => {
  it('setzt Teilstücke mit einfachen Leerzeichen zusammen', () => {
    expect(joinSpeech('Hallo', ' Welt ', '', ',')).toBe('Hallo Welt,');
  });
  it('fügt fortlaufende Ergebnisse aneinander (Chrome)', () => {
    expect(sessionTranscript([{ transcript: 'Baue eine', isFinal: true }, { transcript: ' Web-App', isFinal: false }])).toBe('Baue eine Web-App');
  });
  it('doppelt kumulative Ergebnisse nicht (Safari)', () => {
    expect(sessionTranscript([{ transcript: 'Baue eine', isFinal: true }, { transcript: 'Baue eine Web-App', isFinal: false }])).toBe('Baue eine Web-App');
    expect(sessionTranscript([{ transcript: 'Baue eine Web-App', isFinal: true }, { transcript: 'Web-App', isFinal: true }])).toBe('Baue eine Web-App');
  });
});

describe('Visuelle Zwischenergebnisse', () => {
  const base = { runId: 'r', agentId: 'main', taskId: null, tool: null, detail: null, at: '2026-12-01T10:00:00.000Z' };
  it('Bilder stehen als eigene Meldung zwischen gebündelten Werkzeugaktionen', () => {
    const events = [
      { ...base, id: 'a', seq: 1, kind: 'tool', status: 'ok', title: 'Seite geöffnet' },
      { ...base, id: 'b', seq: 2, kind: 'artifact', status: 'ok', title: 'Ergebnis: shot.jpg', data: { kind: 'image', artifactId: 'x' } },
      { ...base, id: 'c', seq: 3, kind: 'artifact', status: 'ok', title: 'Ergebnis: log.txt', data: { kind: 'log' } },
      { ...base, id: 'd', seq: 4, kind: 'tool', status: 'ok', title: 'Befehl' },
    ] as unknown as AgentEvent[];
    const groups = groupEvents(events);
    expect(groups.map((group) => group.events.map((event) => event.id).join())).toEqual(['a', 'b', 'c,d']);
  });
});
