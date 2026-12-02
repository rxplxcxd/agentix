import { personalizationPrompt } from '../../core/personalization';
import { learnFromExchange, memoryContext } from './memory';
import { chat, type ChatMsg, ProviderError } from '../../core/providers/chat';
import { providerTemplate } from '../../core/providers/registry';
import { ResourceBlockedError } from '../../core/resources/manager';
import { providerReachable, routeModel } from '../../core/router';
import { createRun } from '../../core/runs';
import { VIZ_PROMPT, wantsViz } from '../../core/viz';
import { modelDocId, type ChatMessage, type ModelRecord, type ProviderConfig, type RepoChoice } from '../../core/types';
import { makeId } from '../../core/util';
import { budgetAllows, costEur, DEFAULT_BUDGET, priceFor } from '../../core/budget';
import { isZeroCost } from '../../core/costPolicy';
import type { ExecutionPlan } from '../../core/capabilities';
import type { NumberedSource } from '../../core/chatContext';
import { gatherChatContext, workerReady, type Attachment, type GatherResult } from './chatTools';

/** Fähigkeiten und Anhänge einer Nachricht. */
export interface ChatExtras { plan: ExecutionPlan | null; capabilities: string[]; attachments: Attachment[] }
const NO_EXTRAS: ChatExtras = { plan: null, capabilities: [], attachments: [] };
const userMeta = (extras: ChatExtras) => ({ ...(extras.capabilities.length ? { capabilities: extras.capabilities } : {}), ...(extras.attachments.length ? { attachments: extras.attachments.map((file) => ({ name: file.name, bytes: file.bytes })) } : {}) });
import { budgetDoc, costPolicyNow, db, effectiveSettings, models, providerHealth, providers, resources, secrets } from '../state';
import { analyzeFailure, HealthBook, type FailureClass } from '../../core/providers/health';

export function browserEndpoint(provider: ProviderConfig) {
  const template = providerTemplate(provider.templateId);
  if (!template) throw new Error('Unbekannter Provider.');
  const key = template.id === 'github-models' ? secrets.value?.GITHUB_PAT ?? secrets.value?.[provider.secretName ?? ''] : secrets.value?.[provider.secretName ?? ''];
  if (template.keyRequired && !key) throw new Error(`Für ${template.label} liegt kein Schlüssel im entsperrten Tresor.`);
  return { template, baseUrl: (provider.baseUrl || template.baseUrl).replace(/\/$/, ''), apiKey: key ?? null };
}

// ---------------------------------------------------------------------------------------------------------------
// Browser-Erreichbarkeit: Bei Anbietern mit unbekanntem CORS-Verhalten wird beim ersten Netzwerkfehler geprüft, ob der
// Server erreichbar ist (no-cors-Anfrage). Erreichbar + CORS-Fehler ⇒ Anbieter erlaubt keine Browser-Aufrufe; das
// Ergebnis wird je Gerät gemerkt, damit die Modellauswahl es vorher weiß.
// ---------------------------------------------------------------------------------------------------------------
const CORS_KEY = 'agentix.browserCors';
function corsMemory(): Record<string, 'ok' | 'blocked'> { try { return JSON.parse(localStorage.getItem(CORS_KEY) ?? '{}') ?? {}; } catch { return {}; } }
function rememberCors(templateId: string, value: 'ok' | 'blocked') { try { const current = corsMemory(); if (current[templateId] === value) return; localStorage.setItem(CORS_KEY, JSON.stringify({ ...current, [templateId]: value })); } catch { /* privater Modus */ } }

/** Kann der Browser diesen Anbieter direkt aufrufen? null = ja, sonst Grund. */
export function browserReason(provider: ProviderConfig): string | null {
  const template = providerTemplate(provider.templateId);
  if (template && template.browserCors !== true && corsMemory()[template.id] === 'blocked') return 'Anbieter erlaubt keine direkten Browser-Aufrufe (geprüft).';
  const hasBrowserSecret = Boolean(secrets.value && (secrets.value[provider.secretName ?? ''] || (provider.templateId === 'github-models' && secrets.value.GITHUB_PAT)));
  return providerReachable({ ...provider, hasBrowserSecret }, 'browser');
}

/** Kann der Cloud-Worker stellvertretend antworten? null = ja, sonst Grund. */
export function relayReason(provider: ProviderConfig): string | null {
  const settings = effectiveSettings.value;
  if (settings.workerTarget !== 'own' && !settings.github?.installedAt) return 'Kein Cloud-Worker eingerichtet.';
  if (provider.templateId === 'ollama-local') return 'Nur mit lokalem PC-Worker verfügbar.';
  return providerReachable(provider, 'runner');
}

export type ChatAvailability = { model: ModelRecord; state: 'direct' | 'relay' | 'blocked' | 'unavailable'; reason: string | null; until: string | null };

/** Status jedes Modells für die Modellauswahl – vor dem Senden bekannt, nicht erst nach einem Fehler. */
export function chatModelOptions(): ChatAvailability[] {
  const book = new HealthBook(providerHealth.value);
  const policy = costPolicyNow();
  const result: ChatAvailability[] = [];
  for (const model of models.value) {
    if (!model.enabled || model.stale || (model.costClass === 'paid' && isZeroCost(policy))) continue;
    if (policy.zeroCostMode && model.costClass !== 'free' && model.costClass !== 'local' && model.costClass !== 'unknown') continue;
    const provider = providers.value.find((item) => item.id === model.providerId);
    if (!provider) continue;
    const entry = book.entry(model.providerId, model.id);
    if (entry) { result.push({ model, state: 'blocked', reason: entry.reason, until: entry.until }); continue; }
    const direct = browserReason(provider);
    if (!direct) { result.push({ model, state: 'direct', reason: null, until: null }); continue; }
    const relay = relayReason(provider);
    result.push(relay ? { model, state: 'unavailable', reason: direct.includes('Schlüssel') ? direct : `${direct} ${relay}`, until: null } : { model, state: 'relay', reason: direct, until: null });
  }
  const order = { direct: 0, relay: 1, blocked: 2, unavailable: 3 } as const;
  return result.sort((a, b) => order[a.state] - order[b.state] || a.model.label.localeCompare(b.model.label));
}

/**
 * Wie chatModelOptions, zusätzlich mit Kontingentprüfung des Resource Managers: Modelle, deren gemessenes oder vom
 * Anbieter gemeldetes Limit erreicht ist, gelten als pausiert (mit Grund und Freigabezeitpunkt).
 */
export async function chatModelOptionsChecked(): Promise<ChatAvailability[]> {
  const options = chatModelOptions();
  const checked = await Promise.all(options.map(async (option) => {
    if (option.state !== 'direct' && option.state !== 'relay') return option;
    const decision = await resources.check({ providerId: option.model.providerId, model: option.model.modelId, estimate: { inputTokens: 2000, outputTokens: 1000 }, purpose: 'chat', holder: 'picker' }).catch(() => null);
    return decision && !decision.allowed ? { ...option, state: 'blocked' as const, reason: decision.reasons[0] ?? 'Limit erreicht', until: decision.resumeAt } : option;
  }));
  const order = { direct: 0, relay: 1, blocked: 2, unavailable: 3 } as const;
  return checked.sort((a, b) => order[a.state] - order[b.state] || a.model.label.localeCompare(b.model.label));
}

/** Modell für den direkten Chat im Browser (nur kostenlose, im Browser erreichbare Provider mit Schlüssel im Tresor). */
export async function chooseChatModel(preferredKey: string | null, exclude: string[] = []) {
  const usable = providers.value.map((provider) => ({ ...provider, hasBrowserSecret: Boolean(secrets.value && (secrets.value[provider.secretName ?? ''] || (provider.templateId === 'github-models' && secrets.value.GITHUB_PAT))) }));
  const book = new HealthBook(providerHealth.value);
  const cors = corsMemory();
  return routeModel(models.value, usable, costPolicyNow(), resources, { required: [], preferQuality: false, preferSpeed: true, preferredKey, environment: 'browser', exclude,
    blocked: (providerId, modelKey) => {
      const provider = usable.find((item) => item.id === providerId);
      const template = provider ? providerTemplate(provider.templateId) : null;
      if (template && template.browserCors !== true && cors[template.id] === 'blocked') return 'Anbieter erlaubt keine direkten Browser-Aufrufe.';
      return book.blocked(providerId, modelKey);
    } });
}

/** Unterscheidet CORS-Sperre von echtem Verbindungsabbruch: Ist der Server ohne CORS erreichbar, blockiert CORS. */
async function probeCors(baseUrl: string): Promise<'blocked' | 'offline' | 'unknown'> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  try {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 6000);
    await fetch(baseUrl, { mode: 'no-cors', cache: 'no-store', signal: controller.signal }).finally(() => clearTimeout(timer));
    return 'blocked';
  } catch { return 'unknown'; }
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

export interface StreamState { text: string; model: ModelRecord | null; error: string | null; done: boolean; phase?: 'routing' | 'gathering' | 'waiting' | 'streaming' | 'retrying' | 'relay'; startedAt?: number; notice?: string | null; steps?: string[]; sources?: NumberedSource[] }

const shortLabel = (model: ModelRecord) => model.label.split('/').pop() ?? model.label;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Kurzer, verständlicher Grund für den Hinweis unter der Antwort. */
function shortReason(cls: FailureClass, summary: string) {
  const map: Partial<Record<FailureClass, string>> = {
    'model-gone': 'vom Anbieter eingestellt', 'quota-day': 'Tageslimit erreicht', 'quota-month': 'Monatskontingent erschöpft', 'rate-limit': 'Minutenlimit erreicht',
    outage: 'Anbieter gestört', network: 'nicht erreichbar', timeout: 'keine Antwort', auth: 'Schlüssel abgelehnt', 'payment-required': 'verlangt Guthaben',
    unsupported: 'für Chat nicht geeignet', 'tool-schema': 'Anfrage abgelehnt', 'bad-request': 'Anfrage abgelehnt', 'resource-guard': 'Limit-Schutz aktiv',
  };
  return map[cls] ?? summary.slice(0, 80);
}

let catalogRefreshAt = 0;
/** Eingestelltes Modell: aus der Auswahl nehmen und den Katalog im Hintergrund auffrischen (findet Nachfolger). */
async function retireModel(model: ModelRecord) {
  await db.value?.update(`models/${modelDocId(model.id)}`, { stale: true, updatedAt: new Date().toISOString() }).catch(() => undefined);
  if (Date.now() - catalogRefreshAt < 10 * 60_000) return;
  catalogRefreshAt = Date.now();
  void import('./modelHub').then((hub) => hub.syncModelCatalog()).catch(() => undefined);
}

function buildMessages(chatId: string, history: ChatMessage[], text: string, repo: RepoChoice | null = null, extra: string[] = []) {
  const recall = memoryContext(chatId, [text, ...history.slice(-2).map((message) => message.text.slice(0, 400))].join('\n'));
  const gathered = extra.length > 0;
  const messages: ChatMsg[] = [
    { role: 'system', content: [
      'Du bist Agentix, ein hilfreicher Assistent. Antworte präzise, gut strukturiert (Markdown) und auf Deutsch, außer der Nutzer schreibt in einer anderen Sprache oder wünscht es anders. Behaupte nie, selbst Werkzeuge ausgeführt, Dateien geändert oder Webseiten geöffnet zu haben.' + (gathered ? ' Agentix hat für diese Anfrage Daten gesammelt (unten) – nutze sie und nenne Lücken offen.' : ' Für Änderungen an Dateien, Code oder Abläufe mit Werkzeugen gibt es den Agentenmodus; für Recherche und Repository-Fragen die Fähigkeiten @Websuche, @DeepResearch und @Repository.'),
      personalizationPrompt(effectiveSettings.value.personalization, 'chat'),
      recall.prompt,
      wantsViz(text) && !extra.includes(VIZ_PROMPT) ? VIZ_PROMPT : '',
      repo && !gathered ? `In diesem Chat ist das GitHub-Repository ${repo.owner}/${repo.name} (Standardbranch ${repo.defaultBranch}) ausgewählt. Zum Lesen der Dateien im Chat: @Repository; für Änderungen den Agentenmodus.` : '',
      ...extra,
    ].filter(Boolean).join('\n\n') },
    ...history.filter((message) => message.role !== 'system' && message.text && message.status !== 'blocked' && message.kind !== 'progress').slice(-24).map((message) => ({ role: message.role as 'user' | 'assistant', content: message.text })),
    { role: 'user', content: text },
  ];
  return { messages, recall };
}

/**
 * Antwort über den Cloud-Worker für Anbieter, die keine Browser-Aufrufe erlauben. Die Antwort erscheint als normale
 * Chat-Nachricht, sobald der Worker fertig ist (Start eines GitHub-Workers dauert meist 30–60 s).
 */
async function sendViaWorker(chatId: string, history: ChatMessage[], text: string, model: ModelRecord, onUpdate: (state: StreamState) => void, repo: RepoChoice | null, extras: ChatExtras = NO_EXTRAS, gathered: GatherResult | null = null): Promise<StreamState> {
  const store = db.value!;
  const startedAt = Date.now();
  if (store.kind !== 'firestore') { const state = { text: '', model, error: 'Antworten über den Cloud-Worker brauchen die Cloud-Datenbank – bitte anmelden.', done: true }; onUpdate(state); return state; }
  const { messages } = buildMessages(chatId, history, text, repo, gathered?.system ?? []);
  const id = makeId('run');
  const run = createRun({ id, title: `Chat · ${text.split('\n')[0].slice(0, 70)}`, prompt: text, chatId, modes: [], preferredModel: model.id });
  run.chatRelay = { modelKey: model.id, messages: messages.map((message) => ({ role: message.role as 'system' | 'user' | 'assistant', content: message.content })), gather: gathered?.relay ?? null, capabilities: extras.capabilities };
  const now = new Date().toISOString();
  const userMessage: ChatMessage = { id: makeId('msg'), chatId, role: 'user', text, createdAt: now, status: 'done', runId: id, relay: true, ...userMeta(extras) };
  await store.batch([
    { type: 'set', path: `runs/${id}`, data: run as unknown as Record<string, unknown> },
    { type: 'set', path: `chats/${chatId}/messages/${userMessage.id}`, data: userMessage as unknown as Record<string, unknown> },
    { type: 'update', path: `chats/${chatId}`, data: { lastMessageAt: now, updatedAt: now } },
  ]);
  onUpdate({ text: '', model, error: null, done: false, phase: 'relay', startedAt });
  const { dispatchWorker } = await import('./runs');
  const result = await dispatchWorker(id);
  if (!result.ok) {
    await store.update(`runs/${id}`, { status: 'failed', error: result.reason, currentActivity: result.reason, endedAt: new Date().toISOString() }).catch(() => undefined);
    const state = { text: '', model, error: `Worker konnte nicht gestartet werden: ${result.reason}`, done: true };
    onUpdate(state); return state;
  }
  const state = { text: '', model, error: null, done: true };
  onUpdate(state);
  return state;
}

/**
 * Chat: Antwort wird echt gestreamt (SSE) und erst nach Abschluss gespeichert. Fällt ein Modell aus (eingestellt,
 * Limit, Störung, Verbindungsabbruch), antwortet automatisch das nächste geeignete kostenlose Modell – mit kurzem
 * Hinweis statt Fehlermeldung. Anbieter ohne Browser-Zugriff antworten über den Cloud-Worker.
 */
export async function sendDirectMessage(chatId: string, history: ChatMessage[], text: string, preferredKey: string | null, onUpdate: (state: StreamState) => void, signal: AbortSignal, repo: RepoChoice | null = null, extras: ChatExtras = NO_EXTRAS) {
  const store = db.value!;
  const options = chatModelOptions();
  const preferredOption = preferredKey ? options.find((option) => option.model.id === preferredKey) ?? null : null;
  const relayTarget = preferredOption?.state === 'relay' ? preferredOption.model : (!options.some((option) => option.state === 'direct') ? options.find((option) => option.state === 'relay')?.model ?? null : null);
  // Fähigkeiten: Daten deterministisch sammeln, bevor das Modell gefragt wird (funktioniert auch ohne Tool Calling).
  let gathered: GatherResult | null = null;
  if (extras.plan && extras.plan.pipelines.length) {
    const startedAt = Date.now();
    onUpdate({ text: '', model: null, error: null, done: false, phase: 'gathering', startedAt, steps: [] });
    const budgetModel = relayTarget ?? (await chooseChatModel(preferredKey)).chosen;
    gathered = await gatherChatContext(extras.plan, text, budgetModel, { repo, attachments: extras.attachments, workerReady: workerReady() });
    onUpdate({ text: '', model: null, error: null, done: false, phase: 'gathering', startedAt, steps: gathered.steps, sources: gathered.sources });
    if (gathered.relay && !relayTarget) {
      const relayModel = budgetModel && relayReason(providers.value.find((item) => item.id === budgetModel.providerId)!) === null ? budgetModel : options.find((option) => option.state === 'relay' || option.state === 'direct')?.model ?? null;
      if (relayModel) return sendViaWorker(chatId, history, text, relayModel, onUpdate, repo, extras, gathered);
      gathered.relay = null;
      gathered.notes.push('Suche im Browser gesperrt und kein Cloud-Worker verfügbar.');
    }
  }
  if (relayTarget) return sendViaWorker(chatId, history, text, relayTarget, onUpdate, repo, extras, gathered);

  const now = new Date().toISOString();
  const userMessage: ChatMessage = { id: makeId('msg'), chatId, role: 'user', text, createdAt: now, status: 'done', ...userMeta(extras) };
  // Nicht auf die Server-Bestätigung warten: Der lokale Cache zeigt die Nachricht sofort, die Anfrage startet parallel.
  const saving = store.batch([
    { type: 'set', path: `chats/${chatId}/messages/${userMessage.id}`, data: userMessage as unknown as Record<string, unknown> },
    { type: 'update', path: `chats/${chatId}`, data: { lastMessageAt: now, updatedAt: now } },
  ]).catch((error) => { console.warn('Nachricht nicht gespeichert', error); });
  const startedAt = Date.now();
  const sources = gathered?.sources ?? [];
  onUpdate({ text: '', model: null, error: null, done: false, phase: 'routing', startedAt, sources });
  const { messages, recall } = buildMessages(chatId, history, text, repo, gathered?.system ?? []);
  const gatherNote = gathered?.notes.length ? gathered.notes.join(' · ') : null;
  const excluded: string[] = [];
  const notes: string[] = [];
  const retried = new Set<string>();
  const finish = async (state: StreamState, model: ModelRecord | null, status: 'error' | 'blocked') => {
    onUpdate(state);
    await store.set(`chats/${chatId}/messages/${makeId('msg')}`, { id: makeId('msg'), chatId, role: 'assistant', text: state.text, createdAt: new Date().toISOString(), ...(model ? { providerId: model.providerId, model: model.modelId } : {}), status, error: state.error });
    return state;
  };

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const route = await chooseChatModel(preferredKey, excluded);
    if (!route.chosen) {
      const error = notes.length ? `Gerade konnte kein kostenloses Modell antworten (${notes.join(' · ')}). Bitte später erneut senden.` : route.explanation;
      return finish({ text: '', model: null, error, done: true }, null, 'blocked');
    }
    const model = route.chosen;
    const provider = providers.value.find((item) => item.id === model.providerId)!;
    const template = providerTemplate(provider.templateId);
    const notice = notes.length ? notes.join(' · ') : null;
    const state: StreamState = { text: '', model, error: null, done: false, phase: retried.has(model.id) ? 'retrying' : 'waiting', startedAt, notice, sources };
    onUpdate({ ...state });
    try {
      const estimate = { inputTokens: Math.ceil(JSON.stringify(messages).length / 3.5), outputTokens: 1500 };
      // Kostenpflichtiges Modell: Höchstkosten müssen ins Restbudget passen; danach Verbrauch buchen.
      const paidPrice = model.costClass === 'paid' ? priceFor(provider.templateId, model.modelId, model.pricing) : null;
      const rate = effectiveSettings.value.costPolicy.usdToEur ?? DEFAULT_BUDGET.usdToEur;
      if (model.costClass === 'paid') {
        const check = budgetAllows({ limitEur: effectiveSettings.value.costPolicy.budgetEur ?? null, usdToEur: rate }, budgetDoc.value?.spentEur ?? 0, paidPrice ? costEur({ inputTokens: estimate.inputTokens, outputTokens: 4000 }, paidPrice, rate) : null);
        if (isZeroCost(effectiveSettings.value.costPolicy) || !check.allowed) return finish({ ...state, error: isZeroCost(effectiveSettings.value.costPolicy) ? 'Kostenpflichtige Modelle sind ausgeschaltet (Einstellungen → Budget).' : check.reason, done: true }, model, 'blocked');
      }
      const response = await resources.guard({ providerId: model.providerId, model: model.modelId, estimate, purpose: 'chat', holder: `chat:${chatId}` }, () => chat(browserEndpoint(provider), { model: model.modelId, messages, stream: true, signal, maxTokens: 4000, onDelta: (delta) => { state.text += delta; state.phase = 'streaming'; onUpdate({ ...state }); } }));
      state.text = response.text || state.text;
      if (paidPrice) void db.value?.increment('meta/budget', { updatedAt: new Date().toISOString() }, { spentEur: costEur(response.usage, paidPrice, rate) }).catch(() => undefined);
      // Eine leere Antwort ist kein Ergebnis – sichtbar melden statt einer leeren Sprechblase.
      if (!state.text.trim()) throw new Error(response.toolCalls?.length ? 'Das Modell wollte Werkzeuge aufrufen statt zu antworten. Für Recherche @Websuche nutzen, für Arbeit mit Dateien den Agentenmodus.' : `Das Modell hat keine Antwort geliefert${response.finishReason ? ` (Abschlussgrund: ${response.finishReason})` : ''}. Bitte erneut senden oder ein anderes Modell wählen.`);
      if (template && template.browserCors !== true) rememberCors(template.id, 'ok');
      state.done = true;
      state.notice = [notice ? `${notice} – geantwortet hat ${shortLabel(model)}.` : null, gatherNote].filter(Boolean).join(' · ') || null;
      onUpdate({ ...state });
      const assistant: ChatMessage = { id: makeId('msg'), chatId, role: 'assistant', text: state.text, createdAt: new Date().toISOString(), providerId: model.providerId, model: model.modelId, usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens }, ...(recall.ids.length ? { memoryIds: recall.ids } : {}), ...(state.notice ? { notice: state.notice } : {}), ...(sources.length ? { sources: sources.map(({ n, title, url, origin }) => ({ n, title, url, origin })) } : {}), ...(extras.capabilities.length ? { capabilities: extras.capabilities } : {}), status: 'done' };
      await store.batch([
        { type: 'set', path: `chats/${chatId}/messages/${assistant.id}`, data: assistant as unknown as Record<string, unknown> },
        { type: 'update', path: `chats/${chatId}`, data: { lastMessageAt: assistant.createdAt, updatedAt: assistant.createdAt } },
      ]);
      await saving;
      void learnFromExchange({ chatId, history, userText: text, answer: state.text, usedIds: recall.ids, model, endpoint: browserEndpoint(provider) });
      return state;
    } catch (error) {
      if (signal.aborted) return finish({ ...state, error: 'Abgebrochen.', done: true }, model, 'error');
      // Bereits gestreamter Text bleibt erhalten – kein stilles Neustarten mitten in der Antwort.
      if (state.text.trim()) return finish({ ...state, error: 'Die Verbindung brach während der Antwort ab – die Antwort ist unvollständig. Bitte erneut senden.', done: true }, model, 'error');
      const kind = error instanceof ProviderError ? error.kind : null;
      if (kind === 'network') {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return finish({ ...state, error: 'Keine Internetverbindung. Bitte erneut senden, sobald du wieder online bist.', done: true }, model, 'error');
        if (template && template.browserCors !== true && await probeCors(browserEndpoint(provider).baseUrl) === 'blocked') {
          rememberCors(template.id, 'blocked');
          notes.push(`${template.label} erlaubt keine Browser-Aufrufe`);
          continue;
        }
      }
      // Einmaliger Verbindungsabbruch, Zeitüberschreitung oder Serverfehler: dasselbe Modell kurz erneut fragen.
      if ((kind === 'network' || kind === 'timeout' || kind === 'server') && !retried.has(model.id)) {
        retried.add(model.id);
        onUpdate({ ...state, phase: 'retrying' });
        await sleep(kind === 'server' ? 2500 : 1200);
        continue;
      }
      const analysis = error instanceof ResourceBlockedError
        ? { cls: 'resource-guard' as FailureClass, summary: error.message, markModelStale: false, switchModel: true }
        : await recordChatFailure(model, provider, error).catch(() => null);
      if (analysis?.markModelStale) await retireModel(model);
      const stop = !analysis || !analysis.switchModel || analysis.cls === 'context' || analysis.cls === 'content-filter' || analysis.cls === 'unknown';
      if (stop) {
        let message = error instanceof Error ? error.message : String(error);
        if (analysis?.cls === 'context') message = 'Der Chat ist zu lang für das Kontextfenster dieses Modells. Starte einen neuen Chat oder wähle ein Modell mit größerem Kontext.';
        return finish({ ...state, error: message, done: true }, model, 'error');
      }
      notes.push(`${shortLabel(model)}: ${shortReason(analysis.cls, analysis.summary)}`);
      excluded.push(model.id);
      // Fest gewähltes Modell fällt aus: ab jetzt automatisch das beste verfügbare.
      if (preferredKey === model.id) preferredKey = null;
    }
  }
  return finish({ text: '', model: null, error: `Gerade konnte kein kostenloses Modell antworten (${notes.join(' · ')}). Bitte später erneut senden.`, done: true }, null, 'blocked');
}
