import { signal } from '@preact/signals';
import { createRun, workBranchFor } from '../../core/runs';
import type { ChatMessage, ModeId, Run } from '../../core/types';
import { makeId } from '../../core/util';
import { db, effectiveSettings, projects, providers, runs, saveSettings, secrets, toast } from '../state';
import { GitHub, WORKFLOW_FILE } from './github';

export function githubClient() {
  const token = secrets.value?.GITHUB_PAT;
  return token ? new GitHub(token) : null;
}

export type DispatchResult = { ok: true } | { ok: false; reason: string };

/** Sichtbarer Zustand eines angeforderten Workers (GitHub-Actions-Lauf), je Auftrag. */
export interface DispatchState { state: 'requested' | 'queued' | 'in_progress' | 'picked-up' | 'failed' | 'finished' | 'not-found' | 'error'; since: number; url: string | null; detail: string | null; ghRunId: number | null }
export const dispatches = signal<Record<string, DispatchState>>({});
const setDispatch = (key: string, patch: Partial<DispatchState>) => { dispatches.value = { ...dispatches.value, [key]: { ...(dispatches.value[key] ?? { state: 'requested', since: Date.now(), url: null, detail: null, ghRunId: null }), ...patch } }; };
const claimed = new Set<number>();

/** Startet einen Cloud-Worker im Projekt-Repository (workflow_dispatch) und verfolgt den Lauf sichtbar. */
export async function dispatchWorker(runId: string | null): Promise<DispatchResult> {
  const setup = effectiveSettings.value.github;
  if (!setup?.installedAt) return { ok: false, reason: 'Kein Cloud-Worker eingerichtet. Öffne die Einrichtung.' };
  const client = githubClient();
  if (!client) return { ok: false, reason: 'Tresor gesperrt – entsperre ihn, damit ein Worker gestartet werden kann.' };
  const key = runId ?? 'queue';
  const since = Date.now();
  setDispatch(key, { state: 'requested', since, url: null, detail: null, ghRunId: null });
  const synced = await ensureWorkerSecrets().catch((error) => { setDispatch(key, { detail: `Schlüssel-Abgleich nicht möglich: ${error instanceof Error ? error.message : String(error)}` }); return [] as string[]; });
  if (synced.length) toast(`Fehlende Schlüssel für den Worker hinterlegt: ${synced.join(', ')}`, 'success');
  // Bereits vorhandene Läufe merken, damit der neue Lauf eindeutig zugeordnet wird.
  const known = new Set((await client.workflowRuns(setup.owner, setup.repo, WORKFLOW_FILE).catch(() => ({ workflow_runs: [] }))).workflow_runs.map((item) => item.id));
  try {
    await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: runId ?? '', chain: '0' });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    setDispatch(key, { state: 'error', detail: reason });
    return { ok: false, reason };
  }
  void trackDispatch(key, since, known);
  return { ok: true };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let secretsCheckedAt = 0;
/**
 * Stellt sicher, dass jeder eingerichtete Anbieter-Schlüssel aus dem (entsperrten) Tresor auch als GitHub-Actions-Secret
 * im Projekt-Repository liegt – sonst arbeitet der Worker ohne Schlüssel. Werte verlassen den Browser nur verschlüsselt.
 */
export async function ensureWorkerSecrets(force = false): Promise<string[]> {
  const setup = effectiveSettings.value.github; const client = githubClient(); const vault = secrets.value;
  if (!setup?.installedAt || !client || !vault) return [];
  // Eine GitHub-Anfrage je Worker-Start; nur parallele Doppelaufrufe (gleiche Sekunde) werden zusammengefasst.
  if (!force && Date.now() - secretsCheckedAt < 1000) return [];
  secretsCheckedAt = Date.now();
  const wanted = new Set<string>();
  for (const provider of providers.value) if (provider.enabled && provider.secretName && provider.secretName !== 'GITHUB_TOKEN' && vault[provider.secretName]) wanted.add(provider.secretName);
  for (const name of ['TAVILY_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL']) if (vault[name]) wanted.add(name);
  for (const name of Object.keys(vault)) if (/^AGENTIX_SECRET_INT_/.test(name)) wanted.add(name);
  if (!wanted.size) return [];
  const present = new Set((await client.listSecrets(setup.owner, setup.repo)).secrets.map((item) => item.name));
  const missing = [...wanted].filter((name) => !present.has(name));
  for (const name of missing) await client.setSecret(setup.owner, setup.repo, name, vault[name]);
  if (missing.length) await saveSettings({ github: { ...setup, secrets: [...new Set([...(setup.secrets ?? []), ...missing])] } });
  return missing;
}

/**
 * Verfolgt den angeforderten GitHub-Actions-Lauf: wartend → läuft → vom Worker übernommen bzw. fehlgeschlagen
 * (mit fehlgeschlagenem Schritt und Link zum Log). Ohne diese Rückmeldung bliebe ein abgestürzter Worker unsichtbar.
 */
async function trackDispatch(key: string, since: number, known: Set<number>) {
  const setup = effectiveSettings.value.github; const client = githubClient();
  if (!setup || !client) return;
  let ghRunId: number | null = null;
  for (let attempt = 0; attempt < 90; attempt += 1) {
    await sleep(attempt === 0 ? 2500 : 4000);
    if (dispatches.value[key]?.since !== since) return; // neuere Anforderung übernimmt
    const run = key === 'queue' ? null : runs.value.find((item) => item.id === key);
    if (run?.lease && Date.parse(run.lease.expiresAt) > Date.now() && Date.parse(run.lease.acquiredAt) >= since - 60_000) { setDispatch(key, { state: 'picked-up', detail: null }); return; }
    try {
      if (!ghRunId) {
        const list = await client.workflowRuns(setup.owner, setup.repo, WORKFLOW_FILE);
        const candidate = list.workflow_runs.filter((item) => item.event === 'workflow_dispatch' && Date.parse(item.created_at) >= since - 15_000 && !claimed.has(item.id) && !known.has(item.id)).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
        if (!candidate) {
          if (Date.now() - since > 90_000) { setDispatch(key, { state: 'not-found', detail: 'GitHub hat keinen Worker-Lauf gestartet. Prüfe im Repository unter „Actions“, ob Workflows aktiviert sind.' }); return; }
          continue;
        }
        ghRunId = candidate.id; claimed.add(candidate.id);
        setDispatch(key, { ghRunId, url: candidate.html_url });
      }
      const list = await client.workflowRuns(setup.owner, setup.repo, WORKFLOW_FILE);
      const current = list.workflow_runs.find((item) => item.id === ghRunId);
      if (!current) continue;
      if (current.status !== 'completed') { setDispatch(key, { state: current.status === 'in_progress' ? 'in_progress' : 'queued' }); continue; }
      if (current.conclusion === 'success') { setDispatch(key, { state: 'finished', detail: null }); return; }
      let step = '';
      try { const jobs = await client.runJobs(setup.owner, setup.repo, ghRunId); step = jobs.jobs.flatMap((job) => job.steps ?? []).find((item) => item.conclusion === 'failure')?.name ?? ''; } catch { /* optional */ }
      const workerError = run?.workerError?.message;
      const reason = current.conclusion === 'cancelled' ? 'Worker-Lauf wurde abgebrochen'
        : current.conclusion === 'action_required' ? 'GitHub verlangt eine Freigabe dieses Workflow-Laufs (im Log-Link „Approve and run“ wählen)'
          : current.conclusion === 'startup_failure' ? 'GitHub konnte den Workflow nicht starten (Workflow-Datei oder Actions-Einstellungen prüfen)'
            : `Worker ist fehlgeschlagen${step ? ` (Schritt „${step}“)` : ''}`;
      setDispatch(key, { state: 'failed', detail: `${reason}${workerError ? `: ${workerError}` : '.'}` });
      return;
    } catch (error) { setDispatch(key, { detail: `Status nicht abrufbar: ${error instanceof Error ? error.message : String(error)}` }); }
  }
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
