/**
 * Master Supervisor (deterministische Softwarelogik, keine zusätzliche KI-Instanz).
 *
 * Überwacht Agenten, Modelle, Limits und Übergaben eines Auftrags und führt Modellwechsel an kontrollierten
 * Übergabepunkten durch: Werkzeuge gestoppt → Journal dokumentiert → Checkpoint → Handoff Package → Kompatibilitäts-
 * prüfung → Kostenprüfung → Auswahl (Modus) → Kontextrekonstruktion → Validierung → Fortsetzung → Qualitätsprüfung.
 * Sämtlicher Zustand liegt in Firestore (Run.supervisor, runs/{id}/handoffs) und übersteht Worker-Abstürze.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChatMsg, ToolCall } from '../src/core/providers/chat';
import { evaluateCost, fallbackAllowed } from '../src/core/costPolicy';
import type { ResourceEvent } from '../src/core/resources/manager';
import { providerReachable } from '../src/core/router';
import { assessCompatibility, buildProfile, deriveRequirements, rankAssessments, RATING_LABEL, toProposal, type CompatAssessment, type TaskRequirements } from '../src/core/supervisor/compat';
import { buildHandoffPackage, handoffIntegrity, HANDOFF_FORMAT, HANDOFF_VALIDATION_PROMPT, isDocumentationFile, renderHandoff, type HandoffPackage } from '../src/core/supervisor/handoff';
import { ANALYSIS_TOOLS, classifyFailure, CONFIRM_HANDOFF_SPEC, decideSwitch, TRIGGER_LABEL, validateHandoffAck, type ClassifiedFailure } from '../src/core/supervisor/switch';
import type { ToolSpec } from '../src/core/tools/spec';
import { TOOL_SPECS } from '../src/core/tools/spec';
import type { AgentInstance, Checkpoint, HandoffRecord, ModelPolicy, ModelRecord, ModeId, PendingModelSwitch, Run, RunControl, SupervisorState, SwitchTrigger, TaskNode } from '../src/core/types';
import { DEFAULT_MODEL_POLICY } from '../src/core/types';
import { errorMessage, truncate } from '../src/core/util';
import { Interrupt, type AgentLoop, type SwitchOutcome } from './agent';
import type { EventBus } from './events';
import { estimateTokens, type ModelHub } from './models';
import { pad, type Repo } from './repo';
import type { ToolResult } from './tools/context';
import { git, headCommit } from './tools/git';

export const CONFIRM_HANDOFF_TOOL: ToolSpec = { ...CONFIRM_HANDOFF_SPEC, category: 'planning', label: 'Übergabe bestätigen', permission: 'read', requiresApproval: false, requires: [], parameters: CONFIRM_HANDOFF_SPEC.parameters as unknown as Record<string, unknown> };

export interface SupervisorHost {
  runId: string;
  repo: Repo;
  hub: ModelHub;
  events: EventBus;
  workspace: string;
  environment: 'runner' | 'local';
  pushEnabled: boolean;
  approvalWaitMs: number;
  run(): Run;
  tasks(): Map<string, TaskNode>;
  rootTaskId(): string | null;
  notes(): string[];
  modes(): ModeId[];
  autonomous(): boolean;
  gitEnabled(): boolean;
  baseCommit(): string | null;
  plannedStopAt(): number | null;
  checkpoint(reason: string): Promise<Checkpoint>;
  updateAgent(agent: AgentInstance, patch: Partial<AgentInstance>): Promise<void>;
  project(): Promise<HandoffPackage['project']>;
  documentedInputLimit(model: ModelRecord): number | null;
  spawnReview(instructions: string, avoidModels: string[]): Promise<ToolResult>;
  log(message: string): void;
}

interface AgentPhase { phase: 'validating' | 'analysis' | null; record: HandoffRecord | null; pkg: HandoffPackage | null; attempts: number; phaseTurns: number; reject: string | null }

export class Supervisor {
  state: SupervisorState = { handoffSeq: 0, pendingReview: null, reviews: 0 };
  policy: ModelPolicy = DEFAULT_MODEL_POLICY;
  records: HandoffRecord[] = [];
  private phases = new Map<string, AgentPhase>();
  private flagged = new Map<string, string>();
  private proactiveNoted = new Set<string>();
  private switchRequest: NonNullable<RunControl['modelSwitchRequest']> | null = null;
  private lastRequestAt: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private host: SupervisorHost) {}

  private get repo() { return this.host.repo; }
  private get events() { return this.host.events; }
  private phase(agentId: string): AgentPhase {
    let item = this.phases.get(agentId);
    if (!item) { item = { phase: null, record: null, pkg: null, attempts: 0, phaseTurns: 0, reject: null }; this.phases.set(agentId, item); }
    return item;
  }

  /** Zustand aus Firestore laden; unterbrochene Übergaben erkennen (Absturz während der Übergabe). */
  async load(settingsPolicy: ModelPolicy | undefined): Promise<{ interrupted: HandoffRecord[] }> {
    const run = this.host.run();
    this.policy = { ...DEFAULT_MODEL_POLICY, ...(settingsPolicy ?? {}), ...(run.modelPolicy ?? {}) };
    this.state = { handoffSeq: run.supervisor?.handoffSeq ?? 0, pendingReview: run.supervisor?.pendingReview ?? null, reviews: run.supervisor?.reviews ?? 0 };
    this.lastRequestAt = run.control?.modelSwitchRequest?.at ?? null;
    if (run.control?.modelSwitchRequest) this.switchRequest = run.control.modelSwitchRequest;
    this.records = (await this.repo.store.query<HandoffRecord>(this.repo.path('runs', this.host.runId, 'handoffs'), { orderBy: [['seq', 'desc']], limit: 20 })).map((doc) => doc.data);
    const interrupted = this.records.filter((record) => record.status === 'started' || record.status === 'validating');
    for (const record of interrupted) {
      record.status = 'interrupted';
      record.problems = [...record.problems, 'Worker endete während der Übergabe – Fortsetzung ab dem letzten gesicherten Checkpoint.'];
      await this.saveRecord(record);
      this.events.emit({ kind: 'handoff', agentId: record.agentId, status: 'warning', title: `Übergabe #${record.seq} wurde unterbrochen (${TRIGGER_LABEL[record.trigger]}). Ich setze mit dem letzten sicheren Zustand (Checkpoint #${record.checkpointSeq}) fort.`, data: { handoffSeq: record.seq, from: record.fromModel, to: record.toModel } });
    }
    return { interrupted };
  }

  private recordWarned = false;
  private async saveRecord(record: HandoffRecord) {
    record.updatedAt = new Date().toISOString();
    try {
      await this.repo.store.commit([{ type: 'set', path: this.repo.path('runs', this.host.runId, 'handoffs', pad(record.seq)), data: record as unknown as Record<string, unknown> }]);
    } catch (error) {
      // Ältere Firestore-Regeln kennen runs/*/handoffs noch nicht: Übergabe läuft weiter, nur das Protokoll fehlt.
      if (!this.recordWarned) { this.recordWarned = true; this.events.emit({ kind: 'handoff', status: 'warning', title: 'Übergabe-Protokoll konnte nicht gespeichert werden – bitte die Firestore-Regeln aktualisieren (Einrichtung → Datenbank).', detail: errorMessage(error) }); }
    }
    const index = this.records.findIndex((item) => item.seq === record.seq);
    if (index >= 0) this.records[index] = record; else this.records.unshift(record);
  }

  private async saveState(extra: Record<string, unknown> = {}) {
    await this.repo.updateRun(this.host.runId, { supervisor: this.state, ...extra });
  }

  /** Ressourcenereignisse (Resource Manager) → proaktiver Wechsel bei kritischer Auslastung. */
  notifyResource(event: ResourceEvent) {
    if (event.level === 'critical') this.flagged.set(`${event.providerId}::${event.model}`, event.message);
  }

  /** Steuerfelder des Auftrags (Polling in checkControl). */
  noteControl(control: RunControl | undefined) {
    const request = control?.modelSwitchRequest;
    if (request && request.at !== this.lastRequestAt) { this.lastRequestAt = request.at; this.switchRequest = request; }
  }

  // ───────────────────────────── Hooks der Agentenschleife ─────────────────────────────

  toolsForTurn(agent: AgentInstance, tools: ToolSpec[]): ToolSpec[] {
    const phase = this.phase(agent.id);
    if (!phase.phase) return tools;
    return [CONFIRM_HANDOFF_TOOL, ...tools.filter((tool) => ANALYSIS_TOOLS.includes(tool.name))];
  }

  /** Blockiert schreibende Werkzeuge, solange die Übergabe nicht validiert ist. */
  restriction(agent: AgentInstance, toolName: string): string | null {
    const phase = this.phase(agent.id);
    if (!phase.phase || ANALYSIS_TOOLS.includes(toolName)) return null;
    return `Fehler: Nach der Modellübergabe sind zunächst nur lesende Werkzeuge erlaubt. Bestätige den Zustand mit confirm_handoff, bevor du ${toolName} verwendest.`;
  }

  async beforeTurn(agent: AgentInstance, loop: AgentLoop): Promise<SwitchOutcome | null> {
    const phase = this.phase(agent.id);
    if (phase.phase) {
      phase.phaseTurns += 1;
      if (phase.phaseTurns > 8 && !phase.reject) phase.reject = 'Validierung nach der Übergabe wurde nicht abgeschlossen (8 Schritte ohne Bestätigung).';
    }
    if (phase.reject && loop.model) {
      const reason = phase.reject; phase.reject = null;
      const record = phase.record;
      if (record) { record.status = 'failed'; record.problems = [...record.problems, reason]; await this.saveRecord(record); }
      phase.phase = null;
      loop.excluded.push(loop.model.id);
      return this.serial(() => this.handoff(agent, loop, { trigger: 'model-error', detail: reason, resumeAt: null }, loop.model));
    }
    if (agent.id === 'main' && this.switchRequest && loop.model) {
      const request = this.switchRequest; this.switchRequest = null;
      await this.repo.updateRun(this.host.runId, { 'control.modelSwitchRequest': null });
      if (request.target === loop.model.id) {
        this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: `Modellwechsel nicht nötig: ${loop.model.label} arbeitet bereits an der Aufgabe.` });
        return null;
      }
      return this.serial(() => this.handoff(agent, loop, { trigger: 'user-request', detail: request.target ? `Nutzer wünscht ${request.target}` : 'Nutzer wünscht ein anderes Modell', resumeAt: null }, loop.model, request.target));
    }
    if (loop.model && this.flagged.has(loop.model.id) && this.policy.mode === 'auto' && this.host.hub.getProtection().autoModelSwitch) {
      const reason = this.flagged.get(loop.model.id)!; this.flagged.delete(loop.model.id);
      const assessments = await this.assess(agent, loop, null, loop.model);
      const best = rankAssessments(assessments)[0];
      if (best && best.rating === 'full' && best.modelKey !== loop.model.id) {
        this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'warning', title: `Das aktuelle Modell ${loop.model.label} nähert sich seinem kostenlosen Nutzungslimit. Ich sichere gerade den Arbeitsstand und prüfe geeignete Alternativen.`, detail: reason });
        return this.serial(() => this.handoff(agent, loop, { trigger: /Tag|day|24/i.test(reason) ? 'daily-quota' : 'rate-limit', detail: `Proaktiver Wechsel: ${reason}`, resumeAt: null }, loop.model, best.modelKey, true));
      }
      if (!this.proactiveNoted.has(loop.model.id)) {
        this.proactiveNoted.add(loop.model.id);
        this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: `${loop.model.label} nähert sich seinem Limit. Kein vollständig gleichwertiges kostenloses Modell verfügbar – ich arbeite weiter und wechsle erst, wenn es nötig wird.`, detail: reason });
      }
    }
    return null;
  }

  async onModelFailure(agent: AgentInstance, model: ModelRecord, error: unknown, loop: AgentLoop): Promise<SwitchOutcome | null> {
    const failure = classifyFailure(error);
    if (!failure) return null;
    loop.excluded.push(model.id);
    // Keine Endlos-Wechsel: nach vielen fehlgeschlagenen Modellen in Folge sicher pausieren statt weiter zu probieren.
    if (loop.excluded.length >= 12) throw new Interrupt('resource', `Nach ${loop.excluded.length} fehlgeschlagenen Modellen in Folge pausiert der Auftrag gesichert. Letzter Fehler: ${failure.detail.slice(0, 200)}`, new Date(Date.now() + 30 * 60_000).toISOString());
    return this.serial(() => this.handoff(agent, loop, failure, model));
  }

  /** Übergaben eines Auftrags laufen nacheinander (keine unkontrollierten parallelen Modellwechsel). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // ───────────────────────────── Bewertung ─────────────────────────────

  private requirements(agent: AgentInstance, loop: AgentLoop, pkg: HandoffPackage | null): TaskRequirements {
    // Benötigte Werkzeuge = tatsächlich genutzte + für offene Aufgaben geplante (nicht alle angebotenen).
    const used = new Set<string>();
    for (const message of loop.history) if (message.role === 'tool' && message.name) used.add(message.name);
    for (const task of this.host.tasks().values()) if (!['completed', 'cancelled', 'failed'].includes(task.status)) for (const tool of task.requiredTools) used.add(tool);
    // Mindestkontext: verdichtetes Paket + minimale Werkzeugauswahl (die Schleife kürzt Werkzeuglisten bei kleinem Kontext).
    const handoffTokens = pkg ? Math.ceil(renderHandoff(pkg, 2500).text.length / 3.5) : 1500;
    const schemaTokens = estimateTokens(loop.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    const taskText = `${this.host.run().title}\n${this.host.run().prompt}\n${agent.parentId ? loop.task : ''}`;
    const requirements = deriveRequirements({ modes: this.host.modes(), tools: [...used], taskText, historyTokens: estimateTokens(loop.history), handoffTokens, toolSchemaTokens: Math.min(schemaTokens, 2500) });
    // Ohne Verdichtung weiterarbeiten heißt: vollständiges Paket bzw. bisheriger Verlauf + Werkzeuge + Antwortreserve passen ins Fenster.
    const fullPackage = pkg ? Math.ceil(renderHandoff(pkg, Number.MAX_SAFE_INTEGER).text.length / 3.5) : 0;
    requirements.preferredContextTokens = Math.max(requirements.preferredContextTokens, Math.max(estimateTokens(loop.history), fullPackage) + Math.min(schemaTokens, 8000) + 2500);
    return requirements;
  }

  /** Bewertet alle registrierten Modelle für die konkrete Aufgabe des Agenten. */
  async assess(agent: AgentInstance, loop: AgentLoop, pkg: HandoffPackage | null, previous: ModelRecord | null, include: string[] = []): Promise<CompatAssessment[]> {
    const hub = this.host.hub;
    const requirements = this.requirements(agent, loop, pkg);
    const policy = hub.getPolicy();
    const previousProfile = previous ? buildProfile(previous) : null;
    const excluded = new Set(loop.excluded);
    const candidates = hub.models.filter((model) => model.enabled && ((!excluded.has(model.id) && model.id !== previous?.id && !hub.health.blocked(model.providerId, model.id)) || include.includes(model.id)))
      .sort((a, b) => Number(b.capabilities.includes('tools')) - Number(a.capabilities.includes('tools')) || b.qualityTier - a.qualityTier).slice(0, 30);
    const results: CompatAssessment[] = [];
    let checked = 0;
    for (const model of candidates) {
      const provider = hub.providers.find((item) => item.id === model.providerId) ?? null;
      const cost = evaluateCost(policy, provider, model.modelId, model.pricing);
      const costAllowed = cost.allowed && fallbackAllowed(policy, cost);
      const unreachable = provider ? providerReachable(provider, this.host.environment) : 'Provider nicht eingerichtet.';
      let decision = null; let usage: Awaited<ReturnType<ReturnType<Repo['ledger']>['read']>> = [];
      if (costAllowed && !unreachable && model.capabilities.includes('tools') && checked < 20) {
        checked += 1;
        decision = await hub.resources.check({ providerId: model.providerId, model: model.modelId, estimate: { inputTokens: 4000, outputTokens: 1500 }, purpose: 'agent-step', holder: 'supervisor' }).catch(() => null);
        usage = await hub.resources.usageRows(model.providerId, model.modelId).catch(() => []);
      }
      const profile = buildProfile(model, { usage, decision });
      if (unreachable) profile.dims.availability = { value: 0, source: 'measured', note: unreachable };
      results.push(assessCompatibility(requirements, profile, previousProfile, { costAllowed, costReason: cost.allowed ? 'Kostenpflichtiger automatischer Ersatz ist deaktiviert (Zero-Cost-Modus).' : cost.reason }));
    }
    return rankAssessments(results);
  }

  // ───────────────────────────── Übergabepaket ─────────────────────────────

  private async documentation(): Promise<Array<{ path: string; text: string }>> {
    const docs: Array<{ path: string; text: string }> = [];
    const ws = this.host.workspace;
    const candidates: string[] = [];
    for (const entry of await fs.readdir(ws).catch(() => [] as string[])) if (isDocumentationFile(entry)) candidates.push(entry);
    for (const entry of await fs.readdir(path.join(ws, 'docs')).catch(() => [] as string[])) if (isDocumentationFile(`docs/${entry}`)) candidates.push(`docs/${entry}`);
    for (const relative of candidates.sort().slice(0, 8)) {
      const text = await fs.readFile(path.join(ws, relative), 'utf8').catch(() => null);
      if (text) docs.push({ path: relative, text: text.slice(0, 20_000) });
    }
    return docs;
  }

  private async gitInfo(checkpoint: Checkpoint | null): Promise<HandoffPackage['git']> {
    if (!this.host.gitEnabled()) return null;
    const ws = this.host.workspace;
    const head = await headCommit(ws).catch(() => null);
    const base = this.host.baseCommit();
    const branch = (await git(ws, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() || null;
    const stat = base ? (await git(ws, ['diff', '--stat', base, 'HEAD'], { allowFail: true })).stdout.trim() : '';
    const log = (await git(ws, ['log', '-n', '8', '--format=%H%x09%s'], { allowFail: true })).stdout.trim();
    return { branch, baseCommit: base, headCommit: head, pushed: checkpoint?.git?.pushed ?? null, diffStat: stat ? truncate(stat, 3000) : null, recentCommits: log ? log.split('\n').map((line) => { const [sha, ...rest] = line.split('\t'); return { sha, subject: rest.join('\t').slice(0, 200) }; }) : [] };
  }

  async buildPackage(agent: AgentInstance, loop: AgentLoop, failure: ClassifiedFailure, from: ModelRecord | null, checkpoint: Checkpoint | null, seq: number): Promise<HandoffPackage> {
    const run = this.host.run();
    await this.events.flush().catch(() => undefined);
    const events = await this.repo.recentEvents(this.host.runId, 8).catch(() => []);
    const unconfirmed = await this.repo.store.query<{ tool: string; opKey: string; args: Record<string, unknown> }>(this.repo.path('runs', this.host.runId, 'journal'), { where: [['status', '==', 'started']], limit: 20 }).catch(() => []);
    const toolResults = loop.history.filter((message): message is ChatMsg & { role: 'tool' } => message.role === 'tool').slice(-12).map((message) => ({ tool: message.name ?? 'tool', content: message.content }));
    const approvalRequired = TOOL_SPECS.filter((spec) => spec.requiresApproval).map((spec) => spec.name).concat(this.host.autonomous() ? [] : ['browser_act']);
    const fromStatus = failure.trigger === 'user-request' ? 'vom Nutzer abgelöst' : `${TRIGGER_LABEL[failure.trigger]}${failure.resumeAt ? ` bis ${new Date(failure.resumeAt).toISOString()}` : ''}`;
    return buildHandoffPackage({
      runId: this.host.runId, seq, agent: { id: agent.id, role: agent.role, name: agent.name }, trigger: failure.trigger, reason: failure.detail, checkpointSeq: checkpoint?.seq ?? run.checkpointSeq,
      project: await this.host.project(),
      request: { title: run.title, prompt: run.prompt, modes: run.modes ?? [], agentInstructions: agent.parentId ? loop.task : null },
      tasks: [...this.host.tasks().values()], rootTaskId: this.host.rootTaskId(), currentTaskId: agent.taskId,
      notes: this.host.notes(), documentation: await this.documentation(), checkpointFiles: checkpoint?.files ?? [], git: await this.gitInfo(checkpoint),
      events: events.map((event) => ({ at: event.at, kind: event.kind, tool: event.tool, title: event.title, status: event.status, detail: event.detail })),
      recentToolResults: toolResults,
      tools: loop.tools.map((tool) => tool.name), approvalRequired, pushEnabled: this.host.pushEnabled, autonomous: this.host.autonomous(),
      unconfirmedExternalActions: unconfirmed.map((doc) => `${doc.data.tool} (${doc.data.opKey?.slice(0, 10) ?? doc.id})`),
      previousModel: from ? `${from.label} (${from.providerId})` : null, previousModelStatus: fromStatus, plannedStopAt: this.host.plannedStopAt() ? new Date(this.host.plannedStopAt()!).toISOString() : null,
      resourceNotes: [failure.detail],
      recoveryNotes: [],
    });
  }

  /** Neuer Kontext für das übernehmende Modell – passend zu dessen Kontextfenster. */
  rebuildContext(loop: AgentLoop, pkg: HandoffPackage, model: ModelRecord): { history: ChatMsg[]; omitted: string[]; compacted: string[] } {
    const limit = this.host.documentedInputLimit(model);
    const window = Math.min(model.contextWindow ?? 32_000, limit ?? Number.POSITIVE_INFINITY);
    const toolTokens = estimateTokens(loop.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    const budget = Math.max(1500, Math.floor(window * 0.82) - Math.min(toolTokens, Math.floor(window * 0.35)) - estimateTokens(loop.options.systemPrompt) - estimateTokens(loop.task) - 1800);
    const rendered = renderHandoff(pkg, budget);
    return {
      history: [
        { role: 'system', content: loop.options.systemPrompt },
        { role: 'user', content: loop.task },
        { role: 'assistant', content: 'Ich übernehme den laufenden Auftrag und lade das Übergabepaket.' },
        { role: 'user', content: `${rendered.text}\n\n${HANDOFF_VALIDATION_PROMPT}` },
      ],
      omitted: rendered.omitted, compacted: rendered.compacted,
    };
  }

  // ───────────────────────────── Übergabe ─────────────────────────────

  private hasProgress(loop: AgentLoop) {
    const run = this.host.run();
    return loop.toolCallsDone > 0 || [...this.host.tasks().values()].some((task) => task.id !== this.host.rootTaskId()) || run.checkpointSeq > 0;
  }

  /**
   * Führt eine Übergabe durch. Wirft Interrupt, wenn pausiert werden muss (kein Ersatz, Manual Lock, Rückfrage).
   * @param requestedTarget gewünschtes Zielmodell (Nutzerwunsch oder proaktiver Wechsel)
   */
  async handoff(agent: AgentInstance, loop: AgentLoop, failure: ClassifiedFailure, from: ModelRecord | null, requestedTarget: string | null = null, proactive = false): Promise<SwitchOutcome> {
    const fromLabel = from?.label ?? 'bisheriges Modell';
    if (!proactive && failure.trigger !== 'recovery') {
      this.events.emit({ kind: 'handoff', agentId: agent.id, taskId: agent.taskId, status: 'warning', title: failure.trigger === 'user-request' ? `Modellwechsel angefordert. Ich sichere den Arbeitsstand von ${fromLabel} und prüfe die Alternative.` : `${fromLabel}: ${TRIGGER_LABEL[failure.trigger]}. Ich sichere gerade den Arbeitsstand und prüfe geeignete Alternativen.`, detail: failure.detail, data: { trigger: failure.trigger, from: from?.id ?? null } });
    }
    const progress = this.hasProgress(loop);
    // 1–4: Keine neuen Werkzeugaufrufe (kontrollierter Punkt), Journal ist aktuell, Checkpoint sichern.
    const checkpoint = progress ? await this.host.checkpoint(`Modellwechsel (${TRIGGER_LABEL[failure.trigger]}) – ${fromLabel}`).catch((error) => { this.events.emit({ kind: 'handoff', status: 'error', title: `Checkpoint vor der Übergabe fehlgeschlagen: ${errorMessage(error)}` }); return null; }) : null;
    // 5: Handoff Package
    this.state.handoffSeq += 1;
    const seq = this.state.handoffSeq;
    const pkg = await this.buildPackage(agent, loop, failure, from, checkpoint, seq);
    const integrity = await handoffIntegrity(pkg);
    const now = new Date().toISOString();
    const record: HandoffRecord = {
      id: pad(seq), seq, runId: this.host.runId, agentId: agent.id, at: now, updatedAt: now, trigger: failure.trigger, reason: failure.detail, mode: this.policy.mode,
      fromModel: from?.id ?? null, toModel: null, checkpointSeq: pkg.checkpointSeq, packageFormat: HANDOFF_FORMAT, packageIntegrity: integrity,
      status: 'started', compat: null, candidates: [], recovery: null, validation: null, problems: [], package: pkg,
    };
    await this.saveRecord(record);
    await this.saveState();
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: `Übergabepaket v${seq} erstellt: ${pkg.completedTasks.length} erledigte, ${pkg.openTasks.length} offene Aufgaben, ${pkg.changedFiles.length} Dateien${checkpoint ? `, Checkpoint #${checkpoint.seq}` : ''}`, detail: `Format ${HANDOFF_FORMAT} · Integrität ${integrity.slice(0, 16)}…\nNächster Schritt: ${pkg.nextStep.title}`, data: { handoffSeq: seq, integrity } });
    // 6–9: Ersatzmodelle prüfen, Fähigkeiten vergleichen, Kosten/Kontingent prüfen, auswählen
    const assessments = await this.assess(agent, loop, pkg, from, failure.trigger === 'recovery' && requestedTarget ? [requestedTarget] : []);
    record.candidates = assessments.slice(0, 8).map(toProposal);
    const counts = (['full', 'mostly', 'limited', 'unsuitable'] as const).map((rating) => `${assessments.filter((item) => item.rating === rating).length} ${RATING_LABEL[rating].toLowerCase()}`).join(', ');
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: `Kompatibilitätsprüfung: ${counts}`, detail: assessments.slice(0, 8).map((item) => `${RATING_LABEL[item.rating]} (${item.score}) – ${item.label}${item.blockers.length ? `: ${item.blockers[0]}` : item.warnings.length ? `: ${item.warnings[0]}` : ''}`).join('\n') || 'Keine weiteren Modelle registriert.', data: { handoffSeq: seq, candidates: record.candidates } });
    const decision = decideSwitch(this.policy, assessments, { trigger: failure.trigger, requestedTarget });
    if (decision.action === 'pause' && failure.trigger === 'user-request') {
      // Ein abgelehnter Nutzerwunsch hält die Arbeit nicht an: das bisherige Modell arbeitet weiter.
      record.status = 'failed'; record.problems = [decision.reason];
      const rejected = assessments.find((item) => item.modelKey === requestedTarget);
      record.compat = rejected ? toProposal(rejected) : null;
      await this.saveRecord(record);
      this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'blocked', title: decision.reason, data: { handoffSeq: seq, target: requestedTarget } });
      return { model: from ?? loop.model!, history: null };
    }
    if (decision.action === 'pause') return this.pause(agent, record, decision.reason, failure, assessments);
    let target: CompatAssessment;
    if (decision.action === 'ask') {
      const chosen = await this.ask(agent, record, decision.reason, decision.ranked, failure, from);
      target = chosen;
    } else target = decision.target;
    return this.activate(agent, loop, record, pkg, target, from, progress);
  }

  private async pause(agent: AgentInstance, record: HandoffRecord, reason: string, failure: ClassifiedFailure, assessments: CompatAssessment[]): Promise<never> {
    record.status = 'paused'; record.problems = [reason];
    await this.saveRecord(record);
    const resumeAt = failure.resumeAt ?? (await this.earliestReset(assessments));
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'blocked', title: reason, detail: resumeAt ? `Frühestens fortsetzbar: ${new Date(resumeAt).toLocaleString('de-DE')}` : null, data: { handoffSeq: record.seq, trigger: failure.trigger } });
    throw new Interrupt(this.policy.mode === 'lock' ? 'model-lock' : 'resource', reason, resumeAt);
  }

  private async earliestReset(assessments: CompatAssessment[]) {
    const times: number[] = [];
    for (const item of assessments.slice(0, 8)) {
      const [providerId, model] = [item.providerId, item.modelKey.slice(item.providerId.length + 2)];
      const snapshots = await this.host.hub.resources.snapshots(providerId, model).catch(() => []);
      for (const snapshot of snapshots) if (snapshot.status === 'exhausted' && snapshot.resetAt) times.push(Date.parse(snapshot.resetAt));
    }
    return times.length ? new Date(Math.min(...times)).toISOString() : null;
  }

  /** Ask Before Switching: Vorschläge speichern und auf die Auswahl warten (oder kontrolliert pausieren). */
  private async ask(agent: AgentInstance, record: HandoffRecord, reason: string, ranked: CompatAssessment[], failure: ClassifiedFailure, from: ModelRecord | null): Promise<CompatAssessment> {
    const tasks = this.host.tasks();
    const pending: PendingModelSwitch = {
      handoffSeq: record.seq, agentId: agent.id, trigger: failure.trigger, reason, fromModel: from?.id ?? null, checkpointSeq: record.checkpointSeq, requestedAt: new Date().toISOString(),
      taskTitle: agent.taskId ? tasks.get(agent.taskId)?.title ?? null : this.host.run().title, mode: this.policy.mode, proposals: ranked.slice(0, 8).map(toProposal),
    };
    record.status = 'awaiting-choice';
    await this.saveRecord(record);
    await this.repo.updateRun(this.host.runId, { pendingModelSwitch: pending, status: 'waiting', waitingReason: `Modellwechsel: bitte Ersatzmodell wählen (${TRIGGER_LABEL[failure.trigger]})`, 'control.modelSwitchChoice': null });
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'warning', title: `${reason} ${pending.proposals.length} Vorschläge gespeichert.`, detail: pending.proposals.map((item) => `${RATING_LABEL[item.rating]} – ${item.label} (${item.score})`).join('\n'), data: { handoffSeq: record.seq, proposals: pending.proposals } });
    await this.events.flush();
    const deadline = Date.now() + this.host.approvalWaitMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const doc = await this.repo.run(this.host.runId);
      if (doc?.data.control?.cancelRequested) throw new Interrupt('cancel', 'Vom Nutzer abgebrochen.');
      const choice = doc?.data.control?.modelSwitchChoice;
      if (choice && choice.handoffSeq === record.seq) {
        const chosen = ranked.find((item) => item.modelKey === choice.modelKey);
        await this.repo.updateRun(this.host.runId, { pendingModelSwitch: null, status: 'running', waitingReason: null });
        if (chosen && chosen.rating !== 'unsuitable') return chosen;
        this.events.emit({ kind: 'handoff', status: 'blocked', title: 'Die Auswahl ist kein zulässiges Ersatzmodell – Auftrag pausiert.' });
        break;
      }
    }
    throw new Interrupt('model-switch', `Wartet auf Modellauswahl (${TRIGGER_LABEL[failure.trigger]}).`);
  }

  /** 10–13: Zielmodell aktivieren, Kontext rekonstruieren, Validierung anfordern, QA vormerken. */
  private async activate(agent: AgentInstance, loop: AgentLoop, record: HandoffRecord, pkg: HandoffPackage, target: CompatAssessment, from: ModelRecord | null, progress: boolean): Promise<SwitchOutcome> {
    const model = this.host.hub.modelByKey(target.modelKey);
    if (!model) throw new Interrupt('resource', `Ersatzmodell ${target.modelKey} ist nicht mehr registriert.`);
    await this.host.updateAgent(agent, { model: model.modelId, providerId: model.providerId });
    let history: ChatMsg[] | null = null;
    const notes: string[] = [];
    if (progress) {
      const rebuilt = this.rebuildContext(loop, pkg, model);
      history = rebuilt.history;
      if (rebuilt.compacted.length || rebuilt.omitted.length) notes.push(`An Kontextfenster ${model.contextWindow ?? 'unbekannt'} angepasst: verdichtet ${rebuilt.compacted.join(', ') || '–'}, ausgelassen ${rebuilt.omitted.join(', ') || '–'}.`);
      const phase = this.phase(agent.id);
      Object.assign(phase, { phase: 'validating', record, pkg, attempts: 0, phaseTurns: 0, reject: null });
      record.status = 'validating';
      if (from?.id !== model.id) {
        const head = this.host.gitEnabled() ? await headCommit(this.host.workspace).catch(() => null) : null;
        this.state.pendingReview = { handoffSeq: record.seq, sinceCommit: head, fromModel: from?.id ?? null, toModel: model.id, requestedAt: new Date().toISOString() };
      }
    } else {
      record.status = 'completed';
      notes.push('Wechsel vor Arbeitsbeginn – keine Zustandsübergabe nötig.');
    }
    record.toModel = model.id; record.compat = toProposal(target); record.recovery = { ok: true, notes };
    await this.saveRecord(record);
    await this.saveState();
    const same = from?.id === model.id;
    if (!same) this.events.emit({ kind: 'model', agentId: agent.id, status: 'info', title: `Modellwechsel: ${from?.label ?? '–'} → ${model.label} (${RATING_LABEL[target.rating]}, kostenlos)`, data: { providerId: model.providerId, model: model.modelId, handoffSeq: record.seq } });
    this.events.emit({ kind: 'handoff', agentId: agent.id, taskId: agent.taskId, status: 'ok', title: same ? `${model.label} setzt die Arbeit nach der Unterbrechung fort und bestätigt zuerst den wiederhergestellten Zustand.` : `${from ? `${from.label} wurde pausiert. ` : ''}${model.label} ist mit den benötigten Werkzeugen kompatibel und übernimmt die Aufgabe.`, detail: [`Bewertung: ${RATING_LABEL[target.rating]} (${target.score}/100)`, ...target.warnings.map((warning) => `Hinweis: ${warning}`), ...notes, progress ? 'Das neue Modell bestätigt zuerst den übernommenen Zustand.' : ''].filter(Boolean).join('\n'), data: { handoffSeq: record.seq, from: from?.id ?? null, to: model.id, trigger: record.trigger, rating: target.rating, score: target.score, checkpointSeq: record.checkpointSeq } });
    return { model, history };
  }

  /** Wiederaufnahme beim Sitzungsstart: anderes Modell als zuvor, unterbrochene Übergabe oder getroffene Auswahl. */
  async resumeAtStart(agent: AgentInstance, loop: AgentLoop, previousKey: string | null, interrupted: HandoffRecord[]): Promise<SwitchOutcome | null> {
    const run = this.host.run();
    const pending = run.pendingModelSwitch;
    if (pending) {
      const choice = run.control?.modelSwitchChoice;
      await this.repo.updateRun(this.host.runId, { pendingModelSwitch: null });
      if (pending.agentId === agent.id && choice && choice.handoffSeq === pending.handoffSeq) {
        const record = this.records.find((item) => item.seq === pending.handoffSeq) ?? null;
        const from = previousKey ? this.host.hub.modelByKey(previousKey) : null;
        if (previousKey) loop.excluded.push(previousKey);
        const assessments = await this.assess(agent, loop, (record?.package as HandoffPackage) ?? null, from);
        const chosen = assessments.find((item) => item.modelKey === choice.modelKey);
        if (record && chosen && chosen.rating !== 'unsuitable') {
          this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: `Deine Auswahl wird übernommen: ${chosen.label}.` });
          const pkg = await this.buildPackage(agent, loop, { trigger: record.trigger, detail: record.reason, resumeAt: null }, from, await this.repo.checkpoint(this.host.runId, run.checkpointSeq), record.seq);
          return this.activate(agent, loop, record, pkg, chosen, from, true);
        }
        this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'warning', title: 'Das gewählte Modell ist nicht mehr geeignet oder verfügbar – ich prüfe erneut.' });
      }
    }
    const incomplete = interrupted.find((record) => record.agentId === agent.id);
    const chosenKey = loop.model?.id ?? null;
    const modelChanged = Boolean(previousKey && chosenKey && previousKey !== chosenKey);
    if (!incomplete && !modelChanged) return null;
    const from = previousKey ? this.host.hub.modelByKey(previousKey) ?? null : null;
    const reason = incomplete ? `Übergabe #${incomplete.seq} wurde unterbrochen` : `Vorheriges Modell ${previousKey} ist in dieser Sitzung nicht verfügbar`;
    return this.serial(() => this.handoff(agent, loop, { trigger: 'recovery', detail: reason, resumeAt: null }, from, chosenKey));
  }

  // ───────────────────────────── Validierung & Qualität ─────────────────────────────

  async confirm(agent: AgentInstance, call: ToolCall): Promise<string> {
    const phase = this.phase(agent.id);
    if (!phase.phase || !phase.pkg || !phase.record) return 'Es gibt keine offene Übergabe zu bestätigen. Arbeite normal weiter.';
    phase.attempts += 1;
    const pkg = phase.pkg;
    const missing: string[] = [];
    for (const file of pkg.changedFiles) if (!(await fs.stat(path.join(this.host.workspace, file.path)).catch(() => null))) missing.push(file.path);
    const result = validateHandoffAck(pkg, call.arguments ?? {}, { availableTools: pkg.permissions.tools, filesAvailable: { ok: missing.length === 0, missing } });
    const record = phase.record;
    record.validation = { passed: result.passed && !result.uncertain, attempts: phase.attempts, checks: result.checks, analysisTurns: phase.phase === 'analysis' ? phase.phaseTurns : 0 };
    const failed = result.checks.filter((check) => !check.ok);
    if (result.passed && !result.uncertain) {
      phase.phase = null;
      record.status = 'completed';
      if (failed.length) record.problems = [...record.problems, ...failed.map((check) => check.note)];
      await this.saveRecord(record);
      this.events.emit({ kind: 'handoff', agentId: agent.id, taskId: agent.taskId, status: 'ok', title: `Übergabe validiert: ${result.checks.filter((check) => check.ok).length}/${result.checks.length} Prüfpunkte bestätigt`, detail: result.checks.map((check) => `${check.ok ? '✓' : '✗'} ${check.note}`).join('\n'), data: { handoffSeq: record.seq, attempts: phase.attempts } });
      return `Übergabe bestätigt. Alle Werkzeuge sind wieder freigegeben.${failed.length ? `\nHinweise: ${failed.map((check) => check.note).join('; ')}` : ''}\nNächster Schritt laut Paket: ${pkg.nextStep.title}${pkg.nextStep.taskId ? ` [${pkg.nextStep.taskId}]` : ''}.`;
    }
    phase.phase = 'analysis';
    if (phase.attempts >= 3) {
      phase.reject = `Validierung nach ${phase.attempts} Versuchen nicht bestanden: ${failed.map((check) => check.note).join('; ') || 'Modell meldet Unsicherheit'}`;
      record.problems = [...record.problems, phase.reject];
      await this.saveRecord(record);
      this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'error', title: 'Das übernehmende Modell konnte den Zustand nicht bestätigen – ich prüfe ein anderes Modell.', detail: phase.reject });
      return 'Validierung endgültig nicht bestanden. Die Übergabe wird an ein anderes Modell weitergegeben.';
    }
    await this.saveRecord(record);
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'warning', title: result.uncertain ? 'Das übernehmende Modell meldet Unsicherheit – zuerst Analyse (nur lesende Werkzeuge).' : `Validierung unvollständig (${failed.length} Abweichungen) – zuerst Analyse, keine Änderungen.`, detail: failed.map((check) => `✗ ${check.note}`).join('\n') || null, data: { handoffSeq: record.seq, attempts: phase.attempts } });
    return `${result.uncertain ? 'Du hast Unsicherheit gemeldet.' : 'Die Bestätigung weicht vom Plattformzustand ab:'}\n${failed.map((check) => `- ${check.note}`).join('\n')}\nAnalysiere zuerst mit lesenden Werkzeugen (list_files, read_file, git_status) und rufe dann confirm_handoff erneut mit korrekten Angaben auf. Ändere bis dahin nichts.`;
  }

  /** Nachfassen: offene Validierung, danach unabhängige QA-Prüfung nach einem Modellwechsel. */
  async followUp(agent: AgentInstance): Promise<string | null> {
    const phase = this.phase(agent.id);
    if (phase.phase) return 'Bitte bestätige zuerst den übernommenen Zustand mit dem Werkzeug confirm_handoff, bevor du weiterarbeitest oder abschließt.';
    return null;
  }

  async reviewBeforeCompletion(agent: AgentInstance): Promise<string | null> {
    if (agent.id !== 'main' || !this.state.pendingReview) return null;
    const review = this.state.pendingReview;
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: 'info', title: 'Qualitätskontrolle: Ich lasse die Änderungen seit der Modellübergabe unabhängig prüfen.', data: { handoffSeq: review.handoffSeq } });
    const ws = this.host.workspace;
    let diffStat = ''; let files = '';
    if (this.host.gitEnabled() && review.sinceCommit) {
      diffStat = (await git(ws, ['diff', '--stat', review.sinceCommit], { allowFail: true })).stdout.trim();
      files = (await git(ws, ['diff', '--name-only', review.sinceCommit], { allowFail: true })).stdout.trim();
    }
    const instructions = [
      `Unabhängige Qualitätsprüfung nach einem Modellwechsel (${review.fromModel ?? '–'} → ${review.toModel}).`,
      `Auftrag: ${this.host.run().title}`,
      review.sinceCommit ? `Prüfe alle Änderungen seit Commit ${review.sinceCommit.slice(0, 7)} (git_diff, read_file). Geänderte Dateien:\n${files || '– keine –'}\n${diffStat}` : 'Prüfe die geänderten Dateien im Arbeitsbereich.',
      'Bewerte Dateiänderungen, Codequalität, Tests (führe vorhandene Tests aus), Architekturentscheidungen und Git-Änderungen gegen den Auftrag. Ändere nichts.',
      'Antworte mit: Befunde (kritisch/mittel/gering) und Gesamturteil „Qualität gehalten“ oder „Nacharbeit nötig“.',
    ].join('\n\n');
    let result: ToolResult;
    try { result = await this.host.spawnReview(instructions, [review.toModel]); }
    catch (error) { if (error instanceof Interrupt) throw error; result = { content: `QA-Prüfung fehlgeschlagen: ${errorMessage(error)}`, isError: true }; }
    this.state.pendingReview = null; this.state.reviews += 1;
    await this.saveState();
    const record = this.records.find((item) => item.seq === review.handoffSeq);
    if (record) { record.problems = [...record.problems, ...(result.isError ? [truncate(result.content, 500)] : [])]; await this.saveRecord(record); }
    this.events.emit({ kind: 'handoff', agentId: agent.id, status: result.isError ? 'warning' : 'ok', title: result.isError ? 'Qualitätskontrolle nach Modellwechsel nicht vollständig möglich' : 'Qualitätskontrolle nach Modellwechsel abgeschlossen', detail: truncate(result.content, 3000), data: { handoffSeq: review.handoffSeq } });
    return `Unabhängige Qualitätsprüfung nach dem Modellwechsel:\n${truncate(result.content, 6000)}\n\nBehebe gemeldete Mängel (oder begründe, warum keine Änderung nötig ist) und gib dann die finale Zusammenfassung.`;
  }

  /** Für den Checkpoint: Übergabestatus je Agent. */
  describe() {
    return { policy: this.policy, handoffs: this.state.handoffSeq, pendingReview: Boolean(this.state.pendingReview), phases: Object.fromEntries([...this.phases.entries()].filter(([, value]) => value.phase).map(([key, value]) => [key, value.phase])) };
  }
}

export function isSwitchTrigger(value: string): value is SwitchTrigger { return value in TRIGGER_LABEL; }

