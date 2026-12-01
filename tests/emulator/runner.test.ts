/**
 * Produktionspfad des Cloud-Workers: Runner-Bundle → Firestore (Emulator, Regeln aktiv) als angemeldeter Nutzer.
 * Ablauf: Auftrag anlegen wie die Web-App → Worker 1 arbeitet → SIGKILL → Worker 2 (frischer Klon) setzt fort.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRun } from '../../src/core/runs';
import type { AgentEvent } from '../../src/core/types';
import { API_KEY, AUTH_HOST, FS_HOST, PROJECT, adminGet, adminQuery, fsSet, resetEmulators, signUp } from '../helpers/emulator';
import { buildRunner, RUNNER } from '../helpers/harness';
import { mainScript, startScriptedModel } from '../helpers/scriptedModel';

let tmp: string; let model: Awaited<ReturnType<typeof startScriptedModel>>; let user: Awaited<ReturnType<typeof signUp>>;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });

function startRunner(workspace: string, extra: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, [RUNNER], { env: {
    PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: 'firestore', AGENTIX_FIREBASE_API_KEY: API_KEY, AGENTIX_FIREBASE_PROJECT_ID: PROJECT, AGENTIX_REFRESH_TOKEN: user.refreshToken,
    FIRESTORE_EMULATOR_HOST: FS_HOST, FIREBASE_AUTH_EMULATOR_HOST: AUTH_HOST, AGENTIX_WORKSPACE: workspace, AGENTIX_CACHE_DIR: path.join(tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_LOCAL_REMOTE: '1',
    CUSTOM_TEST_API_KEY: 'k', AGENTIX_LEASE_MS: '3000', AGENTIX_HEARTBEAT_MS: '800', AGENTIX_EVENT_INTERVAL_MS: '250', AGENTIX_WORKER_KIND: 'local', ...extra,
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr!.on('data', (chunk) => process.stdout.write(`[runner:err] ${chunk}`));
  if (process.env.AGENTIX_TEST_VERBOSE) child.stdout!.on('data', (chunk) => process.stdout.write(`[runner] ${chunk}`));
  return child;
}

beforeAll(async () => {
  buildRunner();
  await resetEmulators();
  user = await signUp('worker-test@example.test');
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-fs-'));
  git(tmp, 'init', '-q', '--bare', '-b', 'main', 'origin.git'); git(tmp, 'clone', '-q', 'origin.git', 'ws1');
  await fs.writeFile(path.join(tmp, 'ws1', 'README.md'), '# Projekt\n'); git(path.join(tmp, 'ws1'), 'add', '.'); git(path.join(tmp, 'ws1'), 'commit', '-q', '-m', 'init'); git(path.join(tmp, 'ws1'), 'push', '-q', 'origin', 'main');
  model = await startScriptedModel(mainScript, { delayMs: 120 });
}, 180_000);
afterAll(async () => { await model?.close(); if (tmp) await fs.rm(tmp, { recursive: true, force: true }); });

describe('Cloud-Worker gegen Firestore mit Sicherheitsregeln', () => {
  it('arbeitet, wird hart beendet und von einem zweiten Worker am Checkpoint fortgesetzt', async () => {
    const now = new Date().toISOString();
    const uid = user.uid; const token = user.idToken;
    // Einrichtung so, wie die Web-App sie schreibt (über die Regeln, als Nutzer).
    expect((await fsSet(`users/${uid}/settings/main`, { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now }, token)).status).toBe(200);
    expect((await fsSet(`users/${uid}/providers/custom_test`, { id: 'custom_test', templateId: 'custom', label: 'Scripted', baseUrl: model.url, enabled: true, freeConfirmed: true, secretName: 'CUSTOM_TEST_API_KEY', hasBrowserSecret: false, createdAt: now, updatedAt: now }, token)).status).toBe(200);
    expect((await fsSet(`users/${uid}/chats/c1`, { id: 'c1', title: 'Test', projectId: null, archived: false, lastMessageAt: now, createdAt: now, updatedAt: now }, token)).status).toBe(200);
    const run = createRun({ id: 'run_fs_recovery', title: 'Firestore-Recovery', prompt: 'Notiz, Python, Archiv', chatId: 'c1', repo: { owner: '', name: 'local', baseBranch: 'main', workBranch: 'agentix/fs-run' } });
    expect((await fsSet(`users/${uid}/runs/${run.id}`, run as unknown as Record<string, unknown>, token)).status).toBe(200);

    const first = startRunner(path.join(tmp, 'ws1'), { AGENTIX_RUN_ID: run.id });
    const deadline = Date.now() + 90_000;
    for (;;) {
      const tasks = await adminQuery(`users/${uid}/runs/${run.id}`, 'tasks');
      if (tasks.some((task) => task.title === 'Notiz schreiben' && task.status === 'completed') && ((await adminGet(`users/${uid}/runs/${run.id}`))?.checkpointSeq as number) >= 1) break;
      if (Date.now() > deadline) throw new Error('Kein Fortschritt im ersten Worker');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    first.kill('SIGKILL');
    await new Promise((resolve) => first.once('exit', resolve));
    await new Promise((resolve) => setTimeout(resolve, 3300));
    git(tmp, 'clone', '-q', 'origin.git', 'ws2');
    const second = startRunner(path.join(tmp, 'ws2'));
    const code = await new Promise<number | null>((resolve) => second.once('exit', resolve));
    expect(code).toBe(0);

    const final = (await adminGet(`users/${uid}/runs/${run.id}`))!;
    expect(final.status).toBe('completed');
    expect((final.chain as { sessions: number }).sessions).toBe(2);
    const events = (await adminQuery(`users/${uid}/runs/${run.id}`, 'events')).flatMap((batch) => batch.events as AgentEvent[]).sort((a, b) => a.seq - b.seq);
    expect(events.some((event) => event.title.startsWith('Vorheriger Worker hat sich nicht abgemeldet'))).toBe(true);
    expect(events.some((event) => /Checkpoint #\d+ geladen/.test(event.title))).toBe(true);
    expect((await adminQuery(`users/${uid}/runs/${run.id}`, 'agents')).some((agent) => agent.role === 'testing' && agent.status === 'completed')).toBe(true);
    expect((await adminQuery(`users/${uid}/runs/${run.id}`, 'artifacts')).some((artifact) => artifact.kind === 'image')).toBe(true);
    expect((await adminQuery(`users/${uid}`, 'workers')).length).toBe(2);
    expect((await adminQuery(`users/${uid}`, 'usage')).reduce((sum, row) => sum + (row.requests as number), 0)).toBeGreaterThan(5);
    const quota = await adminQuery(`users/${uid}`, 'meta');
    expect(quota.some((doc) => typeof doc.writes === 'number' && (doc.writes as number) > 0)).toBe(true);
    expect((await adminGet(`users/${uid}/chats/c1/messages/run_${run.id}`))?.text).toContain('Fertig');
  }, 240_000);
});
