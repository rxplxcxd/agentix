import { EMPTY_MEMORY, extractionPrompt, memoryPrompt, mergeMemories, parseExtraction, selectMemories, selectSummaries, worthExtracting, type MemoryItem, type MemoryStore } from '../../core/memory';
import { chat, type ChatMsg } from '../../core/providers/chat';
import type { ChatMessage, ModelRecord } from '../../core/types';
import { makeId } from '../../core/util';
import { chats, db, memory, resources } from '../state';

const current = (): MemoryStore => memory.value ?? EMPTY_MEMORY;

/** Kontext für eine Anfrage: passende Erinnerungen + Zusammenfassungen anderer Chats. */
export function memoryContext(chatId: string | null, query: string): { prompt: string; ids: string[] } {
  const store = current();
  if (!store.enabled) return { prompt: '', ids: [] };
  const memories = selectMemories(store.items, query, { limit: 10 }).map((entry) => entry.item);
  const summaries = selectSummaries(chats.value.filter((item) => !item.archived && item.summary).map((item) => ({ chatId: item.id, title: item.title, summary: item.summary ?? '', lastMessageAt: item.lastMessageAt })), query, chatId, 3);
  return { prompt: memoryPrompt(memories, summaries), ids: memories.map((item) => item.id) };
}

async function save(next: MemoryStore) {
  memory.value = next;
  await db.value?.set('meta/memory', next as unknown as Record<string, unknown>);
}

export async function updateMemory(patch: (store: MemoryStore) => MemoryStore) { await save({ ...patch(structuredClone(current())), updatedAt: new Date().toISOString() }); }
export const setMemoryEnabled = (enabled: boolean) => updateMemory((store) => ({ ...store, enabled }));
export const forgetMemory = (id: string) => updateMemory((store) => ({ ...store, items: store.items.filter((item) => item.id !== id) }));
export const forgetAll = () => updateMemory((store) => ({ ...store, items: [] }));
export const togglePin = (id: string) => updateMemory((store) => ({ ...store, items: store.items.map((item) => (item.id === id ? { ...item, pinned: !item.pinned } : item)) }));
export const editMemory = (id: string, text: string) => updateMemory((store) => ({ ...store, items: store.items.map((item) => (item.id === id ? { ...item, text: text.slice(0, 400), updatedAt: new Date().toISOString() } : item)) }));
export function addMemory(text: string, kind: MemoryItem['kind'] = 'fact') {
  const now = new Date().toISOString();
  return updateMemory((store) => ({ ...store, items: mergeMemories(store.items, [{ text: text.trim(), kind, tags: [], replaces: null }], { chatId: null, now, makeId: () => makeId('mem') }).items }));
}

/**
 * Nach einer Antwort: Erinnerungen vorschlagen lassen und Chat-Zusammenfassung aktualisieren. Läuft im Hintergrund,
 * nur wenn es sich lohnt (Heuristik), über denselben kostenlosen Anbieter und den Resource Manager.
 */
export async function learnFromExchange(input: { chatId: string; history: ChatMessage[]; userText: string; answer: string; usedIds: string[]; model: ModelRecord; endpoint: Parameters<typeof chat>[0] }) {
  const store = current();
  if (!store.enabled || !db.value) return;
  const count = input.history.filter((message) => message.role === 'user').length + 1;
  const hasSummary = Boolean(chats.value.find((item) => item.id === input.chatId)?.summary);
  // Anbieter mit konto-weitem Tageslimit (OpenRouter: 50 Anfragen/Tag für alle :free-Modelle) nicht für Routine-Auszüge verbrauchen.
  const scarce = Boolean(input.endpoint.template.accountWideDailyLimit);
  if (!worthExtracting(input.userText, count) && (hasSummary || scarce)) {
    if (input.usedIds.length) await bumpUses(input.usedIds);
    return;
  }
  const excerpt = [...input.history.slice(-6).map((message) => `${message.role === 'user' ? 'Nutzer' : 'Assistent'}: ${message.text.slice(0, 1500)}`), `Nutzer: ${input.userText.slice(0, 3000)}`, `Assistent: ${input.answer.slice(0, 2000)}`].join('\n\n');
  const messages: ChatMsg[] = [{ role: 'system', content: extractionPrompt(store.items) }, { role: 'user', content: excerpt }];
  try {
    const response = await resources.guard({ providerId: input.model.providerId, model: input.model.modelId, estimate: { inputTokens: Math.ceil((messages[0].content.length + excerpt.length) / 3.5), outputTokens: 400 }, purpose: 'summary', holder: `memory:${input.chatId}` }, () => chat(input.endpoint, { model: input.model.modelId, messages, maxTokens: 500, temperature: 0.1 }));
    const { memories, summary } = parseExtraction(response.text);
    const now = new Date().toISOString();
    const latest = current();
    const merged = mergeMemories(latest.items.map((item) => (input.usedIds.includes(item.id) ? { ...item, uses: item.uses + 1, lastUsedAt: now } : item)), memories, { chatId: input.chatId, now, makeId: () => makeId('mem') });
    await save({ ...latest, items: merged.items, updatedAt: now });
    if (summary) await db.value.update(`chats/${input.chatId}`, { summary });
  } catch { /* Gedächtnis ist optional – ein Fehler darf den Chat nie stören */ }
}

async function bumpUses(ids: string[]) {
  const now = new Date().toISOString();
  await updateMemory((store) => ({ ...store, items: store.items.map((item) => (ids.includes(item.id) ? { ...item, uses: item.uses + 1, lastUsedAt: now } : item)) })).catch(() => undefined);
}

