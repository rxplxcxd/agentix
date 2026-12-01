import type { UsageLedger, UsageRecordInput } from '../src/core/resources/manager';
import { emptyUsageRow, usageRowId } from '../src/core/resources/manager';
import type { AgentEvent, AgentInstance, Artifact, Checkpoint, HandoffRecord, JournalEntry, ModelRecord, ProviderConfig, Run, Settings, TaskNode, UsageRow, WorkerRecord } from '../src/core/types';
import { dayKey } from '../src/core/util';
import { PreconditionFailed, type DocStore, type Write } from './store/docstore';

export const pad = (value: number, size = 8) => String(value).padStart(size, '0');

/** Typisierter Zugriff auf users/{uid}/… – identisches Schema wie die Web-App. */
export class Repo {
  constructor(public store: DocStore, public uid: string) {}

  path(...segments: string[]) { return ['users', this.uid, ...segments].join('/'); }

  async settings(): Promise<Partial<Settings> | null> { return (await this.store.get<Settings>(this.path('settings', 'main')))?.data ?? null; }
  async providers(): Promise<ProviderConfig[]> { return (await this.store.query<ProviderConfig>(this.path('providers'))).map((doc) => doc.data); }
  async models(): Promise<ModelRecord[]> { return (await this.store.query<ModelRecord>(this.path('models'))).map((doc) => doc.data); }

  async run(runId: string) { return this.store.get<Run>(this.path('runs', runId)); }
  async updateRun(runId: string, data: Record<string, unknown>, increments?: Record<string, number>) {
    await this.store.commit([{ type: 'update', path: this.path('runs', runId), data: { ...data, updatedAt: new Date().toISOString() }, increments }]);
  }
  async runsWithStatus(status: Run['status']) { return (await this.store.query<Run>(this.path('runs'), { where: [['status', '==', status]] })).map((doc) => doc.data); }

  async tasks(runId: string) { return (await this.store.query<TaskNode>(this.path('runs', runId, 'tasks'))).map((doc) => doc.data); }
  taskWrite(task: TaskNode): Write { return { type: 'set', path: this.path('runs', task.runId, 'tasks', task.id), data: task as unknown as Record<string, unknown> }; }

  eventBatchWrite(runId: string, batchSeq: number, events: AgentEvent[]): Write {
    return { type: 'set', path: this.path('runs', runId, 'events', pad(batchSeq)), data: { id: pad(batchSeq), runId, seq: batchSeq, firstSeq: events[0].seq, lastSeq: events.at(-1)!.seq, at: events.at(-1)!.at, events } };
  }
  async lastEventBatch(runId: string) {
    const docs = await this.store.query<{ seq: number; lastSeq: number; events: AgentEvent[] }>(this.path('runs', runId, 'events'), { orderBy: [['seq', 'desc']], limit: 1 });
    return docs[0]?.data ?? null;
  }
  async recentEvents(runId: string, limit = 5): Promise<AgentEvent[]> {
    const docs = await this.store.query<{ seq: number; events: AgentEvent[] }>(this.path('runs', runId, 'events'), { orderBy: [['seq', 'desc']], limit });
    return docs.flatMap((doc) => doc.data.events).sort((a, b) => a.seq - b.seq);
  }

  /** Checkpoint und Run-Zeiger in einem atomaren Commit (Versionierung über seq). */
  async saveCheckpoint(checkpoint: Checkpoint, runPatch: Record<string, unknown>) {
    await this.store.commit([
      { type: 'set', path: this.path('runs', checkpoint.runId, 'checkpoints', pad(checkpoint.seq)), data: checkpoint as unknown as Record<string, unknown>, precondition: { exists: false } },
      { type: 'update', path: this.path('runs', checkpoint.runId), data: { ...runPatch, checkpointSeq: checkpoint.seq, lastCheckpointAt: checkpoint.at, updatedAt: checkpoint.at }, increments: { 'stats.checkpoints': 1 } },
    ]);
  }
  async checkpoint(runId: string, seq: number) { return (await this.store.get<Checkpoint>(this.path('runs', runId, 'checkpoints', pad(seq))))?.data ?? null; }
  async checkpoints(runId: string, limit = 20) { return (await this.store.query<Checkpoint>(this.path('runs', runId, 'checkpoints'), { orderBy: [['seq', 'desc']], limit })).map((doc) => doc.data); }

  async journal(runId: string, opKey: string) { return (await this.store.get<JournalEntry>(this.path('runs', runId, 'journal', opKey)))?.data ?? null; }
  /** Exklusives Anlegen – schlägt fehl, wenn die Aktion bereits begonnen wurde. */
  async journalStart(entry: JournalEntry): Promise<boolean> {
    try { await this.store.commit([{ type: 'set', path: this.path('runs', entry.runId, 'journal', entry.opKey), data: entry as unknown as Record<string, unknown>, precondition: { exists: false } }]); return true; }
    catch (error) { if (error instanceof PreconditionFailed) return false; throw error; }
  }
  async journalFinish(runId: string, opKey: string, status: 'done' | 'failed', result: unknown) {
    await this.store.commit([{ type: 'update', path: this.path('runs', runId, 'journal', opKey), data: { status, result: result ?? null, finishedAt: new Date().toISOString() } }]);
  }

  async handoffs(runId: string, limit = 50) { return (await this.store.query<HandoffRecord>(this.path('runs', runId, 'handoffs'), { orderBy: [['seq', 'desc']], limit })).map((doc) => doc.data); }

  agentWrite(agent: AgentInstance): Write { return { type: 'set', path: this.path('runs', agent.runId, 'agents', agent.id), data: agent as unknown as Record<string, unknown> }; }
  async agents(runId: string) { return (await this.store.query<AgentInstance>(this.path('runs', runId, 'agents'))).map((doc) => doc.data); }
  artifactWrite(artifact: Artifact): Write { return { type: 'set', path: this.path('runs', artifact.runId, 'artifacts', artifact.id), data: artifact as unknown as Record<string, unknown> }; }
  async artifacts(runId: string) { return (await this.store.query<Artifact>(this.path('runs', runId, 'artifacts'))).map((doc) => doc.data); }

  async setWorker(worker: WorkerRecord) { await this.store.commit([{ type: 'set', path: this.path('workers', worker.id), data: worker as unknown as Record<string, unknown> }]); }
  async updateWorker(id: string, data: Record<string, unknown>) { await this.store.commit([{ type: 'update', path: this.path('workers', id), data }]); }

  /** Tageszähler der Firestore-Operationen aller Worker (Reset Mitternacht Pacific laut Firestore-Doku). */
  async addQuotaUsage(reads: number, writes: number) {
    if (!reads && !writes) return;
    const day = dayKey(new Date(), 'America/Los_Angeles');
    await this.store.commit([{ type: 'update', path: this.path('meta', `firestore_${day}`), data: { day, timeZone: 'America/Los_Angeles', updatedAt: new Date().toISOString() }, increments: { reads, writes: writes + 1 } }]);
  }

  ledger(): UsageLedger {
    return {
      read: async (providerId, model, days) => {
        const docs = await Promise.all(days.map((day) => this.store.get<UsageRow>(this.path('usage', usageRowId(day, providerId, model)))));
        return docs.filter(Boolean).map((doc) => ({ ...emptyUsageRow(providerId, model, doc!.data.day), ...doc!.data }));
      },
      record: async (input: UsageRecordInput) => {
        const date = new Date(input.at);
        const day = dayKey(date, 'UTC');
        const hour = String(date.getUTCHours()).padStart(2, '0');
        const data: Record<string, unknown> = { id: usageRowId(day, input.providerId, input.model), day, providerId: input.providerId, model: input.model, lastAt: input.at };
        if (input.live) data.live = input.live;
        if (input.blockedUntil) data.blockedUntil = input.blockedUntil;
        const increments: Record<string, number> = { requests: input.requests, failed: input.failed, rateLimited: input.rateLimited, inputTokens: input.inputTokens, outputTokens: input.outputTokens, cachedTokens: input.cachedTokens, reasoningTokens: input.reasoningTokens, [`hourly.${hour}`]: input.requests };
        await this.store.commit([{ type: 'update', path: this.path('usage', usageRowId(day, input.providerId, input.model)), data, increments }]);
      },
    };
  }
}
