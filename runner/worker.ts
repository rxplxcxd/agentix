import { processWorkflows } from './automations';
import fs from 'node:fs/promises';
import os from 'node:os';
import { isTerminal } from '../src/core/tasks';
import { DEFAULT_RESOURCE_PROTECTION, DEFAULT_WORKER_BUDGET, type Run, type WorkerKind, type WorkerRecord } from '../src/core/types';
import { dayKey, errorMessage, makeId } from '../src/core/util';
import { WORKER_ENVIRONMENTS } from '../src/core/resources/worker';
import { RunSession, type RunOutcome } from './orchestrator';
import { nextOccurrence, occurrenceKey, type Automation } from '../src/core/automation';
import { createRun, workBranchFor } from '../src/core/runs';
import { PreconditionFailed } from './store/docstore';
import type { Repo } from './repo';
import type { ProcessResult } from './sandbox';
import type { Capabilities, GitHubContext } from './tools/context';
import { githubApi } from './tools/git';
import { availabilityReport } from './tools/index';

export const LEASE_MS = 5 * 60_000;
export const HEARTBEAT_MS = 60_000;

export interface WorkerHostOptions {
  repo: Repo;
  kind: WorkerKind;
  label: string;
  workspace: string;
  cacheDir: string;
  capabilities: Capabilities;
  github: GitHubContext | null;
  secrets: Record<string, string>;
  targetRunId: string | null;
  chain: number;
  jobStartedAt: number;
  runAs: (command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string>; input?: string }) => Promise<ProcessResult>;
  workflowFile: string | null;
  workflowRef: string | null;
  runUrl: string | null;
  maxRunsPerSession?: number;
  heartbeatMs?: number;
  leaseMs?: number;
  eventIntervalMs?: number;
  approvalWaitMs?: number;
  switchWaitMs?: number;
  log: (message: string) => void;
}

export async function measureMetrics(dir: string) {
  let diskTotal: number | null = null; let diskFree: number | null = null;
  try { const stat = await fs.statfs(dir); diskTotal = stat.blocks * stat.bsize; diskFree = stat.bavail * stat.bsize; } catch { /* nicht verfügbar */ }
  let gpu: string | null = null;
  try { await fs.access('/dev/nvidia0'); gpu = 'NVIDIA (Gerätedatei vorhanden)'; } catch { gpu = null; }
  let rx: number | null = null; let tx: number | null = null;
  try {
    const net = await fs.readFile('/proc/net/dev', 'utf8');
    rx = 0; tx = 0;
    for (const line of net.split('\n').slice(2)) { const parts = line.trim().split(/[:\s]+/); if (parts.length > 10 && parts[0] !== 'lo') { rx += Number(parts[1]); tx += Number(parts[9]); } }
  } catch { /* kein Linux */ }
  return { cpuCount: os.cpus().length, loadAvg1: os.loadavg()[0], memTotal: os.totalmem(), memFree: os.freemem(), diskTotal, diskFree, gpu, netRxBytes: rx, netTxBytes: tx, measuredAt: new Date().toISOString() };
}

export class WorkerHost {
  readonly id = makeId('worker');
  private record!: WorkerRecord;
  private timer: NodeJS.Timeout | null = null;
  private activeRun: string | null = null;
  private lostLease = false;
  private lastCounters = { reads: 0, writes: 0 };
  private plannedStop: number | null = null;
  private stopping = false;

  constructor(private options: WorkerHostOptions) {}

  private get repo() { return this.options.repo; }

  async start() {
    const settings = await this.repo.settings();
    const budget = { ...DEFAULT_WORKER_BUDGET, ...(settings?.workerBudget ?? {}) };
    const protection = { ...DEFAULT_RESOURCE_PROTECTION, ...(settings?.resourceProtection ?? {}) };
    const env = WORKER_ENVIRONMENTS[this.options.kind];
    const hardLimit = env.maxSessionMs ? this.options.jobStartedAt + env.maxSessionMs : null;
    const configured = this.options.jobStartedAt + budget.maxSessionMin * 60_000;
    this.plannedStop = hardLimit ? Math.min(configured, hardLimit - protection.sessionSafetyMarginMin * 60_000) : (this.options.kind === 'local' ? null : configured);
    this.record = {
      id: this.id, kind: this.options.kind, label: this.options.label, runId: null, status: 'online',
      startedAt: new Date(this.options.jobStartedAt).toISOString(), heartbeatAt: new Date().toISOString(), endedAt: null,
      session: { maxMs: env.maxSessionMs, source: env.maxSessionMs ? 'documentation' : 'unknown', plannedStopAt: this.plannedStop ? new Date(this.plannedStop).toISOString() : null },
      metrics: await measureMetrics(this.options.workspace), links: { runUrl: this.options.runUrl }, activeTasks: 0,
    };
    await this.repo.setWorker({ ...this.record, ...({ capabilities: this.options.capabilities, tools: availabilityReport(this.options.capabilities), chain: this.options.chain } as object) } as WorkerRecord);
    this.timer = setInterval(() => { void this.heartbeat(); }, this.options.heartbeatMs ?? HEARTBEAT_MS);
    this.options.log(`Worker ${this.id} gestartet (${this.options.kind}); geplanter Stopp: ${this.record.session.plannedStopAt ?? 'keiner'}`);
    return budget;
  }

  private async heartbeat() {
    try {
      const metrics = await measureMetrics(this.options.workspace);
      this.record.heartbeatAt = new Date().toISOString();
      await this.repo.updateWorker(this.id, { heartbeatAt: this.record.heartbeatAt, metrics, runId: this.activeRun, activeTasks: this.activeRun ? 1 : 0, status: this.stopping ? 'stopping' : 'online' });
      if (this.activeRun) await this.renewLease(this.activeRun);
      const counters = this.repo.store.counters;
      await this.repo.addQuotaUsage(counters.reads - this.lastCounters.reads, counters.writes - this.lastCounters.writes);
      this.lastCounters = { ...counters };
    } catch (error) { this.options.log(`Heartbeat fehlgeschlagen: ${errorMessage(error)}`); }
  }

  /** Lease nur, wenn keine gültige fremde Lease existiert (Firestore-Transaktion). */
  async acquireLease(runId: string): Promise<boolean> {
    return this.repo.store.runTransaction(async (tx) => {
      const doc = await tx.get<Run>(this.repo.path('runs', runId));
      if (!doc) return false;
      const run = doc.data;
      if (isTerminal(run.status) || run.status === 'paused' || run.status === 'failed') return false;
      if (run.status === 'waiting' && run.pendingApproval && !run.control?.approvals?.[run.pendingApproval.callId]) return false;
      if (run.status === 'waiting' && run.pendingModelSwitch && run.control?.modelSwitchChoice?.handoffSeq !== run.pendingModelSwitch.handoffSeq) return false;
      const now = Date.now();
      if (run.lease && run.lease.workerId !== this.id && Date.parse(run.lease.expiresAt) > now) return false;
      const lease = { workerId: this.id, acquiredAt: new Date(now).toISOString(), heartbeatAt: new Date(now).toISOString(), expiresAt: new Date(now + (this.options.leaseMs ?? LEASE_MS)).toISOString() };
      const lost = run.lease && run.lease.workerId !== this.id ? { workerId: run.lease.workerId, expiresAt: run.lease.expiresAt, heartbeatAt: run.lease.heartbeatAt } : null;
      tx.update(this.repo.path('runs', runId), { lease, ...(lost ? { lastLostLease: lost } : {}), status: 'running', workerError: null, 'chain.sessions': (run.chain?.sessions ?? 0) + 1, 'chain.lastWorkerKind': this.options.kind, 'chain.count': this.options.chain, updatedAt: lease.acquiredAt });
      return true;
    });
  }

  private async renewLease(runId: string) {
    const ok = await this.repo.store.runTransaction(async (tx) => {
      const doc = await tx.get<Run>(this.repo.path('runs', runId));
      if (!doc?.data.lease || doc.data.lease.workerId !== this.id) return false;
      const now = Date.now();
      tx.update(this.repo.path('runs', runId), { 'lease.heartbeatAt': new Date(now).toISOString(), 'lease.expiresAt': new Date(now + (this.options.leaseMs ?? LEASE_MS)).toISOString() });
      return true;
    }).catch(() => true);
    if (!ok) { this.lostLease = true; this.options.log(`Lease für ${runId} verloren.`); }
  }

  private async releaseLease(runId: string) {
    await this.repo.store.runTransaction(async (tx) => {
      const doc = await tx.get<Run>(this.repo.path('runs', runId));
      if (doc?.data.lease?.workerId === this.id) tx.update(this.repo.path('runs', runId), { lease: null });
      return true;
    }).catch(() => undefined);
  }

  /** Nächster Auftrag: bereit, aufgewacht oder mit abgelaufener Lease (abgestürzter Worker). */
  async pickNextRun(): Promise<string | null> {
    const now = Date.now();
    const [ready, waiting, running] = await Promise.all([this.repo.runsWithStatus('ready'), this.repo.runsWithStatus('waiting'), this.repo.runsWithStatus('running')]);
    const candidates = [
      ...ready,
      ...waiting.filter((run) => !run.pendingApproval && !run.pendingModelSwitch && run.nextWakeAt && Date.parse(run.nextWakeAt) <= now),
      ...waiting.filter((run) => run.pendingModelSwitch && run.control?.modelSwitchChoice?.handoffSeq === run.pendingModelSwitch.handoffSeq),
      ...waiting.filter((run) => run.pendingApproval && run.control?.approvals?.[run.pendingApproval.callId]),
      ...running.filter((run) => !run.lease || Date.parse(run.lease.expiresAt) < now),
    ];
    candidates.sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3) || a.createdAt.localeCompare(b.createdAt));
    return candidates[0]?.id ?? null;
  }

  private timeLeft() { return this.plannedStop ? this.plannedStop - Date.now() : Number.POSITIVE_INFINITY; }

  async loop(): Promise<{ outcomes: Array<{ runId: string } & RunOutcome>; chained: boolean }> {
    const budget = await this.start();
    const outcomes: Array<{ runId: string } & RunOutcome> = [];
    let chained = false;
    let target = this.options.targetRunId;
    try {
      await this.materializeAutomations();
      for (let index = 0; index < (this.options.maxRunsPerSession ?? 10); index += 1) {
        if (this.timeLeft() < 10 * 60_000) break;
        const runId = target || (await this.pickNextRun());
        target = null;
        if (!runId) break;
        if (!(await this.acquireLease(runId))) { this.options.log(`Lease für ${runId} nicht erhalten.`); if (this.options.targetRunId === runId) continue; continue; }
        this.activeRun = runId; this.lostLease = false;
        await this.repo.updateWorker(this.id, { runId, activeTasks: 1 });
        const session = new RunSession({
          repo: this.repo, workerId: this.id, workspace: this.options.workspace, cacheDir: this.options.cacheDir, capabilities: this.options.capabilities, github: this.options.github, secrets: this.options.secrets,
          environment: this.options.kind === 'local' ? 'local' : 'runner', plannedStopAt: () => this.plannedStop, runAs: this.options.runAs, leaseLost: () => this.lostLease,
          pushEnabled: Boolean(this.options.github) || process.env.AGENTIX_LOCAL_REMOTE === '1', log: this.options.log, eventIntervalMs: this.options.eventIntervalMs, approvalWaitMs: this.options.approvalWaitMs, switchWaitMs: this.options.switchWaitMs,
        }, runId);
        const outcome = await session.execute();
        outcomes.push({ runId, ...outcome });
        if (outcome.status !== 'running') await this.releaseLease(runId);
        this.activeRun = null;
        this.options.log(`Auftrag ${runId}: ${outcome.status} – ${outcome.reason}`);
        if (outcome.yielded) { chained = await this.chain(runId, budget); break; }
      }
    } finally {
      this.stopping = true;
      if (this.timer) clearInterval(this.timer);
      const counters = this.repo.store.counters;
      await this.repo.addQuotaUsage(counters.reads - this.lastCounters.reads, counters.writes - this.lastCounters.writes).catch(() => undefined);
      await this.repo.updateWorker(this.id, { status: 'offline', endedAt: new Date().toISOString(), runId: null, activeTasks: 0 }).catch(() => undefined);
    }
    return { outcomes, chained };
  }

  /** Legt für fällige Automatisierungen genau einen Auftrag pro Termin an (idempotent über die Run-ID). */
  async materializeAutomations() {
    // Workflow-Automationen (Bedingungen, Home Assistant, Freigaben …) laufen über die Workflow-Engine.
    const github = this.options.github;
    await processWorkflows({ repo: this.repo, secrets: this.options.secrets, github: github ? { owner: github.owner, repo: github.repo, baseBranch: github.baseBranch, token: github.token, apiUrl: github.apiUrl } : null, log: this.options.log }).catch((error) => this.options.log(`Automationen: ${errorMessage(error)}`));
    const due = (await this.repo.store.query<Automation & { workflow?: unknown }>(this.repo.path('automations'), { where: [['enabled', '==', true]] })).map((doc) => doc.data).filter((auto) => !auto.workflow && auto.nextRunAt && Date.parse(auto.nextRunAt) <= Date.now());
    for (const auto of due) {
      const runId = occurrenceKey(auto.id, auto.nextRunAt!);
      const run = createRun({ id: runId, title: `${auto.title} (${new Date(auto.nextRunAt!).toLocaleString('de-DE')})`, prompt: auto.prompt, projectId: auto.projectId, modes: auto.modes, repo: this.options.github ? { owner: this.options.github.owner, name: this.options.github.repo, baseBranch: this.options.github.baseBranch, workBranch: workBranchFor(runId) } : null });
      const next = nextOccurrence(auto.schedule, new Date()).toISOString();
      try {
        await this.repo.store.commit([
          { type: 'set', path: this.repo.path('runs', runId), data: run as unknown as Record<string, unknown>, precondition: { exists: false } },
          { type: 'update', path: this.repo.path('automations', auto.id), data: { nextRunAt: next, lastRunAt: new Date().toISOString(), lastRunId: runId, updatedAt: new Date().toISOString() } },
        ]);
        this.options.log(`Automatisierung ${auto.title}: Auftrag ${runId} angelegt, nächster Termin ${next}.`);
      } catch (error) {
        if (!(error instanceof PreconditionFailed)) throw error;
        await this.repo.store.commit([{ type: 'update', path: this.repo.path('automations', auto.id), data: { nextRunAt: next } }]);
      }
    }
  }

  /** Startet per workflow_dispatch einen Nachfolger, solange das Laufzeitbudget reicht. Nie kostenpflichtig. */
  private async chain(runId: string, budget: typeof DEFAULT_WORKER_BUDGET): Promise<boolean> {
    const github = this.options.github;
    if (!github || !this.options.workflowFile || this.options.kind !== 'github-actions') {
      await this.repo.updateRun(runId, { currentActivity: 'Bereit – wartet auf den nächsten Worker.' });
      return false;
    }
    const day = dayKey(new Date(), 'UTC');
    const usageDoc = await this.repo.store.get<{ runtimeMs?: number }>(this.repo.path('meta', `worker_runtime_${day}`));
    const elapsed = Date.now() - this.options.jobStartedAt;
    const usedMs = (usageDoc?.data.runtimeMs ?? 0) + elapsed;
    await this.repo.store.commit([{ type: 'update', path: this.repo.path('meta', `worker_runtime_${day}`), data: { day, updatedAt: new Date().toISOString() }, increments: { runtimeMs: elapsed } }]);
    if (this.options.chain + 1 > budget.maxChainLength) {
      await this.repo.updateRun(runId, { status: 'paused', waitingReason: `Maximale Kettenlänge (${budget.maxChainLength} Sitzungen) erreicht – zum Fortsetzen erneut starten.` });
      return false;
    }
    if (usedMs > budget.maxRuntimeMinPerDay * 60_000) {
      const tomorrow = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();
      await this.repo.updateRun(runId, { status: 'waiting', waitingReason: `Tagesbudget für Worker-Laufzeit (${budget.maxRuntimeMinPerDay} min) erreicht.`, nextWakeAt: tomorrow });
      return false;
    }
    try {
      await githubApi(github, 'POST', `/repos/${github.owner}/${github.repo}/actions/workflows/${encodeURIComponent(this.options.workflowFile)}/dispatches`, { ref: this.options.workflowRef ?? github.baseBranch, inputs: { run_id: runId, chain: String(this.options.chain + 1) } });
      await this.repo.updateRun(runId, { currentActivity: `Nachfolge-Worker (Sitzung ${this.options.chain + 2}) wurde angefordert.` });
      this.options.log(`Nachfolger für ${runId} angefordert.`);
      return true;
    } catch (error) {
      await this.repo.updateRun(runId, { currentActivity: `Nachfolger konnte nicht gestartet werden: ${errorMessage(error)}. Die Aufgabe bleibt bereit.` });
      return false;
    }
  }
}
