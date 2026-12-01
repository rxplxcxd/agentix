import { personalizationPrompt } from '../../core/personalization';
import { learnFromExchange, memoryContext } from './memory';
import { chat, type ChatMsg, ProviderError } from '../../core/providers/chat';
import { providerTemplate } from '../../core/providers/registry';
import { ResourceBlockedError } from '../../core/resources/manager';
import { routeModel } from '../../core/router';
import type { ChatMessage, ModelRecord, ProviderConfig } from '../../core/types';
import { makeId } from '../../core/util';
import { db, effectiveSettings, models, providerHealth, providers, resources, secrets } from '../state';
import { analyzeFailure, HealthBook } from '../../core/providers/health';

export function browserEndpoint(provider: ProviderConfig) {
  const template = providerTemplate(provider.templateId);
  if (!template) throw new Error('Unbekannter Provider.');
  const key = template.id === 'github-models' ? secrets.value?.GITHUB_PAT ?? secrets.value?.[provider.secretName ?? ''] : secrets.value?.[provider.secretName ?? ''];
  if (template.keyRequired && !key) throw new Error(`Für ${template.label} liegt kein Schlüssel im entsperrten Tresor.`);
  return { template, baseUrl: (provider.baseUrl || template.baseUrl).replace(/\/$/, ''), apiKey: key ?? null };
}

/** Modell für den direkten Chat im Browser (nur kostenlose, CORS-fähige Provider mit Schlüssel im Tresor). */
export async function chooseChatModel(preferredKey: string | null) {
  const usable = providers.value.map((provider) => ({ ...provider, hasBrowserSecret: Boolean(secrets.value && (secrets.value[provider.secretName ?? ''] || (provider.templateId === 'github-models' && secrets.value.GITHUB_PAT))) }));
  const book = new HealthBook(providerHealth.value);
  return routeModel(models.value, usable, effectiveSettings.value.costPolicy, resources, { required: [], preferQuality: false, preferSpeed: true, preferredKey, environment: 'browser', blocked: (providerId, modelKey) => book.blocked(providerId, modelKey) });
}

/** Fehler eines Chat-Aufrufs ins gemeinsame Sperrbuch eintragen – Worker und Browser meiden das Modell dann ebenfalls. */
export async function recordChatFailure(model: ModelRecord, provider: ProviderConfig, error: unknown) {
  const template = providerTemplate(provider.templateId);
  const book = new HealthBook(providerHealth.value);
  const analysis = analyzeFailure(error, { dailyResetTimeZone: template?.dailyResetTimeZone ?? null, accountWideDaily: template?.accountWideDailyLimit ?? false, failures: book.failures(model.providerId, model.id) + 1 });
  if (!book.record(analysis, model.providerId, model.id)) return analysis;
  const patch = book.takeDirty();
  await db.value?.increment('meta/providerHealth', patch, {}).catch(() => undefined);
  return analysis;
}

export interface StreamState { text: string; model: ModelRecord | null; error: string | null; done: boolean; phase?: 'routing' | 'waiting' | 'streaming'; startedAt?: number }

/**
 * Direkter Chat: Antwort wird echt gestreamt (SSE) und erst nach Abschluss gespeichert (2 Writes pro Austausch).
 * Jeder Aufruf läuft über den Resource Manager (Kostenpolitik, Limits, Verbrauchsbuch).
 */
export async function sendDirectMessage(chatId: string, history: ChatMessage[], text: string, preferredKey: string | null, onUpdate: (state: StreamState) => void, signal: AbortSignal) {
  const store = db.value!;
  const now = new Date().toISOString();
  const userMessage: ChatMessage = { id: makeId('msg'), chatId, role: 'user', text, createdAt: now, status: 'done' };
  // Nicht auf die Server-Bestätigung warten: Der lokale Cache zeigt die Nachricht sofort, die Anfrage startet parallel.
  const saving = store.batch([
    { type: 'set', path: `chats/${chatId}/messages/${userMessage.id}`, data: userMessage as unknown as Record<string, unknown> },
    { type: 'update', path: `chats/${chatId}`, data: { lastMessageAt: now, updatedAt: now } },
  ]).catch((error) => { console.warn('Nachricht nicht gespeichert', error); });
  const startedAt = Date.now();
  onUpdate({ text: '', model: null, error: null, done: false, phase: 'routing', startedAt });
  const route = await chooseChatModel(preferredKey);
  if (!route.chosen) {
    const state = { text: '', model: null, error: route.explanation, done: true };
    onUpdate(state);
    await store.set(`chats/${chatId}/messages/${makeId('msg')}`, { id: makeId('msg'), chatId, role: 'assistant', text: '', createdAt: new Date().toISOString(), status: 'blocked', error: route.explanation });
    return state;
  }
  const model = route.chosen;
  const provider = providers.value.find((item) => item.id === model.providerId)!;
  const recall = memoryContext(chatId, [text, ...history.slice(-2).map((message) => message.text.slice(0, 400))].join('\n'));
  const messages: ChatMsg[] = [
    { role: 'system', content: [
      'Du bist Agentix, ein hilfreicher Assistent. Antworte präzise, gut strukturiert (Markdown) und auf Deutsch, außer der Nutzer schreibt in einer anderen Sprache oder wünscht es anders. Behaupte nie, Werkzeuge ausgeführt zu haben – im Chatmodus hast du keine Werkzeuge; für Arbeit an Dateien, Code oder Recherche gibt es den Agentenmodus.',
      personalizationPrompt(effectiveSettings.value.personalization, 'chat'),
      recall.prompt,
    ].filter(Boolean).join('\n\n') },
    ...history.filter((message) => message.role !== 'system' && message.text && message.status !== 'blocked').slice(-24).map((message) => ({ role: message.role as 'user' | 'assistant', content: message.text })),
    { role: 'user', content: text },
  ];
  const state: StreamState = { text: '', model, error: null, done: false, phase: 'waiting', startedAt };
  onUpdate({ ...state });
  try {
    const estimate = { inputTokens: Math.ceil(JSON.stringify(messages).length / 3.5), outputTokens: 1500 };
    const response = await resources.guard({ providerId: model.providerId, model: model.modelId, estimate, purpose: 'chat', holder: `chat:${chatId}` }, () => chat(browserEndpoint(provider), { model: model.modelId, messages, stream: true, signal, maxTokens: 4000, onDelta: (delta) => { state.text += delta; state.phase = 'streaming'; onUpdate({ ...state }); } }));
    state.text = response.text || state.text;
    // Eine leere Antwort ist kein Ergebnis – sichtbar melden statt einer leeren Sprechblase.
    if (!state.text.trim()) throw new Error(response.toolCalls?.length ? 'Das Modell wollte Werkzeuge nutzen – im Chatmodus gibt es keine. Für Arbeit mit Werkzeugen den Agentenmodus wählen.' : `Das Modell hat keine Antwort geliefert${response.finishReason ? ` (Abschlussgrund: ${response.finishReason})` : ''}. Bitte erneut senden oder ein anderes Modell wählen.`);
    state.done = true;
    onUpdate({ ...state });
    const assistant: ChatMessage = { id: makeId('msg'), chatId, role: 'assistant', text: state.text, createdAt: new Date().toISOString(), providerId: model.providerId, model: model.modelId, usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens }, ...(recall.ids.length ? { memoryIds: recall.ids } : {}), status: 'done' };
    await store.batch([
      { type: 'set', path: `chats/${chatId}/messages/${assistant.id}`, data: assistant as unknown as Record<string, unknown> },
      { type: 'update', path: `chats/${chatId}`, data: { lastMessageAt: assistant.createdAt, updatedAt: assistant.createdAt } },
    ]);
    await saving;
    void learnFromExchange({ chatId, history, userText: text, answer: state.text, usedIds: recall.ids, model, endpoint: browserEndpoint(provider) });
    return state;
  } catch (error) {
    let message = error instanceof Error ? error.message : String(error);
    if (error instanceof ProviderError && error.kind === 'network') message = `${providerTemplate(provider.templateId)?.label} ist aus dem Browser nicht erreichbar (CORS/Netzwerk). Nutze den Agentenmodus – dort ruft der Cloud-Worker das Modell auf.`;
    if (error instanceof ResourceBlockedError) message = `Resource Protection: ${error.message}`;
    if (signal.aborted) message = 'Abgebrochen.';
    else {
      const analysis = await recordChatFailure(model, provider, error).catch(() => null);
      if (analysis?.blockedUntil && analysis.scope !== 'none') message += ` – ${analysis.scope === 'provider' ? 'Anbieter' : 'Modell'} wird bis ${new Date(analysis.blockedUntil).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} gemieden; nächste Nachricht nutzt automatisch ein anderes kostenloses Modell.`;
      if (analysis?.userAction) message += ` ${analysis.userAction}`;
    }
    state.error = message; state.done = true;
    onUpdate({ ...state });
    await store.set(`chats/${chatId}/messages/${makeId('msg')}`, { id: makeId('msg'), chatId, role: 'assistant', text: state.text, createdAt: new Date().toISOString(), providerId: model.providerId, model: model.modelId, status: 'error', error: message });
    return state;
  }
}
