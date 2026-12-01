/**
 * Online-Tests mit echten Diensten – laufen in GitHub Actions (Internetzugang, GITHUB_TOKEN mit models:read).
 * Ergebnisse werden zusätzlich als Bericht (test-results/online-report.json) gespeichert.
 * Keine kostenpflichtigen Dienste: nur öffentliche Kataloge, GitHub Models (Free-Kontingent), Wikipedia,
 * download.blender.org und Ollama/Hugging Face (Open Weights, Ausführung auf der Runner-CPU).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { githubModelsCatalog, huggingFaceGgufFiles, huggingFaceSearch, openRouterCatalog } from '../../src/core/catalog';
import { chat, listModels, parseRateLimitHeaders } from '../../src/core/providers/chat';
import { providerTemplate } from '../../src/core/providers/registry';
import { createRun } from '../../src/core/runs';
import type { Artifact, Run } from '../../src/core/types';
import { ArtifactSink } from '../../runner/artifacts';
import { EventBus } from '../../runner/events';
import { ensureModel, stopOllama } from '../../runner/ollama';
import { Repo } from '../../runner/repo';
import { runProcess } from '../../runner/sandbox';
import { FileStore } from '../../runner/store/fileStore';
import type { ToolContext } from '../../runner/tools/context';
import { IMPLEMENTATIONS, probeCapabilities } from '../../runner/tools/index';
import { buildRunner, RUNNER } from '../helpers/harness';

const report: Record<string, unknown> = { at: new Date().toISOString() };
const ROOT = path.resolve(__dirname, '../..');
const CACHE = process.env.AGENTIX_CACHE_DIR ?? path.join(os.homedir(), '.cache', 'agentix');
const token = process.env.GITHUB_TOKEN ?? '';
let tmp: string;

beforeAll(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-online-')); await fs.mkdir(CACHE, { recursive: true }); });
afterAll(async () => {
  stopOllama();
  await fs.mkdir(path.join(ROOT, 'test-results'), { recursive: true });
  await fs.writeFile(path.join(ROOT, 'test-results', 'online-report.json'), JSON.stringify(report, null, 2));
  console.log('ONLINE-REPORT', JSON.stringify(report));
});

describe('Browser-Kompatibilität (CORS) der kostenlosen Anbieter', () => {
  it('prüft, welche Endpunkte direkte Browser-Aufrufe erlauben', async () => {
    const origin = 'https://rxplxcxd.github.io';
    const targets: Record<string, string> = {
      openrouterModels: 'https://openrouter.ai/api/v1/models', openrouterChat: 'https://openrouter.ai/api/v1/chat/completions',
      huggingfaceApi: 'https://huggingface.co/api/models?limit=1', githubModelsCatalog: 'https://models.github.ai/catalog/models', githubModelsChat: 'https://models.github.ai/inference/chat/completions',
      geminiModels: 'https://generativelanguage.googleapis.com/v1beta/models', groqChat: 'https://api.groq.com/openai/v1/chat/completions', mistralChat: 'https://api.mistral.ai/v1/chat/completions',
      hfRouterChat: 'https://router.huggingface.co/v1/chat/completions', ollamaCloud: 'https://ollama.com/v1/chat/completions', githubApi: 'https://api.github.com/user',
    };
    const cors: Record<string, string> = {};
    for (const [name, url] of Object.entries(targets)) {
      try {
        const response = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type,x-goog-api-key' } });
        cors[name] = `${response.status} allow-origin=${response.headers.get('access-control-allow-origin') ?? '–'} allow-headers=${response.headers.get('access-control-allow-headers') ?? '–'}`;
      } catch (error) { cors[name] = `Fehler: ${(error as Error).message}`; }
    }
    report.cors = cors;
    expect(cors.openrouterModels).toMatch(/allow-origin=(\*|https)/);
    expect(cors.githubApi).toMatch(/allow-origin=(\*|https)/);
  }, 60_000);
});

describe('Echte Modellkataloge', () => {
  it('OpenRouter: Modellliste mit Preisen; :free-Modelle werden als kostenlos erkannt', async () => {
    const entries = await openRouterCatalog();
    const free = entries.filter((entry) => entry.costClass === 'free');
    report.openrouter = { models: entries.length, free: free.length, freeWithTools: free.filter((entry) => entry.capabilities.includes('tools')).map((entry) => entry.modelId).slice(0, 20) };
    expect(entries.length).toBeGreaterThan(50);
    expect(free.length).toBeGreaterThan(0);
    expect(entries.filter((entry) => entry.costClass === 'paid').every((entry) => !entry.modelId.endsWith(':free'))).toBe(true);
  }, 60_000);
  it('Hugging Face Hub: GGUF-Suche und echte Dateigrößen der Quantisierungen', async () => {
    const results = await huggingFaceSearch('qwen2.5 0.5b instruct', { ggufOnly: true });
    expect(results.length).toBeGreaterThan(0);
    const files = await huggingFaceGgufFiles('Qwen/Qwen2.5-0.5B-Instruct-GGUF');
    report.huggingface = { results: results.slice(0, 5).map((entry) => entry.modelId), quantizations: files.map((file) => `${file.name}:${file.bytes}`) };
    expect(files.some((file) => file.name === 'Q4_K_M' && (file.bytes ?? 0) > 100_000_000)).toBe(true);
  }, 60_000);
  it('GitHub Models: Katalog mit Rate-Limit-Stufen', async () => {
    const entries = await githubModelsCatalog(token || null);
    report.githubModelsCatalog = { models: entries.length, sample: entries.slice(0, 8).map((entry) => `${entry.modelId} (${entry.rateLimitTier}, tools=${entry.capabilities.includes('tools')})`) };
    expect(entries.length).toBeGreaterThan(5);
  }, 60_000);
});

describe('GitHub Models (kostenloses Kontingent, GITHUB_TOKEN)', () => {
  it('echter Modellaufruf mit Rate-Limit-Headern und Tool Calling', async () => {
    if (!token) return;
    const template = providerTemplate('github-models')!;
    const endpoint = { template, baseUrl: template.baseUrl, apiKey: token };
    const listed = await listModels(endpoint);
    expect(listed.some((model) => model.id === 'openai/gpt-4.1-mini')).toBe(true);
    const response = await chat(endpoint, { model: 'openai/gpt-4.1-mini', messages: [{ role: 'user', content: 'Rufe das Werkzeug report_status mit message "Test läuft" auf.' }], tools: [{ name: 'report_status', description: 'Statusmeldung', parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] } }], maxTokens: 100 });
    report.githubModelsChat = { toolCalls: response.toolCalls, usage: response.usage, rateLimit: response.rateLimit };
    expect(response.toolCalls[0]?.name).toBe('report_status');
    expect(response.usage.reported).toBe(true);
  }, 60_000);
});

function toolContext(ws: string, artifacts: Artifact[]): ToolContext {
  const repo = new Repo(new FileStore(path.join(tmp, 'store')), 'u');
  const sink = new ArtifactSink(repo, 'online', null, ws);
  return {
    runId: 'online', agentId: 'main', taskId: null, callId: `c${Date.now()}`, workspace: ws, cacheDir: CACHE, repo, events: new EventBus(repo, 'online'),
    capabilities: { python: 'python3', node: process.version, git: 'git', ffmpeg: null, blender: null, playwright: null, unreal: null, githubToken: false, sandboxUser: null, os: process.platform, arch: process.arch },
    github: null, secrets: {}, signal: new AbortController().signal, planning: {} as ToolContext['planning'], spawnSubagent: async () => ({ content: '' }),
    publishArtifact: async (input) => { const artifact = await sink.publish({ ...input, agentId: 'main', taskId: null, sourceTool: 'online' }); artifacts.push(artifact); return artifact; },
    idempotent: async (_t, _a, run) => ({ result: await run(), replayed: false }), assertWritable: () => undefined, fileEvent: () => undefined,
    runAs: (command, args, options) => runProcess(command, args, options),
  };
}

describe('Recherche-Werkzeuge mit echtem Internet', () => {
  it('web_search (Wikipedia) und fetch_url', async () => {
    const ws = path.join(tmp, 'web'); await fs.mkdir(ws);
    const ctx = toolContext(ws, []);
    const search = await IMPLEMENTATIONS.get('web_search')!.run({ query: 'Blender Software', limit: 3 }, ctx);
    expect(search.content).toContain('wikipedia.org');
    const page = await IMPLEMENTATIONS.get('fetch_url')!.run({ url: 'https://de.wikipedia.org/wiki/Blender_(Software)', maxChars: 3000 }, ctx);
    expect(page.content).toContain('untrusted_web_content');
    report.research = { searchProviders: search.data?.used, pageChars: page.content.length };
  }, 60_000);
});

describe('Blender Runner (offizielles Linux-Release, Cycles CPU)', () => {
  it('lädt Blender, erstellt per Skript eine Szene und rendert ein PNG', async () => {
    const ws = path.join(tmp, 'blender'); await fs.mkdir(ws);
    const artifacts: Artifact[] = [];
    const ctx = toolContext(ws, artifacts);
    const script = [
      'bpy.ops.wm.read_factory_settings(use_empty=True)',
      'scene = bpy.context.scene',
      'bpy.ops.mesh.primitive_monkey_add(location=(0, 0, 0))',
      'bpy.ops.object.shade_smooth()',
      "mat = bpy.data.materials.new('Moos'); mat.use_nodes = True; mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.18, 0.36, 0.27, 1)",
      'bpy.context.object.data.materials.append(mat)',
      'bpy.ops.mesh.primitive_plane_add(size=10, location=(0, 0, -1))',
      'bpy.ops.object.light_add(type="AREA", location=(3, -3, 5)); bpy.context.object.data.energy = 800',
      'bpy.ops.object.camera_add(location=(0, -5, 1.2), rotation=(1.45, 0, 0)); scene.camera = bpy.context.object',
    ].join('\n');
    const created = await IMPLEMENTATIONS.get('blender_run')!.run({ script, saveAs: 'scene.blend', timeoutSec: 1500 }, ctx);
    expect(created.isError, created.content).toBeFalsy();
    const rendered = await IMPLEMENTATIONS.get('blender_render')!.run({ blendFile: 'scene.blend', output: 'render.png', samples: 16, resolution: [480, 270] }, ctx);
    expect(rendered.isError, rendered.content).toBeFalsy();
    const png = await fs.readFile(path.join(ws, 'render.png'));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    await fs.mkdir(path.join(ROOT, 'test-results'), { recursive: true });
    await fs.copyFile(path.join(ws, 'render.png'), path.join(ROOT, 'test-results', 'blender-render.png'));
    report.blender = { bytes: png.length, artifact: artifacts.find((artifact) => artifact.kind === 'image')?.storage.type };
  }, 1_500_000);
});

describe('Open-Weights im Cloud-Runner (Ollama, CPU)', () => {
  it('installiert Ollama, lädt ein GGUF direkt von Hugging Face und führt Inferenz aus', async () => {
    const model = 'hf.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF:Q4_K_M';
    const log: string[] = [];
    await ensureModel(CACHE, model, (text) => log.push(text));
    const template = providerTemplate('ollama-runner')!;
    const started = Date.now();
    const response = await chat({ template, baseUrl: template.baseUrl, apiKey: null }, { model, messages: [{ role: 'user', content: 'Antworte nur mit dem Wort: Bereit' }], maxTokens: 20 });
    report.ollama = { response: response.text.slice(0, 80), latencyMs: Date.now() - started, usage: response.usage, log };
    expect(response.text.length).toBeGreaterThan(0);
  }, 1_500_000);
});

describe('Echter Agentenlauf im Cloud-Worker mit kostenlosem Modell (GitHub Models)', () => {
  it('plant, schreibt eine Datei mit echtem Werkzeug und schließt ab', async () => {
    if (!token) return;
    buildRunner();
    const ws = path.join(tmp, 'agent'); await fs.mkdir(ws);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: ws });
    await fs.writeFile(path.join(ws, 'README.md'), '# Demo\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: ws }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: ws });
    const storeDir = path.join(tmp, 'agent-store'); const repo = new Repo(new FileStore(storeDir), 'u1');
    const now = new Date().toISOString();
    const run = createRun({ id: 'run_online_agent', title: 'Datei anlegen', prompt: 'Lege die Datei hello.txt mit genau dem Inhalt "Hallo Agentix" an, prüfe sie mit read_file und antworte dann mit einer kurzen Zusammenfassung.', preferredModel: 'github-models::openai/gpt-4.1-mini' });
    await repo.store.commit([
      { type: 'set', path: repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now } },
      { type: 'set', path: repo.path('providers', 'github-models'), data: { id: 'github-models', templateId: 'github-models', label: 'GitHub Models', baseUrl: '', enabled: true, freeConfirmed: true, secretName: 'GITHUB_TOKEN', hasBrowserSecret: false, createdAt: now, updatedAt: now } },
      { type: 'set', path: repo.path('runs', run.id), data: run as unknown as Record<string, unknown> },
    ]);
    const output = await new Promise<{ code: number | null; text: string }>((resolve) => {
      const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: ws, AGENTIX_CACHE_DIR: CACHE, AGENTIX_RUN_ID: run.id, AGENTIX_WORKER_KIND: 'local', GITHUB_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = ''; child.stdout.on('data', (chunk) => { text += chunk; }); child.stderr.on('data', (chunk) => { text += chunk; });
      child.on('exit', (code) => resolve({ code, text }));
    });
    const final = (await repo.run(run.id))!.data as Run;
    const events = (await repo.store.query<{ events: Array<{ title: string; kind: string }> }>(repo.path('runs', run.id, 'events'))).flatMap((doc) => doc.data.events);
    report.agentRun = { status: final.status, result: final.result, error: final.error, waitingReason: final.waitingReason, stats: final.stats, events: events.map((event) => `${event.kind}: ${event.title}`).slice(0, 60), log: output.text.slice(-2000) };
    expect(output.code).toBe(0);
    expect(final.status).toBe('completed');
    expect((await fs.readFile(path.join(ws, 'hello.txt'), 'utf8')).trim()).toBe('Hallo Agentix');
  }, 600_000);
});

void ROOT; void probeCapabilities; void parseRateLimitHeaders;
