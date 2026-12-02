/**
 * Agentix Runner – Einstiegspunkt für GitHub Actions, lokalen Betrieb und Tests.
 *
 * Umgebungsvariablen:
 *   AGENTIX_STORE=firestore|file:<pfad>      Persistenz (Standard firestore)
 *   AGENTIX_FIREBASE_API_KEY / _PROJECT_ID   öffentliche Firebase-Webkonfiguration
 *   AGENTIX_REFRESH_TOKEN                    Firebase-Refresh-Token des Nutzers (GitHub Secret)
 *   AGENTIX_UID                              nur für file-Store (lokal/Tests)
 *   AGENTIX_RUN_ID / AGENTIX_CHAIN           Zielauftrag und Kettenzähler (workflow_dispatch-Inputs)
 *   AGENTIX_WORKSPACE / AGENTIX_CACHE_DIR    Arbeitsbereich und Werkzeug-Cache
 *   AGENTIX_SANDBOX=user                     Werkzeuge unter separatem OS-Benutzer ausführen (Linux + sudo)
 */
import { ModelHub } from './models';
import fs from 'node:fs/promises';
import { IntegrationManager } from './integrations';
import { CATALOG_BY_ID } from '../src/core/integrations/catalog';
import type { InstalledIntegration } from '../src/core/integrations/types';
import { DEFAULT_COST_POLICY } from '../src/core/types';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from './store/fileStore';
import { FirestoreRestStore } from './store/firestoreRest';
import { Repo } from './repo';
import { errorMessage } from '../src/core/util';
import { runProcess, which, type ProcessResult } from './sandbox';
import { probeCapabilities } from './tools/index';
import type { GitHubContext } from './tools/context';
import { WorkerHost } from './worker';
import type { WorkerKind } from '../src/core/types';

export const RUNNER_VERSION = '1.13.0';
const SANDBOX_USER = 'agentix-tool';

const SECRET_NAMES = ['AGENTIX_FCM_SERVICE_ACCOUNT', 'AGENTIX_GH_APP_ID', 'AGENTIX_GH_APP_KEY', 'GITHUB_TOKEN', 'GITHUB_MODELS_TOKEN', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'HF_TOKEN', 'OLLAMA_API_KEY', 'TAVILY_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'KIMI_API_KEY', 'TOGETHER_API_KEY', 'CEREBRAS_API_KEY', 'NVIDIA_API_KEY', 'ZAI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'SAMBANOVA_API_KEY', 'COHERE_API_KEY', 'POLLINATIONS_API_KEY', 'SILICONFLOW_API_KEY'];

function log(message: string) { process.stdout.write(`[agentix ${new Date().toISOString()}] ${message}\n`); }

/** Liest Secrets einmalig und entfernt sie aus process.env, damit Kindprozesse sie nicht erben. */
function takeSecrets() {
  const secrets: Record<string, string> = {};
  const accept = (name: string, value: string) => { if (value && (SECRET_NAMES.includes(name) || /^CUSTOM_[A-Z0-9_]*API_KEY$/.test(name) || /^AGENTIX_SECRET_/.test(name))) secrets[name.replace(/^AGENTIX_SECRET_/, '')] = value; };
  // Workflow übergibt alle Repository-Secrets gebündelt (toJSON(secrets)); nur bekannte Namen werden übernommen.
  if (process.env.AGENTIX_ALL_SECRETS) {
    try { for (const [name, value] of Object.entries(JSON.parse(process.env.AGENTIX_ALL_SECRETS) as Record<string, string>)) if (typeof value === 'string') accept(name, value); } catch { /* ungültig – ignorieren */ }
    delete process.env.AGENTIX_ALL_SECRETS;
  }
  for (const [name, value] of Object.entries(process.env)) {
    if (!value) continue;
    if (SECRET_NAMES.includes(name) || /^CUSTOM_[A-Z0-9_]*API_KEY$/.test(name) || /^AGENTIX_SECRET_/.test(name)) { secrets[name.replace(/^AGENTIX_SECRET_/, '')] = value; delete process.env[name]; }
  }
  const refresh = process.env.AGENTIX_REFRESH_TOKEN ?? '';
  delete process.env.AGENTIX_REFRESH_TOKEN;
  return { secrets, refresh };
}

async function setupSandboxUser(dirs: string[]): Promise<string | null> {
  if (process.env.AGENTIX_SANDBOX !== 'user' || process.platform !== 'linux' || !(await which('sudo'))) return null;
  const check = await runProcess('sudo', ['-n', 'true'], { cwd: os.tmpdir(), timeoutMs: 10_000, keepEnv: true });
  if (check.exitCode !== 0) return null;
  const group = (await runProcess('id', ['-gn'], { cwd: os.tmpdir(), timeoutMs: 5000, keepEnv: true })).stdout.trim();
  const exists = (await runProcess('id', [SANDBOX_USER], { cwd: os.tmpdir(), timeoutMs: 5000, keepEnv: true })).exitCode === 0;
  if (!exists) {
    const created = await runProcess('sudo', ['-n', 'useradd', '--create-home', '--shell', '/bin/bash', '--gid', group, SANDBOX_USER], { cwd: os.tmpdir(), timeoutMs: 8000, keepEnv: true });
    if (created.exitCode !== 0) { log(`Sandbox-Benutzer konnte nicht angelegt werden (${created.timedOut ? 'Zeitüberschreitung' : `Exit ${created.exitCode}`}): ${created.stderr.trim() || 'keine Ausgabe'} – Werkzeuge laufen ohne separaten Benutzer.`); return null; }
  }
  for (const dir of dirs) await runProcess('chmod', ['-R', 'g+rwX', dir], { cwd: os.tmpdir(), timeoutMs: 120_000, keepEnv: true });
  // .git bleibt für den Sandbox-Benutzer unzugänglich (keine Zugangsdaten, keine History-Manipulation).
  await runProcess('chmod', ['-R', 'g-rwx', path.join(dirs[0], '.git')], { cwd: os.tmpdir(), timeoutMs: 60_000, keepEnv: true }).catch(() => undefined);
  log(`Werkzeuge laufen unter dem separaten Benutzer ${SANDBOX_USER}.`);
  return SANDBOX_USER;
}

export async function main() {
  const { secrets, refresh } = takeSecrets();
  const jobStartedAt = Number(process.env.AGENTIX_JOB_STARTED_AT ? Date.parse(process.env.AGENTIX_JOB_STARTED_AT) : NaN) || Date.now() - Math.round(process.uptime() * 1000);
  const workspace = path.resolve(process.env.AGENTIX_WORKSPACE ?? process.env.GITHUB_WORKSPACE ?? process.cwd());
  const cacheDir = path.resolve(process.env.AGENTIX_CACHE_DIR ?? path.join(os.homedir(), '.cache', 'agentix'));
  await fs.mkdir(cacheDir, { recursive: true });
  const storeSpec = process.env.AGENTIX_STORE ?? 'firestore';
  let repo: Repo;
  if (storeSpec.startsWith('file:')) {
    repo = new Repo(new FileStore(path.resolve(storeSpec.slice(5))), process.env.AGENTIX_UID ?? 'local');
  } else {
    const store = new FirestoreRestStore({ apiKey: process.env.AGENTIX_FIREBASE_API_KEY ?? '', projectId: process.env.AGENTIX_FIREBASE_PROJECT_ID ?? '', refreshToken: refresh, firestoreEmulatorHost: process.env.FIRESTORE_EMULATOR_HOST ?? null, authEmulatorHost: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? null });
    if (!refresh || !process.env.AGENTIX_FIREBASE_PROJECT_ID) throw new Error('Firebase-Zugang fehlt: AGENTIX_REFRESH_TOKEN und AGENTIX_FIREBASE_PROJECT_ID im Setup-Assistenten hinterlegen.');
    await store.token();
    repo = new Repo(store, store.uid!);
  }
  const repoSlug = process.env.GITHUB_REPOSITORY ?? '';
  const github: GitHubContext | null = secrets.GITHUB_TOKEN && repoSlug.includes('/') ? {
    owner: repoSlug.split('/')[0], repo: repoSlug.split('/')[1], token: secrets.GITHUB_TOKEN,
    baseBranch: process.env.AGENTIX_BASE_BRANCH ?? process.env.GITHUB_REF_NAME ?? 'main', workBranch: '',
    apiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com', serverUrl: process.env.GITHUB_SERVER_URL ?? 'https://github.com',
  } : null;
  // Sandbox und Werkzeugerkennung parallel – spart beim Worker-Start Sekunden.
  const [sandboxUser, probed] = await Promise.all([setupSandboxUser([workspace, cacheDir]), probeCapabilities(cacheDir, { githubToken: Boolean(github), sandboxUser: null })]);
  const capabilities = { ...probed, sandboxUser };
  const runAs = (command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string>; input?: string }): Promise<ProcessResult> => {
    if (!sandboxUser) return runProcess(command, args, options);
    const envPairs = Object.entries({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: `/home/${sandboxUser}`, LANG: 'C.UTF-8', PYTHONUNBUFFERED: '1', CI: 'true', ...(options.env ?? {}) }).map(([key, value]) => `${key}=${value}`);
    return runProcess('sudo', ['-n', '-u', sandboxUser, '--', 'env', '-i', ...envPairs, command, ...args], { ...options, env: {} });
  };
  const kind: WorkerKind = process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : (process.env.AGENTIX_WORKER_KIND as WorkerKind) || 'local';
  const makeHost = () => new WorkerHost({
    repo, kind, label: kind === 'github-actions' ? `GitHub Actions · ${repoSlug} · Lauf ${process.env.GITHUB_RUN_ID ?? ''}` : process.env.AGENTIX_WORKER_LABEL || `${kind === 'self-hosted' ? 'Eigener Server' : 'Lokaler Worker'} · ${os.hostname()}`,
    workspace, cacheDir, capabilities, github, secrets, targetRunId: process.env.AGENTIX_RUN_ID || null, chain: Number(process.env.AGENTIX_CHAIN ?? 0) || 0, jobStartedAt, runAs,
    workflowFile: process.env.AGENTIX_WORKFLOW_FILE ?? (kind === 'github-actions' ? 'agentix-worker.yml' : null), workflowRef: process.env.GITHUB_REF_NAME ?? null,
    runUrl: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repoSlug}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
    heartbeatMs: Number(process.env.AGENTIX_HEARTBEAT_MS) || undefined, leaseMs: Number(process.env.AGENTIX_LEASE_MS) || undefined,
    eventIntervalMs: Number(process.env.AGENTIX_EVENT_INTERVAL_MS) || undefined, approvalWaitMs: Number(process.env.AGENTIX_APPROVAL_WAIT_MS) || undefined, switchWaitMs: Number(process.env.AGENTIX_SWITCH_WAIT_MS) || undefined,
    maxRunsPerSession: Number(process.env.AGENTIX_MAX_RUNS) || undefined,
    log,
  });
  const host = makeHost();
  log(`Agentix Runner ${RUNNER_VERSION} · Speicher: ${repo.store.kind} · Arbeitsbereich: ${workspace} · Werkzeuge: ${Object.entries(capabilities).filter(([, value]) => value).map(([key]) => key).join(', ')}`);
  const task = process.env.AGENTIX_TASK ?? '';
  if (task.startsWith('integration-test:')) return runIntegrationTest(repo, task.slice('integration-test:'.length), { secrets, workspace, cacheDir });
  if (task.startsWith('model-tests:')) {
    const hub = new ModelHub(repo, secrets, 'runner', () => undefined);
    await hub.load();
    log(await hub.syncAndTest(task.slice('model-tests:'.length)));
    await hub.saveHealth();
    return { outcomes: [], chained: false };
  }
  if (task === 'push-test') {
    const { parseServiceAccount, sendPush } = await import('./push');
    const appUrl = (await repo.store.get<{ appUrl?: string }>(repo.path('meta', 'push')).catch(() => null))?.data.appUrl ?? '';
    const result = await sendPush(repo, process.env.AGENTIX_FIREBASE_PROJECT_ID ?? '', parseServiceAccount(secrets.AGENTIX_FCM_SERVICE_ACCOUNT), { event: 'completed', title: 'Agentix: Test-Benachrichtigung', body: 'Web-Push funktioniert – diese Nachricht kam vom Cloud-Worker.', link: appUrl, tag: 'push-test' }).catch((error) => ({ sent: 0, removed: 0, skipped: errorMessage(error) }));
    log(`Push-Test: ${result.sent} gesendet${result.skipped ? ` – ${result.skipped}` : ''}`);
    await repo.store.commit([{ type: 'update', path: repo.path('meta', 'push'), data: { lastTest: { at: new Date().toISOString(), sent: result.sent, removed: result.removed, note: result.skipped } } }]).catch(() => undefined);
    return { outcomes: [], chained: false };
  }
  if (task === 'desktop-probe') {
    const { runDesktopProbe } = await import('./desktopProbe');
    const report = await runDesktopProbe(cacheDir, log);
    await repo.store.commit([{ type: 'set', path: repo.path('meta', 'desktop'), data: report as unknown as Record<string, unknown> }]).catch(() => undefined);
    return { outcomes: [], chained: false };
  }
  // Dauerbetrieb (eigener Server, Docker, Hugging Face Space, PC): wartet auf Aufträge, statt sich zu beenden.
  if (process.env.AGENTIX_DAEMON === '1' && kind !== 'github-actions') return daemon(makeHost, host, log);
  let result: Awaited<ReturnType<WorkerHost['loop']>>;
  try { result = await host.loop(); }
  catch (error) {
    // Fehler sichtbar machen: am Auftrag (falls bekannt) und am Worker – bestmöglich, ohne den Originalfehler zu überdecken.
    const message = `${error instanceof Error ? error.message : String(error)}`.slice(0, 1500);
    const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repoSlug}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;
    const at = new Date().toISOString();
    const targetRun = process.env.AGENTIX_RUN_ID;
    if (targetRun) await repo.updateRun(targetRun, { workerError: { at, message, runUrl, workerId: host.id }, currentActivity: `Worker-Fehler: ${message.slice(0, 200)}` }).catch(() => undefined);
    await repo.updateWorker(host.id, { status: 'offline', endedAt: at, error: message }).catch(() => undefined);
    throw error;
  }
  if (process.env.GITHUB_OUTPUT) {
    const changed = await fs.stat(path.join(cacheDir, '.changed')).then(() => 'true', () => 'false');
    await fs.appendFile(process.env.GITHUB_OUTPUT, `cache_changed=${changed}\nchained=${result.chained}\n`);
  }
  log(`Beendet: ${result.outcomes.length} Auftrag/Aufträge bearbeitet${result.chained ? ', Nachfolger angefordert' : ''}.`);
  return result;
}

/**
 * Dauerbetrieb: prüft alle AGENTIX_POLL_MS (Standard 90 s) mit drei schlanken Abfragen, ob Arbeit da ist, und
 * startet dann eine Worker-Sitzung. Alle 15 Minuten läuft eine Sitzung auch ohne Auftrag, damit fällige
 * Automatisierungen angelegt werden. Fehler beenden den Dienst nicht, sondern werden mit Pause protokolliert.
 */
async function daemon(makeHost: () => WorkerHost, first: WorkerHost, log: (line: string) => void): Promise<{ outcomes: Array<{ runId: string }>; chained: boolean }> {
  const pollMs = Math.max(15_000, Number(process.env.AGENTIX_POLL_MS) || 90_000);
  let host = first; let lastSession = 0; let stop = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stop = true; log('Beende nach der laufenden Sitzung …'); });
  log(`Dauerbetrieb aktiv · prüft alle ${Math.round(pollMs / 1000)} s auf neue Aufträge.`);
  // Plattformen wie Hugging Face Spaces erwarten einen offenen Port – einfacher Statusendpunkt ohne Daten.
  if (process.env.PORT) {
    const { createServer } = await import('node:http');
    createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Agentix Worker läuft.\n'); }).listen(Number(process.env.PORT), '0.0.0.0');
    log(`Statusendpunkt auf Port ${process.env.PORT}.`);
  }
  while (!stop) {
    try {
      const due = Date.now() - lastSession > 15 * 60_000;
      if (due || (await host.pickNextRun())) {
        lastSession = Date.now();
        const result = await host.loop();
        if (result.outcomes.length) log(`Sitzung beendet: ${result.outcomes.length} Auftrag/Aufträge bearbeitet.`);
        host = makeHost();
        continue;
      }
    } catch (error) {
      log(`Fehler im Dauerbetrieb: ${error instanceof Error ? error.message : String(error)} – neuer Versuch in 2 Minuten.`);
      await new Promise((resolve) => setTimeout(resolve, 120_000));
      host = makeHost();
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { outcomes: [], chained: false };
}

/** Sonderaufgabe aus der App: Integration im Worker verbinden, Werkzeuge erkennen, Ergebnis speichern. */
async function runIntegrationTest(repo: Repo, id: string, context: { secrets: Record<string, string>; workspace: string; cacheDir: string }) {
  const settings = await repo.settings();
  const policy = { ...DEFAULT_COST_POLICY, ...(settings?.costPolicy ?? {}) };
  const manager = new IntegrationManager({ repo, secrets: context.secrets, workspace: context.workspace, cacheDir: context.cacheDir, events: null, policy: () => policy, ledger: repo.ledger(), environment: 'runner', projectId: null, log, allowLocalhost: process.env.AGENTIX_ALLOW_TEST_PROVIDER === '1' });
  const all = await repo.store.query<InstalledIntegration>(repo.path('integrations'));
  manager.installed = all.map((doc) => doc.data).filter((item) => item.id === id).map((item) => (item.catalogId && CATALOG_BY_ID.has(item.catalogId) ? { ...item, manifest: { ...CATALOG_BY_ID.get(item.catalogId)!, id: item.id } } : item));
  const result = await manager.test(id);
  await manager.close();
  log(`Integrationstest ${id}: ${result.ok ? 'OK' : 'FEHLER'} – ${result.message}`);
  return { outcomes: [], chained: false };
}

const invokedDirectly = process.argv[1] && /runner(\/index)?\.(ts|mjs|js)$|agentix-runner\.mjs$/.test(process.argv[1]);
if (invokedDirectly) {
  main().then(() => process.exit(0), (error) => { log(`FEHLER: ${error instanceof Error ? error.stack : String(error)}`); process.exit(1); });
}
