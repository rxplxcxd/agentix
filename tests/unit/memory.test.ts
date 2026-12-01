import { describe, expect, it } from 'vitest';
import { memoryPrompt, mergeMemories, parseExtraction, selectMemories, selectSummaries, similarity, worthExtracting, type MemoryItem } from '../../src/core/memory';

const now = '2026-12-01T10:00:00.000Z';
const item = (id: string, text: string, extra: Partial<MemoryItem> = {}): MemoryItem => ({ id, text, kind: 'fact', tags: [], pinned: false, source: null, uses: 0, lastUsedAt: null, createdAt: now, updatedAt: now, ...extra });
let counter = 0;
const ctx = { chatId: 'c1', now, makeId: () => `m${++counter}` };

describe('Gedächtnis', () => {
  it('liest JSON auch mit Code-Zaun und verwirft Geheimnisse', () => {
    const raw = '```json\n{"memories":[{"text":"Nutzer baut eine Einkaufslisten-App mit Preact.","kind":"project","tags":["preact"]},{"text":"Sein Passwort ist geheim123","kind":"fact"},{"text":"API key sk-abcdefghijk","kind":"fact"}],"summary":"Einkaufsliste planen."}\n```';
    const parsed = parseExtraction(raw);
    expect(parsed.memories.map((entry) => entry.text)).toEqual(['Nutzer baut eine Einkaufslisten-App mit Preact.']);
    expect(parsed.memories[0].kind).toBe('project');
    expect(parsed.summary).toBe('Einkaufsliste planen.');
    expect(parseExtraction('kein json').memories).toEqual([]);
  });

  it('führt Dubletten zusammen und ersetzt veraltete Einträge', () => {
    const items = [item('a', 'Nutzer arbeitet mit Preact und Firebase.'), item('b', 'Nutzer wohnt in Berlin.')];
    const first = mergeMemories(items, [{ text: 'Nutzer arbeitet mit Preact und Firebase.', kind: 'fact', tags: [], replaces: null }], ctx);
    expect(first.items).toHaveLength(2); expect(first.added).toHaveLength(0);
    const second = mergeMemories(items, [{ text: 'Nutzer wohnt jetzt in Hamburg.', kind: 'person', tags: [], replaces: 'b' }, { text: 'Nutzer mag kurze Antworten in Stichpunkten.', kind: 'preference', tags: [], replaces: null }], ctx);
    expect(second.items.find((entry) => entry.id === 'b')?.text).toBe('Nutzer wohnt jetzt in Hamburg.');
    expect(second.added.map((entry) => entry.kind)).toEqual(['preference']);
    expect(similarity('Nutzer arbeitet mit Preact', 'Der Nutzer arbeitet mit Preact')).toBeGreaterThan(0.6);
  });

  it('wählt passende Erinnerungen, Vorlieben und Angeheftetes', () => {
    const items = [
      item('a', 'Nutzer entwickelt ein Unreal-Spiel namens Skyforge.', { kind: 'project' }),
      item('b', 'Nutzer mag Antworten in Stichpunkten.', { kind: 'preference' }),
      item('c', 'Nutzer hat einen Hund namens Bello.'),
      item('d', 'Nutzer heißt Alex.', { pinned: true, kind: 'person' }),
    ];
    const ids = selectMemories(items, 'Wie baue ich in Skyforge ein Inventar mit Unreal?').map((entry) => entry.item.id);
    expect(ids[0]).toBe('a'); expect(ids).toContain('d'); expect(ids).toContain('b'); expect(ids).not.toContain('c');
    expect(memoryPrompt(items.slice(0, 1))).toContain('[Projekt] Nutzer entwickelt');
    expect(memoryPrompt([])).toBe('');
  });

  it('findet verwandte Chats über Zusammenfassungen, nicht den aktuellen', () => {
    const summaries = [
      { chatId: 'x', title: 'Firebase Regeln', summary: 'Firestore-Sicherheitsregeln für Nutzerdaten geschrieben.', lastMessageAt: now },
      { chatId: 'y', title: 'Urlaub', summary: 'Reiseplanung nach Italien.', lastMessageAt: now },
      { chatId: 'z', title: 'Firestore', summary: 'Firestore Indexe optimiert.', lastMessageAt: now },
    ];
    expect(selectSummaries(summaries, 'Meine Firestore Regeln blockieren Schreibzugriffe', 'z').map((entry) => entry.chatId)).toEqual(['x']);
  });

  it('extrahiert nur, wenn es sich lohnt', () => {
    expect(worthExtracting('Merk dir: ich nutze Tailwind', 1)).toBe(true);
    expect(worthExtracting('Ich arbeite bei einer Agentur', 1)).toBe(true);
    expect(worthExtracting('Was ist 2+2?', 1)).toBe(false);
    expect(worthExtracting('Was ist 2+2?', 6)).toBe(true);
  });
});
