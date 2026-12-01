import { createRun, workBranchFor } from '../../core/runs';
import type { ChatMessage, ModeId, Run } from '../../core/types';
import { makeId } from '../../core/util';
import { db, effectiveSettings, projects, runs, secrets, toast } from '../state';
import { GitHub, WORKFLOW_FILE } from './github';

export function githubClient() {
  const token = secrets.value?.GITHUB_PAT;
  return token ? new GitHub(token) : null;
}

export type DispatchResult = { ok: true } | { ok: false; reason: string };

/** Startet einen Cloud-Worker im Projekt-Repository (workflow_dispatch). */
export async function dispatchWorker(runId: string | null): Promise<DispatchResult> {
  const setup = effectiveSettings.value.github;
  if (!setup?.installedAt) return { ok: false, reason: 'Kein Cloud-Worker eingerichtet. Öffne die Einrichtung.' };
  const client = githubClient();
  if (!client) return { ok: false, reason: 'Tresor gesperrt – entsperre ihn, damit ein Worker gestartet werden kann.' };
  try {
    await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: runId ?? '', chain: '0' });
    return { ok: true };
  } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
}

export async function startAgentRun(input: { chatId: string; prompt: string; modes: ModeId[]; projectId: string | null; preferredModel: string | null }) {
  const store = db.value; if (!store) throw new Error('Keine Datenbank verbunden.');
  if (store.kind !== 'firestore') throw new Error('Agentenaufträge brauchen die Cloud-Datenbank. Melde dich an.');
  const project = projects.value.find((item) => item.id === input.projectId) ?? null;
  const setup = effectiveSettings.value.github;
  const id = makeId('run');
  const repo = project?.repo ?? (setup ? { owner: setup.owner, name: setup.repo, defaultBranch: setup.defaultBranch } : null);
  const title = input.prompt.split('\n')[0].slice(0, 90) || 'Agentenauftrag';
  const run = createRun({ id, title, prompt: input.prompt, chatId: input.chatId, projectId: input.projectId, modes: input.modes, preferredModel: input.preferredModel, repo: repo ? { owner: repo.owner, name: repo.name, baseBranch: repo.defaultBranch, workBranch: workBranchFor(id) } : null });
  const now = new Date().toISOString();
  const message: ChatMessage = { id: makeId('msg'), chatId: input.chatId, role: 'user', text: input.prompt, createdAt: now, runId: id, status: 'done' };
  await store.batch([
    { type: 'set', path: `runs/${id}`, data: run as unknown as Record<string, unknown> },
    { type: 'set', path: `chats/${input.chatId}/messages/${message.id}`, data: message as unknown as Record<string, unknown> },
    { type: 'update', path: `chats/${input.chatId}`, data: { lastMessageAt: now, updatedAt: now } },
  ]);
  const result = await dispatchWorker(id);
  if (!result.ok) {
    await store.update(`runs/${id}`, { currentActivity: `Wartet auf einen Worker: ${result.reason}`, updatedAt: new Date().toISOString() });
    toast(result.reason, 'error');
  }
  return { run, dispatched: result.ok };
}

const leaseActive = (run: Run) => Boolean(run.lease && Date.parse(run.lease.expiresAt) > Date.now());

export async function pauseRun(run: Run) {
  const store = db.value!;
  if (leaseActive(run)) await store.update(`runs/${run.id}`, { 'control.pauseRequested': true, updatedAt: new Date().toISOString() });
  else await store.update(`runs/${run.id}`, { status: 'paused', currentActivity: 'Pausiert', updatedAt: new Date().toISOString() });
}
export async function resumeRun(run: Run) {
  const store = db.value!;
  await store.update(`runs/${run.id}`, { status: 'ready', 'control.pauseRequested': false, waitingReason: null, nextWakeAt: null, error: null, currentActivity: 'Wird fortgesetzt – Worker wird gestartet', updatedAt: new Date().toISOString() });
  const result = await dispatchWorker(run.id);
  if (!result.ok) toast(result.reason, 'error'); else toast('Worker angefordert. Der Auftrag setzt am letzten Checkpoint fort.', 'success');
}
export async function cancelRun(run: Run) {
  const store = db.value!;
  if (leaseActive(run)) await store.update(`runs/${run.id}`, { 'control.cancelRequested': true, updatedAt: new Date().toISOString() });
  else await store.update(`runs/${run.id}`, { status: 'cancelled', endedAt: new Date().toISOString(), currentActivity: 'Abgebrochen', updatedAt: new Date().toISOString() });
}
export async function setRunPriority(run: Run, priority: number) {
  await db.value!.update(`runs/${run.id}`, { priority, 'control.priority': priority, updatedAt: new Date().toISOString() });
}
export async function answerApproval(run: Run, decision: 'approved' | 'denied') {
  if (!run.pendingApproval) return;
  await db.value!.update(`runs/${run.id}`, { [`control.approvals.${run.pendingApproval.callId}`]: decision, status: leaseActive(run) ? run.status : 'ready', updatedAt: new Date().toISOString() });
  if (!leaseActive(run)) { const result = await dispatchWorker(run.id); if (!result.ok) toast(result.reason, 'error'); }
}

/**
 * Recovery-Auslöser beim Öffnen der App: abgestürzte Worker (abgelaufene Lease), aufgewachte wartende Aufträge
 * und bereite Aufträge ohne Worker werden einmal pro Sitzung neu angestoßen.
 */
let recoveryChecked = false;
export async function resumeStalledRuns() {
  if (recoveryChecked || !effectiveSettings.value.github?.installedAt || !githubClient()) return;
  recoveryChecked = true;
  const now = Date.now();
  const stalled = runs.value.filter((run) =>
    (run.status === 'running' && (!run.lease || Date.parse(run.lease.expiresAt) < now)) ||
    (run.status === 'waiting' && !run.pendingApproval && run.nextWakeAt && Date.parse(run.nextWakeAt) <= now) ||
    (run.status === 'ready' && !run.lease && now - Date.parse(run.updatedAt) > 3 * 60_000));
  if (!stalled.length) return;
  const result = await dispatchWorker(null);
  toast(result.ok ? `${stalled.length} unterbrochene Aufträge erkannt – ein Worker setzt sie fort.` : result.reason, result.ok ? 'success' : 'error');
}
