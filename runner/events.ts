import type { AgentEvent, EventKind } from '../src/core/types';
import { makeId } from '../src/core/util';
import type { Repo } from './repo';
import type { Write } from './store/docstore';

export type EventInput = Partial<AgentEvent> & { kind: EventKind; title: string };

/**
 * Gebündeltes Ereignisprotokoll: Ereignisse werden gesammelt und in einem Firestore-Write pro Flush gespeichert.
 * Wichtige Ereignisse (Status, Fehler, Freigaben) werden sofort geschrieben.
 */
export class EventBus {
  private buffer: AgentEvent[] = [];
  private seq = 0;
  private batchSeq = 0;
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private lastFlush = 0;
  private statsDelta: Record<string, number> = {};
  private lastActivity: string | null = null;
  intervalMs: number;
  listeners = new Set<(event: AgentEvent) => void>();

  constructor(private repo: Repo, private runId: string, options: { intervalMs?: number } = {}) {
    this.intervalMs = options.intervalMs ?? 3000;
  }

  async init() {
    const last = await this.repo.lastEventBatch(this.runId);
    this.seq = last?.lastSeq ?? 0;
    this.batchSeq = last?.seq ?? 0;
  }

  /** Bekannte Secret-Werte (Schlüssel, Tokens) – werden aus Titeln, Details und Logs entfernt. */
  private secretValues: string[] = [];
  /** Weitere Geheimwerte ergänzen (z. B. erneuerte Tokens), ohne die bestehende Liste zu verlieren. */
  addSecrets(values: Iterable<string>) { this.setSecrets([...this.secretValues, ...values]); }
  setSecrets(values: Iterable<string>) { this.secretValues = [...values].filter((value) => typeof value === 'string' && value.length >= 8).sort((a, b) => b.length - a.length); }
  redact(text: string): string {
    let out = text;
    for (const value of this.secretValues) if (out.includes(value)) out = out.split(value).join('[geheim]');
    // Typische Schlüsselformate auch ohne bekannten Wert maskieren.
    return out.replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|nvapi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,})\b/g, '[geheim]');
  }

  emit(input: EventInput): AgentEvent {
    input = { ...input, title: this.redact(input.title), detail: input.detail ? this.redact(input.detail) : input.detail };
    this.seq += 1;
    const event: AgentEvent = {
      id: makeId('ev'), seq: this.seq, runId: this.runId, at: new Date().toISOString(), agentId: input.agentId ?? 'main', taskId: input.taskId ?? null,
      kind: input.kind, tool: input.tool ?? null, status: input.status ?? 'info', title: input.title.slice(0, 500), detail: input.detail ? input.detail.slice(0, 6000) : null,
      durationMs: input.durationMs ?? null, callId: input.callId ?? null, file: input.file ? { ...input.file, diff: input.file.diff?.slice(0, 20_000) } : null, data: input.data ?? null,
    };
    this.buffer.push(event);
    this.statsDelta['stats.events'] = (this.statsDelta['stats.events'] ?? 0) + 1;
    if ((event.kind === 'tool' || (event.kind === 'integration' && event.tool)) && event.status !== 'started') this.statsDelta['stats.toolCalls'] = (this.statsDelta['stats.toolCalls'] ?? 0) + 1;
    if (event.kind === 'file' && event.file?.op === 'read') this.statsDelta['stats.filesRead'] = (this.statsDelta['stats.filesRead'] ?? 0) + 1;
    if (event.kind === 'file' && ['create', 'modify', 'delete', 'move', 'copy', 'extract', 'download', 'save'].includes(event.file?.op ?? '')) this.statsDelta['stats.filesChanged'] = (this.statsDelta['stats.filesChanged'] ?? 0) + 1;
    if (event.kind === 'status' || event.kind === 'message') this.lastActivity = event.title;
    for (const listener of this.listeners) listener(event);
    // Kompaktes Protokoll für GitHub-Actions-Logs (ohne Details/Argumente – die stehen nur verschlüsselt geschützt in Firestore).
    if (process.env.AGENTIX_QUIET !== '1' && (event.status !== 'started' || event.kind === 'model') && event.kind !== 'file') {
      const took = event.durationMs != null ? ` (${event.durationMs < 1000 ? `${event.durationMs} ms` : `${(event.durationMs / 1000).toFixed(1)} s`})` : '';
      console.log(`[agentix ${event.at}] [${this.runId}] ${event.kind}${event.status !== 'info' && event.status !== 'ok' ? `/${event.status}` : ''}: ${event.title.slice(0, 160)}${took}`);
    }
    const urgent = ['status', 'error', 'approval', 'checkpoint', 'subagent', 'worker', 'message'].includes(event.kind);
    this.schedule(urgent ? 600 : this.intervalMs);
    return event;
  }

  private schedule(delay: number) {
    if (this.timer) {
      if (delay >= this.intervalMs) return;
      clearTimeout(this.timer);
    }
    const wait = Math.max(0, Math.max(delay, 1000 - (Date.now() - this.lastFlush)));
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, wait);
  }

  /** Schreibt gepufferte Ereignisse (und optional weitere Writes atomar mit). */
  flush(extra: Write[] = []): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (!this.buffer.length && !extra.length) return;
      const events = this.buffer.splice(0, this.buffer.length);
      const writes: Write[] = [...extra];
      if (events.length) {
        this.batchSeq += 1;
        writes.push(this.repo.eventBatchWrite(this.runId, this.batchSeq, events));
        const increments = this.statsDelta; this.statsDelta = {};
        writes.push({ type: 'update', path: this.repo.path('runs', this.runId), data: { updatedAt: new Date().toISOString(), ...(this.lastActivity ? { currentActivity: this.lastActivity } : {}) }, increments });
      }
      try { await this.repo.store.commit(writes); this.lastFlush = Date.now(); }
      catch (error) {
        // Ereignisse nicht verlieren: zurück in den Puffer und später erneut versuchen.
        this.buffer.unshift(...events); if (events.length) this.batchSeq -= 1;
        process.stderr.write(`[agentix] Ereignisse konnten nicht gespeichert werden: ${(error as Error).message}\n`);
        this.schedule(this.intervalMs * 2);
      }
    });
    return this.flushing;
  }

  async close() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } await this.flush(); }
}
