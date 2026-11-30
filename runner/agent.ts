import type { ChatMsg, ToolCall } from '../src/core/providers/chat';
import { ProviderError } from '../src/core/providers/chat';
import { ResourceBlockedError } from '../src/core/resources/manager';
import type { RouteRequest } from '../src/core/router';
import { TOOL_BY_NAME, type ToolSpec } from '../src/core/tools/spec';
import type { AgentInstance, ModelRecord } from '../src/core/types';
import { errorMessage, truncate } from '../src/core/util';
import { estimateTokens } from './models';
import { toolSchemas } from './tools/index';

export type InterruptKind = 'pause' | 'cancel' | 'yield' | 'approval' | 'resource' | 'lease-lost' | 'no-progress' | 'turn-limit';
export class Interrupt extends Error {
  constructor(public kind: InterruptKind, public detail: string, public resumeAt: string | null = null) { super(detail); this.name = 'Interrupt'; }
}

export interface AgentHost {
  checkControl(agentId: string): Promise<void>;
  selectModel(agent: AgentInstance, request: Omit<RouteRequest, 'environment'>, exclude: string[]): Promise<ModelRecord>;
  callModel(agent: AgentInstance, model: ModelRecord, messages: ChatMsg[], tools: ToolSpec[], purpose: 'agent-step' | 'subagent'): Promise<import('../src/core/providers/chat').ChatResponse>;
  executeTool(agent: AgentInstance, call: ToolCall): Promise<string>;
  onAssistantText(agent: AgentInstance, text: string, final: boolean): void;
  progressMarker(): number;
  updateAgent(agent: AgentInstance, patch: Partial<AgentInstance>): Promise<void>;
  /** Liefert eine Nachfass-Nachricht, wenn der Agent zu früh aufhört (offene Aufgaben, Validierung). */
  followUp(agent: AgentInstance, finalText: string, round: number): string | null;
  documentedInputLimit(model: ModelRecord): number | null;
}

export interface AgentOptions {
  systemPrompt: string;
  tools: ToolSpec[];
  route: Omit<RouteRequest, 'environment'>;
  maxTurns: number;
  noProgressTurns: number;
  initialMessages?: ChatMsg[];
}

/** Rangfolge für die Werkzeugauswahl bei kleinen Kontextfenstern. */
const TOOL_PRIORITY = ['plan_tasks', 'start_task', 'complete_task', 'fail_task', 'report_status', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'run_command', 'git_status', 'git_diff', 'git_commit', 'spawn_subagent', 'web_search', 'fetch_url', 'run_python', 'download_file', 'archive_list', 'archive_extract', 'preview_web', 'browser_open', 'publish_artifact', 'save_note', 'blender_run', 'blender_render', 'git_push'];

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
  private excluded: string[] = [];
  private model: ModelRecord | null = null;

  constructor(private host: AgentHost, public agent: AgentInstance, private options: AgentOptions) {
    this.history = options.initialMessages?.length ? [{ role: 'system', content: options.systemPrompt }, ...options.initialMessages] : [{ role: 'system', content: options.systemPrompt }];
  }

  async run(task: string): Promise<string> {
    if (this.history.length === 1) this.history.push({ role: 'user', content: task });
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
      if (!this.model) this.model = await this.host.selectModel(this.agent, this.options.route, this.excluded);
      const model = this.model;
      const limit = this.host.documentedInputLimit(model);
      const contextBudget = Math.floor(Math.min(model.contextWindow ?? 32_000, limit ?? Number.POSITIVE_INFINITY) * 0.82);
      const tools = selectToolsForBudget(this.options.tools, Math.floor(contextBudget * 0.35));
      const toolTokens = estimateTokens(toolSchemas(tools));
      const messages = compactHistory(this.history, Math.max(1500, contextBudget - toolTokens - 600), limit && limit < 16_000 ? 2500 : 12_000);
      if (messages !== this.history && messages.length < this.history.length) this.history = messages;
      let response;
      try {
        response = await this.host.callModel(this.agent, model, messages, tools, this.agent.parentId ? 'subagent' : 'agent-step');
      } catch (error) {
        const switchable = error instanceof ResourceBlockedError || (error instanceof ProviderError && ['rate-limit', 'quota', 'server', 'timeout', 'not-found', 'unsupported'].includes(error.kind));
        if (switchable) {
          this.excluded.push(model.id); this.model = null;
          try { this.model = await this.host.selectModel(this.agent, this.options.route, this.excluded); turns -= 1; continue; }
          catch (routeError) {
            const resumeAt = error instanceof ResourceBlockedError ? error.decision.resumeAt : error instanceof ProviderError && error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs).toISOString() : null;
            throw new Interrupt('resource', `${errorMessage(error)} Keine geeignete kostenlose Alternative: ${errorMessage(routeError)}`, resumeAt);
          }
        }
        if (error instanceof ProviderError && error.kind === 'bad-request' && /context|token|too long|maximum/i.test(error.message) && this.history.length > 4) {
          this.history = compactHistory(this.history, Math.floor(contextBudget * 0.5), 1500); turns -= 1; continue;
        }
        throw error;
      }
      const text = response.text?.trim() ?? '';
      const calls = response.toolCalls ?? [];
      this.history.push({ role: 'assistant', content: text, toolCalls: calls.length ? calls : undefined, providerData: response.providerData });
      if (text) this.host.onAssistantText(this.agent, text, calls.length === 0);
      if (!calls.length) {
        if (!text) { empty += 1; if (empty >= 2) throw new Error('Das Modell hat zweimal keine Antwort geliefert.'); this.history.push({ role: 'user', content: 'Bitte setze die Arbeit fort oder antworte mit dem Ergebnis.' }); continue; }
        const nudge = this.host.followUp(this.agent, text, followUps);
        if (nudge && followUps < 4) { followUps += 1; this.history.push({ role: 'user', content: nudge }); continue; }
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
      for (const call of calls) this.history.push({ role: 'tool', toolCallId: call.id, name: call.name, content: results.get(call.id) ?? 'Nicht ausgeführt.' });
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
