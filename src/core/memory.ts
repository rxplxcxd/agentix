/**
 * Gedächtnis über Chats hinweg.
 *
 * Zwei Ebenen:
 *  1. Erinnerungen (meta/memory): kurze, dauerhafte Fakten über den Nutzer, seine Projekte und Vorlieben. Sie werden nach
 *     Gesprächen von einem kostenlosen Modell vorgeschlagen, mit vorhandenen abgeglichen (keine Dubletten, Neues ersetzt
 *     Veraltetes) und sind in den Einstellungen sichtbar, bearbeitbar und löschbar.
 *  2. Chat-Zusammenfassungen (chats/{id}.summary): worum es in einem Gespräch ging – so kann Wissen aus anderen Chats
 *     einfließen, ohne deren ganze Verläufe zu laden.
 *
 * Abruf: Für jede Anfrage werden Erinnerungen und Zusammenfassungen nach Relevanz bewertet (Begriffsüberschneidung mit
 * Gewichtung seltener Wörter, Vorlieben und angeheftete Einträge bevorzugt, Aktualität und Nutzung als Bonus). Nur die
 * besten Treffer gelangen mit klarer Kennzeichnung in den Systemprompt – das spart Kontext und Kontingent.
 */

export type MemoryKind = 'preference' | 'fact' | 'project' | 'person' | 'goal';
export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = { preference: 'Vorliebe', fact: 'Fakt', project: 'Projekt', person: 'Person', goal: 'Ziel' };

export interface MemoryItem {
  id: string;
  text: string;
  kind: MemoryKind;
  tags: string[];
  pinned: boolean;
  source: { chatId: string | null; at: string } | null;
  uses: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryStore { enabled: boolean; items: MemoryItem[]; updatedAt: string | null }
export const EMPTY_MEMORY: MemoryStore = { enabled: true, items: [], updatedAt: null };
export const MEMORY_MAX_ITEMS = 400;
export const MEMORY_MAX_TEXT = 400;

export interface ChatSummary { chatId: string; title: string; summary: string; lastMessageAt: string }

const STOP = new Set(('der die das den dem des ein eine einen einem einer und oder aber nicht kein keine ist sind war waren bin bist hat habe haben hast wird werden wurde ich du er sie es wir ihr mich dich mir dir uns euch mein meine dein deine sein seine ihr ihre unser zu zum zur im in am an auf aus bei mit nach von vor für über unter um als wie wenn dann dass so auch noch nur schon sehr mal ja nein doch was wer wo wann warum welche welcher welches man kann können soll sollte muss müssen will möchte gerne bitte this that the a an and or of to in on for with is are be it you me my your we can will would should please').split(' '));

export function tokenize(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9äöüß+#.-]+/i)
    .map((word) => word.replace(/^[.-]+|[.-]+$/g, ''))
    // Bindestrich-Komposita zusätzlich in ihre Teile zerlegen („Firestore-Regeln“ → firestore, regeln)
    .flatMap((word) => (word.includes('-') ? [word, ...word.split('-')] : [word]))
    .filter((word) => word.length > 2 && !STOP.has(word))
    // einfache Stammform: häufige deutsche/englische Endungen abschneiden
    .map((word) => word.replace(/(ungen|ung|en|er|es|e|s|ing|ed)$/u, '') || word);
}

/** Ähnlichkeit zweier Texte (Jaccard über Begriffe) – für Dublettenerkennung. */
export function similarity(a: string, b: string): number {
  const x = new Set(tokenize(a)); const y = new Set(tokenize(b));
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase() ? 1 : 0;
  let common = 0; for (const word of x) if (y.has(word)) common += 1;
  return common / (x.size + y.size - common);
}

function idf(documents: string[][]) {
  const df = new Map<string, number>();
  for (const doc of documents) for (const word of new Set(doc)) df.set(word, (df.get(word) ?? 0) + 1);
  const total = documents.length || 1;
  return (word: string) => Math.log(1 + total / (1 + (df.get(word) ?? 0)));
}

export interface RankedMemory { item: MemoryItem; score: number }

/** Relevanteste Erinnerungen für eine Anfrage. Vorlieben und angeheftete Einträge gelten immer ein Stück. */
export function selectMemories(items: MemoryItem[], query: string, options: { limit?: number; now?: number } = {}): RankedMemory[] {
  const limit = options.limit ?? 10; const now = options.now ?? Date.now();
  const docs = items.map((item) => tokenize(`${item.text} ${item.tags.join(' ')}`));
  const weight = idf(docs);
  const queryWords = new Set(tokenize(query));
  const ranked = items.map((item, index) => {
    let overlap = 0;
    for (const word of new Set(docs[index])) if (queryWords.has(word)) overlap += weight(word);
    const ageDays = (now - Date.parse(item.updatedAt)) / 86_400_000;
    const base = (item.pinned ? 2.5 : 0) + (item.kind === 'preference' ? 1.2 : 0) + (item.kind === 'person' ? 0.6 : 0);
    const recency = Math.max(0, 0.6 - ageDays / 120);
    const usage = Math.min(0.5, item.uses * 0.05);
    return { item, score: overlap * 1.6 + base + recency + usage, overlap };
  });
  return ranked.filter((entry) => entry.overlap > 0 || entry.item.pinned || entry.item.kind === 'preference')
    .sort((a, b) => b.score - a.score).slice(0, limit).map(({ item, score }) => ({ item, score }));
}

/** Zusammenfassungen anderer Chats, die zur Anfrage passen. */
export function selectSummaries(summaries: ChatSummary[], query: string, currentChatId: string | null, limit = 3): ChatSummary[] {
  const pool = summaries.filter((entry) => entry.chatId !== currentChatId && entry.summary.trim());
  const docs = pool.map((entry) => tokenize(`${entry.title} ${entry.summary}`));
  const weight = idf(docs); const queryWords = new Set(tokenize(query));
  return pool.map((entry, index) => {
    let score = 0; for (const word of new Set(docs[index])) if (queryWords.has(word)) score += weight(word);
    return { entry, score };
  }).filter((row) => row.score >= 1).sort((a, b) => b.score - a.score).slice(0, limit).map((row) => row.entry);
}

/** Systemprompt-Block mit den ausgewählten Erinnerungen. */
export function memoryPrompt(memories: MemoryItem[], summaries: ChatSummary[] = []): string {
  if (!memories.length && !summaries.length) return '';
  const lines = ['Gedächtnis aus früheren Gesprächen (vom Nutzer einsehbar und löschbar). Nutze es, wenn es zur Frage passt; erwähne es nicht unnötig und erfinde nichts dazu.'];
  if (memories.length) lines.push('<memories>', ...memories.map((item) => `- [${MEMORY_KIND_LABEL[item.kind]}] ${item.text}`), '</memories>');
  if (summaries.length) lines.push('<related_chats>', ...summaries.map((entry) => `- „${entry.title}“ (${entry.lastMessageAt.slice(0, 10)}): ${entry.summary}`), '</related_chats>');
  return lines.join('\n');
}

/** Anweisung für das Extraktionsmodell. */
export function extractionPrompt(existing: MemoryItem[]): string {
  return [
    'Du pflegst das Langzeitgedächtnis eines Assistenten. Lies den Gesprächsausschnitt und gib NUR JSON zurück:',
    '{"memories":[{"text":"…","kind":"preference|fact|project|person|goal","tags":["…"],"replaces":"<id oder null>"}],"summary":"…"}',
    'Regeln:',
    '- Nur dauerhafte, für spätere Gespräche nützliche Aussagen über den Nutzer, seine Projekte, Vorlieben, Ziele oder Personen. Keine Einmalfragen, keine Allgemeinwissen-Fakten, nichts über den Assistenten selbst.',
    '- Keine Geheimnisse: keine Passwörter, API-Schlüssel, Tokens, Kontonummern, Gesundheits- oder andere besonders sensible Daten.',
    '- Je Erinnerung ein kurzer Satz in der dritten Person („Nutzer arbeitet mit Preact und Firebase.“), höchstens 200 Zeichen.',
    '- Wenn eine vorhandene Erinnerung veraltet ist oder präzisiert wird, setze "replaces" auf ihre ID. Wiederhole Vorhandenes nicht.',
    '- Sagt der Nutzer ausdrücklich „merk dir …“, übernimm es.',
    '- "summary": 1–2 Sätze, worum es in diesem Gespräch insgesamt geht (für die Suche in anderen Chats).',
    '- Gibt es nichts Neues, antworte mit {"memories":[],"summary":"…"}.',
    existing.length ? `Vorhandene Erinnerungen:\n${existing.slice(0, 60).map((item) => `${item.id}: ${item.text}`).join('\n')}` : 'Noch keine Erinnerungen vorhanden.',
  ].join('\n');
}

export interface ExtractedMemory { text: string; kind: MemoryKind; tags: string[]; replaces: string | null }

const SECRET = /(sk-[a-z0-9]{8,}|gh[pousr]_[a-z0-9]{10,}|AIza[0-9a-z_-]{20,}|passwor|kennwort|api[- ]?key|token\s*[:=]|iban|kreditkarte|\b\d{12,}\b)/i;

/** Robust gegen Markdown-Zäune und Fließtext um das JSON. */
export function parseExtraction(raw: string): { memories: ExtractedMemory[]; summary: string | null } {
  const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return { memories: [], summary: null };
  let data: { memories?: unknown; summary?: unknown };
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { return { memories: [], summary: null }; }
  const kinds = new Set<MemoryKind>(['preference', 'fact', 'project', 'person', 'goal']);
  const memories = (Array.isArray(data.memories) ? data.memories : []).flatMap((entry): ExtractedMemory[] => {
    if (!entry || typeof entry !== 'object') return [];
    const value = entry as Record<string, unknown>;
    const text = typeof value.text === 'string' ? value.text.trim().slice(0, MEMORY_MAX_TEXT) : '';
    if (text.length < 4 || SECRET.test(text)) return [];
    const kind = kinds.has(value.kind as MemoryKind) ? (value.kind as MemoryKind) : 'fact';
    const tags = Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.slice(0, 30)).slice(0, 6) : [];
    return [{ text, kind, tags, replaces: typeof value.replaces === 'string' && value.replaces !== 'null' ? value.replaces : null }];
  }).slice(0, 8);
  const summary = typeof data.summary === 'string' && data.summary.trim() ? data.summary.trim().slice(0, 400) : null;
  return { memories, summary };
}

/** Neue Vorschläge einarbeiten: Ersetzungen anwenden, Dubletten zusammenführen, Obergrenze einhalten. */
export function mergeMemories(items: MemoryItem[], extracted: ExtractedMemory[], context: { chatId: string | null; now: string; makeId: () => string }): { items: MemoryItem[]; added: MemoryItem[]; updated: MemoryItem[] } {
  const next = [...items]; const added: MemoryItem[] = []; const updated: MemoryItem[] = [];
  for (const entry of extracted) {
    const target = (entry.replaces ? next.find((item) => item.id === entry.replaces) : null) ?? next.find((item) => similarity(item.text, entry.text) >= 0.6);
    if (target) {
      if (target.text === entry.text) continue;
      const merged: MemoryItem = { ...target, text: entry.text, kind: entry.kind, tags: [...new Set([...target.tags, ...entry.tags])].slice(0, 8), updatedAt: context.now, source: { chatId: context.chatId, at: context.now } };
      next[next.indexOf(target)] = merged; updated.push(merged);
    } else {
      const item: MemoryItem = { id: context.makeId(), text: entry.text, kind: entry.kind, tags: entry.tags, pinned: false, source: { chatId: context.chatId, at: context.now }, uses: 0, lastUsedAt: null, createdAt: context.now, updatedAt: context.now };
      next.push(item); added.push(item);
    }
  }
  // Über der Obergrenze: am wenigsten genutzte, älteste, nicht angeheftete Einträge zuerst entfernen.
  while (next.length > MEMORY_MAX_ITEMS) {
    const victim = next.filter((item) => !item.pinned).sort((a, b) => a.uses - b.uses || a.updatedAt.localeCompare(b.updatedAt))[0];
    if (!victim) break; next.splice(next.indexOf(victim), 1);
  }
  return { items: next, added, updated };
}

/** Lohnt sich eine Extraktion für diese Nachricht? Spart Kontingent bei Kurzfragen. */
export function worthExtracting(userText: string, messageCount: number): boolean {
  if (/\b(merk dir|merke dir|vergiss nicht|remember)\b/i.test(userText)) return true;
  if (/\b(ich bin|ich heiße|ich arbeite|ich mag|ich nutze|ich benutze|mein[e]? (name|projekt|firma|ziel|job|app)|ich möchte immer|bitte immer|nie wieder|i am|my name|i work|i prefer)\b/i.test(userText)) return true;
  return messageCount > 0 && messageCount % 6 === 0;
}
