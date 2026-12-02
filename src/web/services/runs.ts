import { signal } from '@preact/signals';
import { createRun, workBranchFor } from '../../core/runs';
import type { AgentEvent, AgentInstance, Artifact, ChatMessage, Checkpoint, HandoffRecord, ModeId, ModelPolicy, RepoChoice, Run, TaskNode } from '../../core/types';
import { makeId } from '../../core/util';
import { db, effectiveSettings, projects, providers, runs, saveSettings, secrets, toast } from '../state';
import { GitHub, RUNNER_PATH, WORKFLOW_FILE, workerWorkflow } from './github';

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

/**
 * Hält den Runner im Projekt-Repository aktuell: Weicht die Prüfsumme der ausgelieferten Version von der installierten ab,
 * wird das neue Bundle (SHA-256 geprüft) vor dem Worker-Start ins Repository geschrieben. So kommen Fehlerbehebungen
 * ohne Neuinstallation an. Höchstens alle 10 Minuten geprüft.
 */
let runnerCheckedAt = 0;
export async function ensureRunnerCurrent(client: GitHub): Promise<string | null> {
  const setup = effectiveSettings.value.github;
  if (!setup?.installedAt || Date.now() - runnerCheckedAt < 10 * 60_000) return null;
  runnerCheckedAt = Date.now();
  const manifest = await (await fetch(`${import.meta.env.BASE_URL}runner/manifest.json`, { cache: 'no-store' })).json() as { sha256: string; runnerVersion: string };
  if (manifest.sha256 === setup.runnerSha) return null;
  const runner = new Uint8Array(await (await fetch(`${import.meta.env.BASE_URL}runner/agentix-runner.mjs`, { cache: 'no-store' })).arrayBuffer());
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', runner))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== manifest.sha256) throw new Error('Prüfsumme des neuen Runners stimmt nicht – Aktualisierung übersprungen.');
  await client.putFile(setup.owner, setup.repo, RUNNER_PATH, runner, `agentix: Runner ${manifest.runnerVersion} aktualisieren`, setup.defaultBranch);
  await saveSettings({ github: { ...setup, runnerSha: manifest.sha256, runnerVersion: manifest.runnerVersion } });
  return manifest.runnerVersion;
}

/** Startet einen Cloud-Worker im Projekt-Repository (workflow_dispatch) und verfolgt den Lauf sichtbar. */
export async function dispatchWorker(runId: string | null): Promise<DispatchResult> {
  // Eigener Worker im Dauerbetrieb holt Aufträge selbst ab – kein GitHub-Lauf nötig.
  if (effectiveSettings.value.workerTarget === 'own') return { ok: true };
  const setup = effectiveSettings.value.github;
  if (!setup?.installedAt) return { ok: false, reason: 'Kein Cloud-Worker eingerichtet. Öffne die Einrichtung.' };
  const client = githubClient();
  if (!client) return { ok: false, reason: 'Tresor gesperrt – entsperre ihn, damit ein Worker gestartet werden kann.' };
  const key = runId ?? 'queue';
  const since = Date.now();
  setDispatch(key, { state: 'requested', since, url: null, detail: null, ghRunId: null });
  const synced = await ensureWorkerSecrets().catch((error) => { setDispatch(key, { detail: `Schlüssel-Abgleich nicht möglich: ${error instanceof Error ? error.message : String(error)}` }); return [] as string[]; });
  if (synced.length) toast(`Fehlende Schlüssel für den Worker hinterlegt: ${synced.join(', ')}`, 'success');
  const updated = await ensureRunnerCurrent(client).catch((error) => { setDispatch(key, { detail: `Runner-Aktualisierung nicht möglich: ${error instanceof Error ? error.message : String(error)}` }); return null; });
  if (updated) toast(`Worker auf Version ${updated} aktualisiert.`, 'success');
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
  const present = wanted.size ? new Set((await client.listSecrets(setup.owner, setup.repo)).secrets.map((item) => item.name)) : new Set<string>();
  const missing = [...wanted].filter((name) => !present.has(name));
  for (const name of missing) await client.setSecret(setup.owner, setup.repo, name, vault[name]);
  const names = [...new Set([...(setup.secrets ?? []), ...missing])];
  if (missing.length) await saveSettings({ github: { ...setup, secrets: names } });
  await ensureWorkflowCurrent(client, names);
  return missing;
}

/**
 * Der Workflow nennt jedes benötigte Secret einzeln (keine pauschale Weitergabe aller Repository-Secrets).
 * Ändert sich die Liste oder das Workflow-Format, wird die Datei neu geschrieben.
 */
async function ensureWorkflowCurrent(client: GitHub, names: string[]) {
  const setup = effectiveSettings.value.github;
  if (!setup?.installedAt) return;
  const text = workerWorkflow({ providerSecrets: names, cron: setup.cron, sandbox: setup.sandbox });
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hash === setup.workflowHash) return;
  await client.putFile(setup.owner, setup.repo, `.github/workflows/${WORKFLOW_FILE}`, text, 'agentix: Worker-Workflow aktualisieren (nur benötigte Secrets)', setup.defaultBranch);
  await saveSettings({ github: { ...effectiveSettings.value.github!, workflowHash: hash } });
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

export async function startAgentRun(input: { chatId: string; prompt: string; modes: ModeId[]; capabilities?: string[]; projectId: string | null; preferredModel: string | null; modelPolicy?: ModelPolicy | null; parentRunId?: string | null; workBranch?: string | null; displayText?: string; repo?: RepoChoice | null }) {
  const store = db.value; if (!store) throw new Error('Keine Datenbank verbunden.');
  if (store.kind !== 'firestore') throw new Error('Agentenaufträge brauchen die Cloud-Datenbank. Melde dich an.');
  const project = projects.value.find((item) => item.id === input.projectId) ?? null;
  const setup = effectiveSettings.value.github;
  const id = makeId('run');
  // Im Chat gewähltes Repository hat Vorrang vor Projekt- und Worker-Repository.
  const repo = input.repo ?? project?.repo ?? (setup ? { owner: setup.owner, name: setup.repo, defaultBranch: setup.defaultBranch } : null);
  const title = input.prompt.split('\n')[0].slice(0, 90) || 'Agentenauftrag';
  const run = createRun({ id, title, prompt: input.prompt, chatId: input.chatId, projectId: input.projectId, modes: input.modes, preferredModel: input.preferredModel, repo: repo ? { owner: repo.owner, name: repo.name, baseBranch: repo.defaultBranch, workBranch: input.workBranch ?? workBranchFor(id) } : null });
  const policy = input.modelPolicy ?? effectiveSettings.value.modelSwitch ?? null;
  if (policy) run.modelPolicy = policy;
  if (input.parentRunId) run.parentRunId = input.parentRunId;
  if (input.capabilities?.length) run.capabilities = input.capabilities;
  const now = new Date().toISOString();
  const message: ChatMessage = { id: makeId('msg'), chatId: input.chatId, role: 'user', text: input.displayText ?? input.prompt, createdAt: now, runId: id, status: 'done' };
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
/** Anweisung an einen laufenden oder wartenden Auftrag (erreicht den Agenten am nächsten kontrollierten Punkt). */
export async function sendInstruction(run: Run, text: string) {
  const id = makeId('ins').replace(/[^a-zA-Z0-9_]/g, '_');
  const now = new Date().toISOString();
  await db.value!.update(`runs/${run.id}`, { [`control.instructions.${id}`]: { text: text.slice(0, 8000), at: now }, updatedAt: now });
  if (!leaseActive(run) && ['paused', 'waiting', 'ready', 'failed'].includes(run.status) && !run.pendingApproval) {
    await db.value!.update(`runs/${run.id}`, { status: 'ready', 'control.pauseRequested': false, waitingReason: null, nextWakeAt: null, error: null, currentActivity: 'Neue Anweisung – Worker wird gestartet', updatedAt: now });
    const result = await dispatchWorker(run.id);
    toast(result.ok ? 'Anweisung gespeichert – ein Worker setzt den Auftrag damit fort.' : result.reason, result.ok ? 'success' : 'error');
  } else toast('Anweisung gesendet – der Agent übernimmt sie am nächsten Arbeitsschritt.', 'success');
}

/** Folgeauftrag auf dem Arbeitsbranch eines abgeschlossenen Auftrags („Weiterarbeiten“). */
export async function continueRun(run: Run, instruction: string) {
  if (!run.chatId) throw new Error('Auftrag ist keinem Chat zugeordnet.');
  const prompt = `${instruction}\n\n[Fortsetzung von Auftrag „${run.title}“ (${run.id}). Arbeite auf demselben Branch ${run.repo?.workBranch ?? ''} weiter.]\nBisheriges Ergebnis:\n${(run.result ?? '').slice(0, 6000)}`;
  return startAgentRun({ chatId: run.chatId, prompt, modes: run.modes ?? [], projectId: run.projectId, preferredModel: run.preferredModel, modelPolicy: run.modelPolicy ?? null, parentRunId: run.id, workBranch: run.repo?.workBranch ?? null, displayText: instruction });
}

/** Modellwechsel für einen laufenden Auftrag anfordern (target null = Supervisor wählt das beste kostenlose Modell). */
export async function requestModelSwitch(run: Run, target: string | null) {
  await db.value!.update(`runs/${run.id}`, { 'control.modelSwitchRequest': { target, at: new Date().toISOString() }, updatedAt: new Date().toISOString() });
  toast(leaseActive(run) ? 'Modellwechsel angefordert – erfolgt am nächsten sicheren Übergabepunkt.' : 'Modellwechsel vorgemerkt – gilt beim nächsten Worker-Start.', 'success');
}

/** Auswahl im Modus „Ask Before Switching“. */
export async function chooseModelSwitch(run: Run, modelKey: string) {
  if (!run.pendingModelSwitch) return;
  await db.value!.update(`runs/${run.id}`, { 'control.modelSwitchChoice': { handoffSeq: run.pendingModelSwitch.handoffSeq, modelKey }, status: leaseActive(run) ? run.status : 'ready', updatedAt: new Date().toISOString() });
  if (!leaseActive(run)) { const result = await dispatchWorker(run.id); toast(result.ok ? 'Auswahl gespeichert – ein Worker übernimmt mit dem gewählten Modell.' : result.reason, result.ok ? 'success' : 'error'); }
}

export async function setRunModelPolicy(run: Run, policy: ModelPolicy) {
  await db.value!.update(`runs/${run.id}`, { modelPolicy: policy, updatedAt: new Date().toISOString() });
}

/** Markdown-Bericht eines Auftrags (zum Teilen/Archivieren). */
export function buildRunReport(run: Run, data: { tasks: TaskNode[]; agents: AgentInstance[]; artifacts: Artifact[]; checkpoints: Checkpoint[]; handoffs: HandoffRecord[]; events: AgentEvent[] }) {
  const line = (text: string) => text.replace(/\n+/g, ' ').trim();
  const files = [...new Set(data.events.filter((event) => event.kind === 'file' && event.file && event.file.op !== 'read').map((event) => event.file!.path))];
  const parts = [
    `# ${run.title}`, '',
    `- Status: **${run.status}** · erstellt ${new Date(run.createdAt).toLocaleString('de-DE')}${run.endedAt ? ` · beendet ${new Date(run.endedAt).toLocaleString('de-DE')}` : ''}`,
    run.repo?.name ? `- Repository: ${run.repo.owner}/${run.repo.name} · Branch \`${run.repo.workBranch}\`` : '',
    `- Modi: ${(run.modes ?? []).join(', ') || '–'} · Modellaufrufe: ${run.stats?.modelCalls ?? 0} · Tokens: ${(run.stats?.inputTokens ?? 0) + (run.stats?.outputTokens ?? 0)} · Werkzeugaufrufe: ${run.stats?.toolCalls ?? 0}`, '',
    '## Auftrag', '', run.prompt, '',
    '## Ergebnis', '', run.result ?? run.error ?? '_noch kein Ergebnis_', '',
    '## Aufgaben', '', ...data.tasks.filter((task) => task.parentId).sort((a, b) => a.order - b.order).map((task) => `- [${task.status === 'completed' ? 'x' : ' '}] ${task.title} (${task.status})${task.result ? ` – ${line(task.result).slice(0, 300)}` : ''}`), '',
    '## Agenten', '', ...data.agents.map((agent) => `- ${agent.name} (${agent.role}) · Modell ${agent.model ?? '–'} · ${agent.status}`), '',
    files.length ? '## Geänderte Dateien' : '', ...files.map((file) => `- \`${file}\``), '',
    data.handoffs.length ? '## Modellwechsel' : '', ...data.handoffs.map((handoff) => `- #${handoff.seq} ${handoff.fromModel ?? '–'} → ${handoff.toModel ?? '–'} (${handoff.trigger}, ${handoff.status})`), '',
    data.artifacts.length ? '## Ergebnisse' : '', ...data.artifacts.map((artifact) => `- ${artifact.name} (${artifact.kind})`), '',
    '## Checkpoints', '', ...data.checkpoints.map((checkpoint) => `- #${checkpoint.seq} ${new Date(checkpoint.at).toLocaleString('de-DE')} – ${checkpoint.reason}`), '',
    `_Erstellt mit Agentix am ${new Date().toLocaleString('de-DE')}_`,
  ];
  return parts.filter((part, index, all) => !(part === '' && all[index - 1] === '')).join('\n');
}

/** Kompletter Agentenverlauf als Text: Nachrichten, Werkzeugaufrufe mit Eingaben und Ergebnissen, Dateien, Ergebnis. */
export function buildRunTranscript(run: Run, events: AgentEvent[], agents: AgentInstance[] = []) {
  const name = new Map(agents.map((agent) => [agent.id, agent.name]));
  const time = (iso: string) => new Date(iso).toLocaleTimeString('de-DE');
  const lines = [`# ${run.title}`, `Status: ${run.status}`, '', '## Auftrag', run.prompt, '', '## Verlauf'];
  for (const event of events) {
    if (event.status === 'started' && event.kind !== 'tool' && event.kind !== 'integration') continue;
    const who = name.get(event.agentId) ?? event.agentId;
    if (event.kind === 'message') { lines.push('', `[${time(event.at)}] ${who}:`, event.detail ?? event.title); continue; }
    if ((event.kind === 'tool' || event.kind === 'integration') && event.status === 'started') continue;
    lines.push(`[${time(event.at)}] ${who} · ${event.kind}${event.tool ? ` (${event.tool})` : ''}: ${event.title}${event.durationMs != null ? ` – ${Math.round(event.durationMs)} ms` : ''}`);
    const args = (event.data as { args?: unknown; input?: unknown } | null)?.args ?? (event.data as { input?: unknown } | null)?.input;
    if (args) lines.push(`  Eingabe: ${typeof args === 'string' ? args : JSON.stringify(args)}`);
    if (event.file?.diff) lines.push('  Änderungen:', event.file.diff.split('\n').map((line) => `    ${line}`).join('\n'));
    else if (event.detail && event.kind !== 'model') lines.push(`  ${event.detail.slice(0, 4000).replace(/\n/g, '\n  ')}`);
  }
  lines.push('', '## Ergebnis', run.result ?? run.error ?? '(noch kein Ergebnis)');
  return lines.join('\n');
}

export function downloadText(name: string, text: string, mime = 'text/markdown') {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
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

/**
 * Legt ein Secret verschlüsselt (libsodium, öffentlicher Repository-Schlüssel) als GitHub-Actions-Secret an, nimmt den
 * Namen in die ausdrückliche Secret-Liste des Workflows auf und schreibt den Workflow neu. Der Wert wird nicht im
 * Tresor oder in Firestore gespeichert.
 */
export async function addWorkerSecret(name: string, value: string) {
  const setup = effectiveSettings.value.github; const client = githubClient();
  if (!setup?.installedAt) throw new Error('Zuerst den Cloud-Worker einrichten (Einrichtung → GitHub).');
  if (!client) throw new Error('Tresor entsperren – der GitHub-Token wird zum Hinterlegen gebraucht.');
  await client.setSecret(setup.owner, setup.repo, name, value);
  const names = [...new Set([...(setup.secrets ?? []), name])];
  await saveSettings({ github: { ...setup, secrets: names } });
  await ensureWorkflowCurrent(client, names);
}

/** Sonderaufgabe im Worker starten (z. B. push-test, desktop-probe). */
export async function dispatchWorkerTask(task: string) {
  const setup = effectiveSettings.value.github; const client = githubClient();
  if (!setup?.installedAt) throw new Error('Kein Cloud-Worker eingerichtet.');
  if (!client) throw new Error('Tresor entsperren, um einen Worker zu starten.');
  await ensureRunnerCurrent(client).catch(() => null);
  await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: '', chain: '0', task });
}
