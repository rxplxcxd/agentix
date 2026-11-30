import { emptyStats, type ModeId, type RepoRef, type Run } from './types';
import { makeId } from './util';

/** Erzeugt ein neues Auftragsdokument (gemeinsam für Web-App, Runner und Tests). */
export function createRun(input: { title: string; prompt: string; projectId?: string | null; chatId?: string | null; repo?: RepoRef | null; modes?: ModeId[]; priority?: number; preferredModel?: string | null; id?: string }): Run {
  const now = new Date().toISOString();
  const id = input.id ?? makeId('run');
  return {
    id, title: input.title.slice(0, 200), prompt: input.prompt.slice(0, 40_000), projectId: input.projectId ?? null, chatId: input.chatId ?? null,
    repo: input.repo ?? null, modes: input.modes ?? [], status: 'ready', priority: input.priority ?? 3, preferredModel: input.preferredModel ?? null,
    control: { pauseRequested: false, cancelRequested: false, priority: input.priority ?? 3, approvals: {} }, lease: null, waitingReason: null, nextWakeAt: null, pendingApproval: null,
    checkpointSeq: 0, lastCheckpointAt: null, chain: { count: 0, sessions: 0, runtimeMs: 0, lastWorkerKind: null }, stats: emptyStats(),
    currentActivity: 'Wartet auf einen Worker', result: null, error: null, createdAt: now, updatedAt: now, startedAt: null, endedAt: null,
  };
}

export function workBranchFor(runId: string) { return `agentix/${runId.replace(/^run_/, '').slice(-14)}`; }
