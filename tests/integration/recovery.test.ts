/**
 * End-to-End-Test der Task-Engine mit echtem Runner-Prozess, echten Werkzeugen (Dateien, Python, Archiv, Git),
 * eigenständigem Subagent, hartem Abbruch (SIGKILL) und Wiederaufnahme durch einen zweiten Worker mit frischem Klon.
 * Als Modell dient der deterministische Test-Doppelgänger aus tests/helpers/scriptedModel.ts.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRun } from '../../src/core/runs';
import type { AgentEvent, AgentInstance, Artifact, Checkpoint, Run, TaskNode, WorkerRecord } from '../../src/core/types';
import { canonicalJson, sha256Hex } from '../../src/core/util';
import { Repo } from '../../runner/repo';
import { FileStore } from '../../runner/store/fileStore';
import { mainScript, startScriptedModel } from '../helpers/scriptedModel';

const root = path.resolve(__dirname, '../..');
const runnerBundle = path.join(root, 'public/runner/agentix-runner.mjs');
let tmp: string; let model: Awaited<ReturnType<typeof startScriptedModel>>; let repo: Repo; let storeDir: string; let origin: string;
const UID = 'user_test';
const run = createRun({ id: 'run_recoverytest01', title: 'Testauftrag: Notiz, Python, Archiv', prompt: 'Schreibe eine Notiz, führe eine Python-Auswertung aus und packe die Ergebnisse in ein Archiv.', chatId: 'chat_1', repo: { owner: '', name: 'local', baseBranch: 'main', workBranch: 'agentix/test-run' } });

function git(cwd: string, ...args: string[]) { return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }); }

function startRunner(workspace: string, extra: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, [runnerBundle], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${storeDir}`, AGENTIX_UID: UID, AGENTIX_WORKSPACE: workspace, AGENTIX_CACHE_DIR: path.join(tmp, 'cache'),
      AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_LOCAL_REMOTE: '1', CUSTOM_TEST_API_KEY: 'test-key', AGENTIX_LEASE_MS: '3000', AGENTIX_HEARTBEAT_MS: '800', AGENTIX_EVENT_INTERVAL_MS: '250', AGENTIX_WORKER_KIND: 'local', ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (chunk) => process.env.AGENTIX_TEST_VERBOSE && process.stdout.write(`[runner] ${chunk}`));
  child.stderr!.on('data', (chunk) => process.stdout.write(`[runner:err] ${chunk}`));
  return child;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Zeitüberschreitung: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

const events = async () => (await repo.store.query<{ events: AgentEvent[] }>(repo.path('runs', run.id, 'events'))).flatMap((doc) => doc.data.events).sort((a, b) => a.seq - b.seq);

beforeAll(async () => {
  execFileSync(process.execPath, ['scripts/build-runner.mjs'], { cwd: root });
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-recovery-'));
  storeDir = path.join(tmp, 'store'); origin = path.join(tmp, 'origin.git');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  git(tmp, 'clone', '-q', origin, 'ws1');
  await fs.writeFile(path.join(tmp, 'ws1', 'README.md'), '# Testprojekt\n');
  git(path.join(tmp, 'ws1'), 'add', '.'); git(path.join(tmp, 'ws1'), 'commit', '-q', '-m', 'init'); git(path.join(tmp, 'ws1'), 'push', '-q', 'origin', 'main');
  model = await startScriptedModel(mainScript, { delayMs: 120 });
  repo = new Repo(new FileStore(storeDir), UID);
  const now = new Date().toISOString();
  await repo.store.commit([
    { type: 'set', path: repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now } },
    { type: 'set', path: repo.path('providers', 'custom_test'), data: { id: 'custom_test', templateId: 'custom', label: 'Scripted Test', baseUrl: model.url, enabled: true, freeConfirmed: true, secretName: 'CUSTOM_TEST_API_KEY', hasBrowserSecret: false, createdAt: now, updatedAt: now } },
    { type: 'set', path: repo.path('chats', 'chat_1'), data: { id: 'chat_1', title: 'Test', projectId: null, archived: false, lastMessageAt: now, createdAt: now, updatedAt: now } },
    { type: 'set', path: repo.path('runs', run.id), data: run as unknown as Record<string, unknown> },
  ]);
}, 120_000);

afterAll(async () => { await model?.close(); if (tmp && !process.env.AGENTIX_KEEP_TMP) await fs.rm(tmp, { recursive: true, force: true }); });

describe('Unterbrechungsresistente Agentenarbeit', () => {
  it('setzt nach hartem Worker-Abbruch auf einem neuen Worker am letzten Checkpoint fort', async () => {
    const first = startRunner(path.join(tmp, 'ws1'), { AGENTIX_RUN_ID: run.id });
    // Warten, bis die erste Teilaufgabe abgeschlossen und gesichert ist, dann den Worker hart beenden.
    await waitFor(async () => {
      const cps = await repo.store.query<Checkpoint>(repo.path('runs', run.id, 'checkpoints'));
      return cps.some((doc) => doc.data.reason === 'Aufgabe abgeschlossen: Notiz schreiben');
    }, 60_000, 'Checkpoint nach erster Aufgabe');
    first.kill('SIGKILL');
    await new Promise((resolve) => first.once('exit', resolve));

    const afterKill = (await repo.run(run.id))!.data;
    expect(afterKill.status).toBe('running'); // Worker ist ohne Abmeldung verschwunden
    expect(afterKill.lease).not.toBeNull();
    const tasksAfterKill = await repo.tasks(run.id);
    expect(tasksAfterKill.find((task) => task.title === 'Notiz schreiben')?.status).toBe('completed');
    expect(tasksAfterKill.find((task) => task.title === 'Archiv bauen')?.status).not.toBe('completed');

    // Neuer Worker: frischer Klon, keine Kenntnis der alten Unterhaltung, wählt den Auftrag selbst aus der Queue.
    await new Promise((resolve) => setTimeout(resolve, 3200)); // Lease abgelaufen
    git(tmp, 'clone', '-q', origin, 'ws2');
    const second = startRunner(path.join(tmp, 'ws2'));
    const exitCode = await new Promise<number | null>((resolve) => second.once('exit', resolve));
    expect(exitCode).toBe(0);

    const final = (await repo.run(run.id))!.data as Run;
    expect(final.status).toBe('completed');
    expect(final.lease).toBeNull();
    expect(final.result).toContain('Fertig');
    expect(final.chain.sessions).toBe(2);

    // Keine doppelten Aufgaben, alle erledigt
    const tasks = await repo.tasks(run.id);
    const children = tasks.filter((task) => task.parentId !== null);
    expect(children.map((task) => task.title).sort()).toEqual(['Archiv bauen', 'Notiz schreiben', 'Python-Auswertung']);
    expect(tasks.every((task: TaskNode) => task.status === 'completed')).toBe(true);

    // Checkpoints lückenlos versioniert, Integrität prüfbar, Recovery protokolliert
    const checkpoints = (await repo.checkpoints(run.id, 100)).sort((a, b) => a.seq - b.seq);
    expect(checkpoints.map((cp) => cp.seq)).toEqual(checkpoints.map((_cp, index) => index + 1));
    const latest = checkpoints.at(-1)!;
    const { integrity, ...body } = latest;
    expect(await sha256Hex(canonicalJson(body))).toBe(integrity);
    expect(latest.files.map((file) => file.path)).toEqual(expect.arrayContaining(['notes/plan.md', 'result.txt', 'out/bundle.zip']));
    const all = await events();
    expect(all.map((event) => event.seq)).toEqual(all.map((_event, index) => index + 1));
    expect(all.some((event) => event.kind === 'checkpoint' && /Checkpoint #\d+ geladen/.test(event.title))).toBe(true);
    expect(all.some((event) => event.kind === 'status' && event.title.includes('unterbrochenen Auftrag'))).toBe(true);
    expect(all.some((event) => event.kind === 'worker' && event.title.startsWith('Vorheriger Worker hat sich nicht abgemeldet'))).toBe(true);

    // Echte Subagent-Instanz mit eigenem Modell und Ergebnis
    const agents = await repo.agents(run.id) as AgentInstance[];
    const testing = agents.find((agent) => agent.role === 'testing' && agent.status === 'completed');
    expect(testing?.model).toBe('scripted-1');
    expect(testing?.result).toContain('summe=16');
    expect(all.some((event) => event.kind === 'subagent' && event.title.startsWith('Subagent gestartet'))).toBe(true);
    expect(all.some((event) => event.kind === 'subagent' && event.title.startsWith('Subagent beendet'))).toBe(true);
    expect(all.some((event) => event.agentId === testing!.id && event.tool === 'run_python' && event.status === 'ok')).toBe(true);

    // Datei-Aktivität und Ergebnisse aus echten Werkzeugen
    expect(all.some((event) => event.file?.op === 'create' && event.file.path === 'notes/plan.md' && event.file.diff?.includes('+# Plan'))).toBe(true);
    const artifacts = await repo.artifacts(run.id) as Artifact[];
    const chart = artifacts.find((artifact) => artifact.name === 'chart.png');
    expect(chart?.kind).toBe('image');
    expect(chart?.storage.type === 'inline' && chart.storage.base64?.startsWith('iVBORw0KGgo')).toBe(true);
    expect(all.some((event) => event.tool === 'archive_verify' && event.status === 'ok' && event.detail?.includes('in Ordnung'))).toBe(true);

    // Arbeitsstand liegt im Remote-Branch (Checkpoint-Commits wurden gepusht)
    const files = git(origin, 'ls-tree', '-r', '--name-only', 'agentix/test-run');
    expect(files).toContain('notes/plan.md');
    expect(files).toContain('out/bundle.zip');
    expect(git(origin, 'log', '--oneline', 'agentix/test-run')).toContain('Checkpoint');

    // Zwei Worker registriert; die Antwort steht im Chat
    const workers = (await repo.store.query<WorkerRecord>(repo.path('workers'))).map((doc) => doc.data);
    expect(workers).toHaveLength(2);
    expect(workers.filter((worker) => worker.status === 'offline')).toHaveLength(1);
    const message = await repo.store.get<{ text: string; runId: string }>(repo.path('chats', 'chat_1', 'messages', `run_${run.id}`));
    expect(message?.data.text).toContain('Fertig');
    // Verbrauch wurde im Verbrauchsbuch erfasst (inkl. Live-Rate-Limit-Header des Anbieters)
    const usage = await repo.store.query<{ requests: number; live: { remainingRequests: number } | null }>(repo.path('usage'));
    expect(usage.reduce((sum, doc) => sum + doc.data.requests, 0)).toBeGreaterThan(5);
    expect(usage.some((doc) => doc.data.live?.remainingRequests != null)).toBe(true);
  }, 180_000);
});
