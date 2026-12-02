import type { ChatMsg, ToolCall } from '../src/core/providers/chat';
import { ProviderError } from '../src/core/providers/chat';
import { ResourceBlockedError } from '../src/core/resources/manager';
import type { RouteRequest } from '../src/core/router';
import { TOOL_BY_NAME, type ToolSpec } from '../src/core/tools/spec';
import type { AgentInstance, ModelRecord } from '../src/core/types';
import { errorMessage, truncate } from '../src/core/util';
import { estimateTokens } from './models';
import { toolSchemas } from './tools/index';

export type InterruptKind = 'pause' | 'cancel' | 'yield' | 'approval' | 'resource' | 'lease-lost' | 'no-progress' | 'turn-limit' | 'model-switch' | 'model-lock';
export class Interrupt extends Error {
  constructor(public kind: InterruptKind, public detail: string, public resumeAt: string | null = null) { super(detail); this.name = 'Interrupt'; }
}

export interface AgentHost {
  checkControl(agentId: string): Promise<void>;
  selectModel(agent: AgentInstance, request: Omit<RouteRequest, 'environment'>, exclude: string[]): Promise<ModelRecord>;
  callModel(agent: AgentInstance, model: ModelRecord, messages: ChatMsg[], tools: ToolSpec[], purpose: 'agent-step' | 'subagent', options?: { maxTokens?: number; rawContextTokens?: number }): Promise<import('../src/core/providers/chat').ChatResponse>;
  executeTool(agent: AgentInstance, call: ToolCall): Promise<string>;
  onAssistantText(agent: AgentInstance, text: string, final: boolean): void;
  progressMarker(): number;
  updateAgent(agent: AgentInstance, patch: Partial<AgentInstance>): Promise<void>;
  /** Liefert eine Nachfass-Nachricht, wenn der Agent zu früh aufhört (offene Aufgaben, Validierung, Übergabe, QA). */
  followUp(agent: AgentInstance, finalText: string, round: number): Promise<string | null>;
  documentedInputLimit(model: ModelRecord): number | null;
  /** Gelernte Token-Grenze pro Minute (Gratis-Tarife wie Groq: 6–8 K) – null = unbekannt/großzügig. */
  tokenBudget?(model: ModelRecord): number | null;
  learnTokenBudget?(model: ModelRecord, perMinute: number): void;
  /** Supervisor: kontrollierter Übergabepunkt vor jedem Modellaufruf (Nutzerwunsch, proaktiver Wechsel, abgelehnte Validierung). */
  beforeTurn?(agent: AgentInstance, loop: AgentLoop): Promise<SwitchOutcome | null>;
  /** Supervisor: Modellwechsel nach einem Fehler. null = kein Wechsel möglich/sinnvoll. Kann Interrupt werfen (Pause, Rückfrage). */
  onModelFailure?(agent: AgentInstance, model: ModelRecord, error: unknown, loop: AgentLoop): Promise<SwitchOutcome | null>;
  onTransientRetry?(agent: AgentInstance, model: ModelRecord, error: unknown, waitMs: number, attempt: number): void;
  /** Supervisor: Werkzeugauswahl je Phase (Validierung/Analyse nach Übergabe). */
  toolsForTurn?(agent: AgentInstance, tools: ToolSpec[]): ToolSpec[];
}

export interface SwitchOutcome { model: ModelRecord; history: ChatMsg[] | null }

export interface AgentOptions {
  systemPrompt: string;
  tools: ToolSpec[];
  /** Progressive Tool Disclosure: aktive Werkzeuge (Namen) – Schemata frisch aus der Registry. Ohne toolset: options.tools. */
  toolset?: import('./toolset').ActiveToolset;
  route: Omit<RouteRequest, 'environment'>;
  maxTurns: number;
  noProgressTurns: number;
  initialMessages?: ChatMsg[];
  /** Bereits gewähltes Modell (z. B. nach Übergabe beim Sitzungsstart). */
  initialModel?: ModelRecord | null;
  /** Modelle, die möglichst nicht verwendet werden sollen (unabhängige QA-Prüfung). */
  avoidModels?: string[];
}

/** Rangfolge für die Werkzeugauswahl bei kleinen Kontextfenstern. */
const TOOL_PRIORITY = ['plan_tasks', 'start_task', 'complete_task', 'fail_task', 'report_status', 'discover_tools', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'run_command', 'git_status', 'git_diff', 'git_commit', 'spawn_subagent', 'web_search', 'fetch_url', 'run_python', 'download_file', 'archive_list', 'archive_extract', 'preview_web', 'browser_open', 'publish_artifact', 'save_note', 'blender_run', 'blender_render', 'git_push'];

/** Kurzfassung eines Werkzeugs für knappe Token-Budgets: erster Satz der Beschreibung, gekürzte Parametertexte. */
export function compactToolSpec(spec: ToolSpec): ToolSpec {
  const shorten = (schema: unknown): unknown => {
    if (Array.isArray(schema)) return schema.map(shorten);
    if (!schema || typeof schema !== 'object') return schema;
    return Object.fromEntries(Object.entries(schema as Record<string, unknown>).map(([key, value]) => [key, key === 'description' && typeof value === 'string' ? value.split(/(?<=[.!?])\s/)[0].slice(0, 40) : key === 'properties' && value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, shorten(child)])) : shorten(value)]));
  };
  return { ...spec, description: spec.description.split(/(?<=[.!?])\s/)[0].slice(0, 160), parameters: shorten(spec.parameters) as ToolSpec['parameters'] };
}

export function selectToolsForBudget(tools: ToolSpec[], budgetTokens: number, required: string[] = []): ToolSpec[] {
  const ordered = [...tools].sort((a, b) => {
    const ra = required.includes(a.name) ? -1 : TOOL_PRIORITY.indexOf(a.name) === -1 ? 999 : TOOL_PRIORITY.indexOf(a.name);
    const rb = required.includes(b.name) ? -1 : TOOL_PRIORITY.indexOf(b.name) === -1 ? 999 : TOOL_PRIORITY.indexOf(b.name);
    return ra - rb;
  });
  const chosen: ToolSpec[] = []; let used = 0;
  for (const tool of ordered) {
    const cost = estimateTokens(toolSchemas([tool]));
    if (used + cost > budgetTokens && chosen.length >= 6) continue;
    chosen.push(tool); used += cost;
  }
  return chosen;
}

const REPEATABLE_READS = new Set(['read_file', 'list_files', 'search_files', 'file_info', 'git_status', 'git_diff', 'git_log', 'archive_list']);
const AGED = '\n[Ältere Ausgabe gekürzt – bei Bedarf erneut abrufen]';
const SUPERSEDED = '[Veraltet: dieselbe Abfrage wurde später erneut ausgeführt – siehe neueres Ergebnis]';

/**
 * Verlauf ohne Informationsverlust verschlanken (deterministisch, idempotent):
 * - Wiederholte lesende Abfragen (gleiches Werkzeug, gleiche Argumente): ältere Ergebnisse durch einen Verweis ersetzen.
 * - Große Ausgaben älterer Werkzeugaufrufe (außer den letzten keepRecent) auf Anfang + Ende kürzen – in 4er-Blöcken,
 *   damit sich der Anfang der Anfrage nur selten ändert (Präfix-Caching der Anbieter bleibt wirksam).
 * Nachrichten des Agenten, Aufträge und Entscheidungen bleiben unverändert.
 */
export function optimizeHistory(messages: ChatMsg[], keepRecent = 8, agedChars = 1200): ChatMsg[] {
  const keyOf = new Map<string, string>();
  for (const message of messages) if (message.role === 'assistant') for (const call of message.toolCalls ?? []) if (REPEATABLE_READS.has(call.name)) keyOf.set(call.id, `${call.name}:${JSON.stringify(call.arguments ?? {})}`);
  const toolIndexes: number[] = []; const lastByKey = new Map<string, number>();
  messages.forEach((message, index) => { if (message.role !== 'tool') return; toolIndexes.push(index); const key = keyOf.get(message.toolCallId ?? ''); if (key) lastByKey.set(key, index); });
  const ageCount = Math.floor(Math.max(0, toolIndexes.length - keepRecent) / 4) * 4;
  const aged = new Set(toolIndexes.slice(0, ageCount));
  let changed = false;
  const result = messages.map((message, index) => {
    if (message.role !== 'tool' || message.content === SUPERSEDED) return message;
    const key = keyOf.get(message.toolCallId ?? '');
    if (key && (lastByKey.get(key) ?? index) > index) { changed = true; return { ...message, content: SUPERSEDED }; }
    if (aged.has(index) && message.content.length > agedChars + AGED.length && !message.content.endsWith(AGED)) {
      changed = true;
      const half = Math.floor(agedChars / 2);
      return { ...message, content: `${message.content.slice(0, half)}\n…\n${message.content.slice(-half)}${AGED}` };
    }
    return message;
  });
  return changed ? result : messages;
}

/**
 * Verdichtet den Verlauf, ohne Tool-Aufruf/Ergebnis-Paare zu trennen. Ältere Schritte werden
 * deterministisch zusammengefasst (Werkzeug, Argumente, gekürztes Ergebnis).
 */
export function compactHistory(messages: ChatMsg[], budgetTokens: number, toolResultLimit: number): ChatMsg[] {
  const shrink = (message: ChatMsg): ChatMsg => (message.role === 'tool' && message.content.length > toolResultLimit ? { ...message, content: truncate(message.content, toolResultLimit) } : message);
  let working = messages.map(shrink);
  if (estimateTokens(working) <= budgetTokens) return working;
  const head = working.slice(0, 2); // System + Auftrag
  const rest = working.slice(2);
  let keepFrom = rest.length; let tokens = estimateTokens(head);
  while (keepFrom > 0 && tokens + estimateTokens(rest[keepFrom - 1]) < budgetTokens * 0.65) { keepFrom -= 1; tokens += estimateTokens(rest[keepFrom]); }
  // Schnitt nur am Beginn eines Assistant-Turns.
  while (keepFrom < rest.length && rest[keepFrom].role !== 'assistant') keepFrom += 1;
  const dropped = rest.slice(0, keepFrom);
  const kept = rest.slice(keepFrom);
  const summaryLines: string[] = [];
  for (const message of dropped) {
    if (message.role === 'assistant') {
      if (message.content) summaryLines.push(`Agent: ${truncate(message.content.replace(/\s+/g, ' '), 300)}`);
      for (const call of message.toolCalls ?? []) summaryLines.push(`→ ${call.name}(${truncate(JSON.stringify(call.arguments), 160)})`);
    } else if (message.role === 'tool') summaryLines.push(`  Ergebnis ${message.name}: ${truncate(message.content.replace(/\s+/g, ' '), 220)}`);
    else if (message.role === 'user') summaryLines.push(`Nutzer/System: ${truncate(message.content.replace(/\s+/g, ' '), 300)}`);
  }
  let summary = summaryLines.join('\n');
  const summaryBudget = Math.max(400, budgetTokens * 0.25) * 3.5;
  if (summary.length > summaryBudget) summary = `…\n${summary.slice(summary.length - summaryBudget)}`;
  working = [...head, { role: 'user', content: `[Verdichteter Verlauf früherer Schritte – Details sind in Dateien, Aufgaben und Notizen gespeichert]\n${summary}` }, ...kept];
  if (estimateTokens(working) > budgetTokens && kept.length > 2) return compactHistory(working.slice(0, 3).concat(kept.slice(Math.ceil(kept.length / 2)).filter((_m, index, list) => index > 0 || list[0].role === 'assistant')), budgetTokens, Math.max(800, Math.floor(toolResultLimit / 2)));
  return working;
}

export class AgentLoop {
  history: ChatMsg[];
  excluded: string[] = [];
  model: ModelRecord | null = null;
  task = '';
  /** Anzahl erfolgreicher Werkzeugaufrufe dieser Schleife (Fortschritt seit Start). */
  toolCallsDone = 0;
  private contextRetried = false;
  private transientRetries = 0;
  private shrunk = new Set<string>();
  /** Geschätzte Größe des ungekürzten Verlaufs (Vergleichsbasis für die Ersparnis-Statistik). */
  rawTokens = 0;

  constructor(private host: AgentHost, public agent: AgentInstance, public options: AgentOptions) {
    this.history = options.initialMessages?.length ? [{ role: 'system', content: options.systemPrompt }, ...options.initialMessages] : [{ role: 'system', content: options.systemPrompt }];
    this.model = options.initialModel ?? null;
  }

  get tools() { return this.options.toolset ? this.options.toolset.specs() : this.options.tools; }
  get toolset() { return this.options.toolset ?? null; }
  get route() { return this.options.route; }

  applySwitch(outcome: SwitchOutcome) { this.apply(outcome); }

  private apply(outcome: SwitchOutcome) {
    this.model = outcome.model;
    if (outcome.history) { this.history = outcome.history; this.contextRetried = false; }
  }

  private async pickModel() {
    const avoid = this.options.avoidModels ?? [];
    if (avoid.length) {
      try { return await this.host.selectModel(this.agent, this.options.route, [...this.excluded, ...avoid]); }
      catch { /* kein unabhängiges Modell verfügbar – dann dasselbe */ }
    }
    return this.host.selectModel(this.agent, this.options.route, this.excluded);
  }

  async run(task: string): Promise<string> {
    this.task = task;
    if (this.history.length === 1) this.history.push({ role: 'user', content: task });
    if (!this.rawTokens) this.rawTokens = estimateTokens(this.history);
    let turns = 0; let empty = 0; let followUps = 0;
    let lastProgress = this.host.progressMarker(); let lastProgressTurn = 0;
    await this.host.updateAgent(this.agent, { status: 'running' });
    for (;;) {
      await this.host.checkControl(this.agent.id);
      if (turns >= this.options.maxTurns) throw new Interrupt('turn-limit', `Rundenlimit dieser Sitzung (${this.options.maxTurns}) erreicht.`);
      const marker = this.host.progressMarker();
      if (marker !== lastProgress) { lastProgress = marker; lastProgressTurn = turns; }
      if (turns - lastProgressTurn > this.options.noProgressTurns) throw new Interrupt('no-progress', `Seit ${this.options.noProgressTurns} Schritten kein messbarer Fortschritt – Lauf zur Prüfung pausiert.`);
      turns += 1;
      if (!this.model) this.model = await this.pickModel();
      // Kontrollierter Übergabepunkt: keine Werkzeugaufrufe in Arbeit, letzter Zustand gesichert.
      const planned = this.host.beforeTurn ? await this.host.beforeTurn(this.agent, this) : null;
      if (planned) this.apply(planned);
      const model = this.model!;
      const limit = this.host.documentedInputLimit(model);
      // Gratis-Tarife mit kleinem Token-Limit pro Minute (z. B. Groq 6–8 K): Antwortlänge, Werkzeuge und Verlauf passend
      // verkleinern, statt mit HTTP 413 abzubrechen.
      const perMinute = this.host.tokenBudget?.(model) ?? null;
      const maxOutput = perMinute ? Math.max(700, Math.min(4096, Math.floor(perMinute * 0.22))) : undefined;
      let contextBudget = Math.floor(Math.min(model.contextWindow ?? 32_000, limit ?? Number.POSITIVE_INFINITY) * 0.82);
      if (perMinute) contextBudget = Math.max(1800, Math.min(contextBudget, Math.floor(perMinute * 0.9) - (maxOutput ?? 0)));
      const tight = perMinute != null && perMinute < 40_000;
      const active = this.tools;
      const budgeted = selectToolsForBudget(tight ? active.map(compactToolSpec) : active, Math.floor(contextBudget * (tight ? 0.4 : 0.35)));
      const tools = this.host.toolsForTurn ? this.host.toolsForTurn(this.agent, budgeted) : budgeted;
      const toolTokens = estimateTokens(toolSchemas(tools));
      this.history = optimizeHistory(this.history);
      const messages = compactHistory(this.history, Math.max(1500, contextBudget - toolTokens - 600), limit && limit < 16_000 ? 2500 : 12_000);
      if (messages !== this.history && messages.length < this.history.length) this.history = messages;
      let response;
      try {
        response = await this.host.callModel(this.agent, model, messages, tools, this.agent.parentId ? 'subagent' : 'agent-step', { ...(maxOutput ? { maxTokens: maxOutput } : {}), rawContextTokens: this.rawTokens });
      } catch (error) {
        // Anfrage zu groß für das Gratis-Limit: Grenze merken und einmal verkleinert am selben Modell wiederholen.
        if (error instanceof ProviderError && error.kind === 'too-large' && !this.shrunk.has(model.id)) {
          this.shrunk.add(model.id);
          const learned = error.tokenLimit ?? Math.floor((estimateTokens(messages) + toolTokens) * 0.6);
          this.host.learnTokenBudget?.(model, learned);
          this.history = compactHistory(this.history, Math.max(1200, Math.floor(learned * 0.45)), 1500);
          turns -= 1; continue;
        }
        const isContext = error instanceof ProviderError && error.kind === 'bad-request' && /context|token|too long|maximum/i.test(error.message);
        // Erst verdichten; erst wenn das nicht reicht, übernimmt der Supervisor (Modell mit größerem Kontext oder frischer Kontext aus dem Übergabepaket).
        if (isContext && !this.contextRetried && this.history.length > 4) {
          this.contextRetried = true;
          this.history = compactHistory(this.history, Math.floor(contextBudget * 0.5), 1500); turns -= 1; continue;
        }
        // Vorübergehende Fehler (Serverfehler, Zeitüberschreitung, Netzwerk, kurzes Minutenlimit): am selben Modell
        // zweimal mit Wartezeit wiederholen, bevor gewechselt wird – ein einzelner 503 soll keine Übergabe auslösen.
        const transient = error instanceof ProviderError && (['server', 'timeout', 'network'].includes(error.kind) || (error.kind === 'rate-limit' && (error.retryAfterMs ?? 30_000) <= 60_000));
        if (transient && this.transientRetries < 2) {
          this.transientRetries += 1;
          const wait = error.kind === 'rate-limit' ? Math.min(60_000, (error.retryAfterMs ?? 20_000) + 1000) : this.transientRetries * 15_000;
          this.host.onTransientRetry?.(this.agent, model, error, wait, this.transientRetries);
          await new Promise((resolve) => setTimeout(resolve, wait));
          turns -= 1; continue;
        }
        this.transientRetries = 0;
        if (this.host.onModelFailure) {
          const outcome = await this.host.onModelFailure(this.agent, model, error, this);
          if (outcome) { this.apply(outcome); turns -= 1; continue; }
          throw error;
        }
        const switchable = error instanceof ResourceBlockedError || (error instanceof ProviderError && ['rate-limit', 'quota', 'server', 'timeout', 'not-found', 'unsupported'].includes(error.kind));
        if (switchable) {
          this.excluded.push(model.id); this.model = null;
          try { this.model = await this.host.selectModel(this.agent, this.options.route, this.excluded); turns -= 1; continue; }
          catch (routeError) {
            const resumeAt = error instanceof ResourceBlockedError ? error.decision.resumeAt : error instanceof ProviderError && error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs).toISOString() : null;
            throw new Interrupt('resource', `${errorMessage(error)} Keine geeignete kostenlose Alternative: ${errorMessage(routeError)}`, resumeAt);
          }
        }
        throw error;
      }
      this.transientRetries = 0;
      const text = response.text?.trim() ?? '';
      const calls = response.toolCalls ?? [];
      // Abgeschnittene Antworten sind kein vollständiges Arbeitsergebnis.
      if (!calls.length && response.finishReason === 'length') {
        this.history.push({ role: 'assistant', content: text });
        this.history.push({ role: 'user', content: 'Deine letzte Antwort wurde wegen der Ausgabelänge abgeschnitten und gilt nicht als Ergebnis. Fahre knapper fort oder nutze Werkzeuge (z. B. write_file) für lange Inhalte.' });
        continue;
      }
      this.history.push({ role: 'assistant', content: text, toolCalls: calls.length ? calls : undefined, providerData: response.providerData });
      this.rawTokens += estimateTokens({ text, calls });
      if (text) this.host.onAssistantText(this.agent, text, calls.length === 0);
      if (!calls.length) {
        if (!text) { empty += 1; if (empty >= 2) throw new Error('Das Modell hat zweimal keine Antwort geliefert.'); this.history.push({ role: 'user', content: 'Bitte setze die Arbeit fort oder antworte mit dem Ergebnis.' }); continue; }
        const nudge = await this.host.followUp(this.agent, text, followUps);
        if (nudge && followUps < 6) { followUps += 1; this.history.push({ role: 'user', content: nudge }); continue; }
        await this.host.updateAgent(this.agent, { status: 'completed', result: text, turns, endedAt: new Date().toISOString(), currentActivity: null });
        return text;
      }
      empty = 0;
      // Subagent-Starts derselben Antwort laufen parallel, alle anderen Werkzeuge in Reihenfolge.
      const parallel = calls.filter((call) => call.name === 'spawn_subagent');
      const sequential = calls.filter((call) => call.name !== 'spawn_subagent');
      const results = new Map<string, string>();
      let interrupt: Interrupt | null = null;
      for (const call of sequential) results.set(call.id, await this.host.executeTool(this.agent, call));
      if (parallel.length) {
        const settled = await Promise.allSettled(parallel.map((call) => this.host.executeTool(this.agent, call)));
        settled.forEach((item, index) => {
          if (item.status === 'fulfilled') results.set(parallel[index].id, item.value);
          else { if (item.reason instanceof Interrupt && !interrupt) interrupt = item.reason; results.set(parallel[index].id, `Fehler: ${errorMessage(item.reason)}`); }
        });
      }
      for (const call of calls) { const content = results.get(call.id) ?? 'Nicht ausgeführt.'; this.history.push({ role: 'tool', toolCallId: call.id, name: call.name, content }); this.rawTokens += estimateTokens(content); this.options.toolset?.touch(call.name); }
      this.options.toolset?.tick();
      this.toolCallsDone += calls.filter((call) => !String(results.get(call.id) ?? '').startsWith('Fehler')).length;
      if (interrupt) throw interrupt;
      if (turns % 3 === 0) await this.host.updateAgent(this.agent, { turns });
    }
  }
}

export function describeToolCall(call: ToolCall) {
  const spec = TOOL_BY_NAME.get(call.name);
  const args = call.arguments ?? {};
  const target = String(args.path ?? args.url ?? args.query ?? args.command ?? args.blendFile ?? args.repo ?? args.title ?? '').slice(0, 120);
  return `${spec?.label ?? call.name}${target ? `: ${target}` : ''}`;
}
