import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRun } from '../../src/core/runs';
import { modelDocId, type AgentEvent, type Run } from '../../src/core/types';
import { Repo } from '../../runner/repo';
import { FileStore } from '../../runner/store/fileStore';

export const ROOT = path.resolve(__dirname, '../..');
export const RUNNER = path.join(ROOT, 'public/runner/agentix-runner.mjs');
let built = false;
export function buildRunner() { if (!built) { execFileSync(process.execPath, ['scripts/build-runner.mjs'], { cwd: ROOT }); built = true; } }

export async function makeEnv(name: string) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `agentix-${name}-`));
  const storeDir = path.join(tmp, 'store'); const workspace = path.join(tmp, 'ws');
  await fs.mkdir(workspace, { recursive: true });
  const repo = new Repo(new FileStore(storeDir), 'u1');
  return { tmp, storeDir, workspace, repo, cleanup: () => (process.env.AGENTIX_KEEP_TMP ? Promise.resolve() : fs.rm(tmp, { recursive: true, force: true })) };
}

export async function seed(repo: Repo, input: { providers: Array<Record<string, unknown>>; models?: Array<Record<string, unknown>>; run: Partial<Run> & { title: string; prompt: string } }) {
  const now = new Date().toISOString();
  const run = { ...createRun(input.run), ...input.run } as Run;
  await repo.store.commit([
    { type: 'set', path: repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now } },
    ...input.providers.map((provider) => ({ type: 'set' as const, path: repo.path('providers', String(provider.id)), data: { enabled: true, hasBrowserSecret: false, createdAt: now, updatedAt: now, ...provider } })),
    ...(input.models ?? []).map((model) => ({ type: 'set' as const, path: repo.path('models', modelDocId(String(model.id))), data: model })),
    { type: 'set', path: repo.path('runs', run.id), data: run as unknown as Record<string, unknown> },
  ]);
  return run;
}

export function runRunner(env: { storeDir: string; workspace: string; tmp: string }, extra: Record<string, string> = {}): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${env.storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: env.workspace, AGENTIX_CACHE_DIR: path.join(env.tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_WORKER_KIND: 'local', AGENTIX_EVENT_INTERVAL_MS: '200', AGENTIX_HEARTBEAT_MS: '1000', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => resolve({ code, output }));
  });
}

export async function allEvents(repo: Repo, runId: string) {
  return (await repo.store.query<{ events: AgentEvent[] }>(repo.path('runs', runId, 'events'))).flatMap((doc) => doc.data.events).sort((a, b) => a.seq - b.seq);
}

export const testModel = (providerId: string, modelId: string, extra: Record<string, unknown> = {}) => ({ id: `${providerId}::${modelId}`, providerId, modelId, label: modelId, source: 'manual', capabilities: ['chat', 'tools'], contextWindow: 64000, maxOutputTokens: null, license: null, sizeBytes: null, quantization: null, costClass: 'unknown', pricing: { inputPerMTok: null, outputPerMTok: null, source: null }, rateLimitTier: null, qualityTier: 3, speedTier: 3, runtimes: ['hosted'], status: { catalog: true, downloaded: 'not-required', registered: true, inferenceReady: null }, enabled: true, updatedAt: new Date().toISOString(), ...extra });
