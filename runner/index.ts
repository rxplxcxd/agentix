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
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileStore } from './store/fileStore';
import { FirestoreRestStore } from './store/firestoreRest';
import { Repo } from './repo';
import { runProcess, which, type ProcessResult } from './sandbox';
import { probeCapabilities } from './tools/index';
import type { GitHubContext } from './tools/context';
import { WorkerHost } from './worker';
import type { WorkerKind } from '../src/core/types';

export const RUNNER_VERSION = '1.0.0';
const SANDBOX_USER = 'agentix-tool';

const SECRET_NAMES = ['GITHUB_TOKEN', 'GITHUB_MODELS_TOKEN', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'MISTRAL_API_KEY', 'HF_TOKEN', 'OLLAMA_API_KEY', 'TAVILY_API_KEY', 'BRAVE_API_KEY', 'SEARXNG_URL', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'KIMI_API_KEY', 'TOGETHER_API_KEY', 'CEREBRAS_API_KEY'];

function log(message: string) { process.stdout.write(`[agentix ${new Date().toISOString()}] ${message}\n`); }

/** Liest Secrets einmalig und entfernt sie aus process.env, damit Kindprozesse sie nicht erben. */
function takeSecrets() {
  const secrets: Record<string, string> = {};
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
    const created = await runProcess('sudo', ['-n', 'useradd', '--create-home', '--shell', '/bin/bash', '--gid', group, SANDBOX_USER], { cwd: os.tmpdir(), timeoutMs: 20_000, keepEnv: true });
    if (created.exitCode !== 0) { log(`Sandbox-Benutzer konnte nicht angelegt werden: ${created.stderr}`); return null; }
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
  const sandboxUser = await setupSandboxUser([workspace, cacheDir]);
  const capabilities = await probeCapabilities(cacheDir, { githubToken: Boolean(github), sandboxUser });
  const runAs = (command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string>; input?: string }): Promise<ProcessResult> => {
    if (!sandboxUser) return runProcess(command, args, options);
    const envPairs = Object.entries({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: `/home/${sandboxUser}`, LANG: 'C.UTF-8', PYTHONUNBUFFERED: '1', CI: 'true', ...(options.env ?? {}) }).map(([key, value]) => `${key}=${value}`);
    return runProcess('sudo', ['-n', '-u', sandboxUser, '--', 'env', '-i', ...envPairs, command, ...args], { ...options, env: {} });
  };
  const kind: WorkerKind = process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : (process.env.AGENTIX_WORKER_KIND as WorkerKind) || 'local';
  const host = new WorkerHost({
    repo, kind, label: kind === 'github-actions' ? `GitHub Actions · ${repoSlug} · Lauf ${process.env.GITHUB_RUN_ID ?? ''}` : `Lokaler Worker · ${os.hostname()}`,
    workspace, cacheDir, capabilities, github, secrets, targetRunId: process.env.AGENTIX_RUN_ID || null, chain: Number(process.env.AGENTIX_CHAIN ?? 0) || 0, jobStartedAt, runAs,
    workflowFile: process.env.AGENTIX_WORKFLOW_FILE ?? (kind === 'github-actions' ? 'agentix-worker.yml' : null), workflowRef: process.env.GITHUB_REF_NAME ?? null,
    runUrl: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repoSlug}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
    heartbeatMs: Number(process.env.AGENTIX_HEARTBEAT_MS) || undefined, leaseMs: Number(process.env.AGENTIX_LEASE_MS) || undefined,
    eventIntervalMs: Number(process.env.AGENTIX_EVENT_INTERVAL_MS) || undefined, approvalWaitMs: Number(process.env.AGENTIX_APPROVAL_WAIT_MS) || undefined, switchWaitMs: Number(process.env.AGENTIX_SWITCH_WAIT_MS) || undefined,
    maxRunsPerSession: Number(process.env.AGENTIX_MAX_RUNS) || undefined,
    log,
  });
  log(`Agentix Runner ${RUNNER_VERSION} · Speicher: ${repo.store.kind} · Arbeitsbereich: ${workspace} · Werkzeuge: ${Object.entries(capabilities).filter(([, value]) => value).map(([key]) => key).join(', ')}`);
  const result = await host.loop();
  if (process.env.GITHUB_OUTPUT) {
    const changed = await fs.stat(path.join(cacheDir, '.changed')).then(() => 'true', () => 'false');
    await fs.appendFile(process.env.GITHUB_OUTPUT, `cache_changed=${changed}\nchained=${result.chained}\n`);
  }
  log(`Beendet: ${result.outcomes.length} Auftrag/Aufträge bearbeitet${result.chained ? ', Nachfolger angefordert' : ''}.`);
  return result;
}

const invokedDirectly = process.argv[1] && /runner(\/index)?\.(ts|mjs|js)$|agentix-runner\.mjs$/.test(process.argv[1]);
if (invokedDirectly) {
  main().then(() => process.exit(0), (error) => { log(`FEHLER: ${error instanceof Error ? error.stack : String(error)}`); process.exit(1); });
}
