/**
 * Online-Tests mit echten Diensten – laufen in GitHub Actions (Internetzugang).
 * Ergebnisse werden zusätzlich als Bericht (test-results/online-report.json) gespeichert.
 * Keine kostenpflichtigen Dienste: nur öffentliche Kataloge, GitHub Models (Free-Kontingent), Wikipedia,
 * download.blender.org und Ollama/Hugging Face (Open Weights, Ausführung auf der Runner-CPU).
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { huggingFaceGgufFiles, huggingFaceSearch, openRouterCatalog } from '../../src/core/catalog';
import { chat, parseRateLimitHeaders } from '../../src/core/providers/chat';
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
  it('GitHub Models: Status protokollieren (laut GitHub am 30.07.2026 eingestellt)', async () => {
    const response = await fetch('https://models.github.ai/catalog/models', token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
    const body = await response.text();
    let isCatalog = false; try { isCatalog = Array.isArray(JSON.parse(body)); } catch { isCatalog = false; }
    report.githubModels = { status: response.status, contentType: response.headers.get('content-type'), bodyStart: body.slice(0, 60), servesCatalog: isCatalog };
  }, 60_000);
});

function toolContext(ws: string, artifacts: Artifact[]): ToolContext {
  const repo = new Repo(new FileStore(path.join(tmp, 'store')), 'u');
  const sink = new ArtifactSink(repo, 'online', null, ws);
  return {
    runId: 'online', agentId: 'main', taskId: null, callId: `c${Date.now()}`, workspace: ws, cacheDir: CACHE, repo, events: new EventBus(repo, 'online'),
    capabilities: { python: 'python3', node: process.version, git: 'git', ffmpeg: null, blender: null, playwright: null, unreal: null, githubToken: false, sandboxUser: null, os: process.platform, arch: process.arch },
    github: null, secrets: {}, signal: new AbortController().signal, planning: {} as ToolContext['planning'], spawnSubagent: async () => ({ content: '' }), discoverTools: async () => ({ content: '' }),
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

describe('Echter Agentenlauf im Cloud-Worker mit kostenlosem Open-Weights-Modell (Ollama, CPU)', () => {
  it('plant, schreibt eine Datei mit echtem Werkzeug und schließt ab', async () => {
    buildRunner();
    const ws = path.join(tmp, 'agent'); await fs.mkdir(ws);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: ws });
    await fs.writeFile(path.join(ws, 'README.md'), '# Demo\n');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: ws }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: ws });
    const storeDir = path.join(tmp, 'agent-store'); const repo = new Repo(new FileStore(storeDir), 'u1');
    const now = new Date().toISOString();
    const modelId = 'hf.co/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M';
    const run = createRun({ id: 'run_online_agent', title: 'Datei anlegen', prompt: 'Lege mit dem Werkzeug write_file die Datei hello.txt mit genau dem Inhalt "Hallo Agentix" an. Antworte danach ohne Werkzeug mit einem kurzen Satz.', preferredModel: `ollama-runner::${modelId}` });
    await repo.store.commit([
      { type: 'set', path: repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: now } },
      { type: 'set', path: repo.path('providers', 'ollama-runner'), data: { id: 'ollama-runner', templateId: 'ollama-runner', label: 'Ollama im Cloud-Runner', baseUrl: '', enabled: true, freeConfirmed: true, secretName: null, hasBrowserSecret: false, createdAt: now, updatedAt: now } },
      { type: 'set', path: repo.path('models', `ollama-runner::${modelId}`.replace(/\//g, '|')), data: { id: `ollama-runner::${modelId}`, providerId: 'ollama-runner', modelId, label: 'Qwen2.5 3B (Q4_K_M)', source: 'huggingface', capabilities: ['chat', 'tools'], contextWindow: 16384, maxOutputTokens: null, license: 'qwen-research', sizeBytes: null, quantization: 'Q4_K_M', costClass: 'local', pricing: { inputPerMTok: null, outputPerMTok: null, source: null }, rateLimitTier: null, qualityTier: 2, speedTier: 2, runtimes: ['runner-ollama'], status: { catalog: true, downloaded: 'no', registered: true, inferenceReady: null }, enabled: true, updatedAt: now } },
      { type: 'set', path: repo.path('runs', run.id), data: run as unknown as Record<string, unknown> },
    ]);
    const started = Date.now();
    const output = await new Promise<{ code: number | null; text: string }>((resolve) => {
      const child = spawn(process.execPath, [RUNNER], { env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTIX_STORE: `file:${storeDir}`, AGENTIX_UID: 'u1', AGENTIX_WORKSPACE: ws, AGENTIX_CACHE_DIR: CACHE, AGENTIX_RUN_ID: run.id, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'ci/agentix-online' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let text = ''; child.stdout.on('data', (chunk) => { text += chunk; }); child.stderr.on('data', (chunk) => { text += chunk; });
      child.on('exit', (code) => resolve({ code, text }));
    });
    const final = (await repo.run(run.id))!.data as Run;
    const events = (await repo.store.query<{ events: Array<{ title: string; kind: string }> }>(repo.path('runs', run.id, 'events'))).flatMap((doc) => doc.data.events);
    report.agentRun = { durationMs: Date.now() - started, status: final.status, result: final.result, error: final.error, waitingReason: final.waitingReason, stats: final.stats, events: events.map((event) => `${event.kind}: ${event.title}`).slice(0, 80), log: output.text.slice(-3000) };
    expect(output.code).toBe(0);
    expect(final.status).toBe('completed');
    expect((await fs.readFile(path.join(ws, 'hello.txt'), 'utf8')).trim()).toBe('Hallo Agentix');
  }, 1_500_000);
});

void ROOT; void probeCapabilities; void parseRateLimitHeaders;

describe('Entwicklerwerkzeuge auf echtem Runner (.NET, Godot, FFmpeg, PDF-Vorschau)', () => {
  const run = async (ctx: ToolContext, name: string, args: Record<string, unknown>) => { try { return await IMPLEMENTATIONS.get(name)!.run(args, { ...ctx, callId: `o_${name}` }); } catch (error) { return { content: `Fehler: ${(error as Error).message}`, isError: true }; } };

  it('Abhängigkeiten: ffmpeg (mit Codecs), pypdf, poppler werden erkannt oder geprüft installiert', async () => {
    const ws = await fs.mkdtemp(path.join(tmp, 'deps-'));
    const result = await run(toolContext(ws, []), 'dependencies', { names: ['ffmpeg', 'pypdf', 'poppler', 'dotnet', 'sqlite'], install: true });
    report.dependencies = result.content;
    expect(result.content).toMatch(/- ffmpeg: (?!FEHLT).*Encoder:/);
    expect(result.content).toMatch(/- pypdf: (?!FEHLT)/);
  }, 600_000);

  it('.NET: Konsolenprojekt bauen, Compilerfehler mit Datei/Zeile/Code auswerten', async () => {
    const ws = await fs.mkdtemp(path.join(tmp, 'dotnet-'));
    const ctx = toolContext(ws, []);
    const created = await runProcess('dotnet', ['new', 'console', '-o', 'app', '--force'], { cwd: ws, timeoutMs: 300_000, keepEnv: true, env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' } });
    expect(created.exitCode, created.stderr).toBe(0);
    const ok = await run(ctx, 'dotnet_run', { action: 'build', project: 'app' });
    expect(ok.isError, ok.content).toBeFalsy();
    await fs.writeFile(path.join(ws, 'app', 'Program.cs'), 'Console.WriteLine("x")\n');
    const broken = await run(ctx, 'dotnet_run', { action: 'build', project: 'app' });
    report.dotnet = broken.content.slice(0, 400);
    expect(broken.isError).toBe(true);
    expect(broken.content).toMatch(/Program\.cs:1:\d+ CS1002/);
  }, 900_000);

  it('Godot: Engine geprüft laden (SHA-512), Syntaxfehler finden, ohne Bildschirm laufen', async () => {
    const ws = await fs.mkdtemp(path.join(tmp, 'godot-'));
    const ctx = toolContext(ws, []);
    await fs.writeFile(path.join(ws, 'project.godot'), 'config_version=5\n\n[application]\nconfig/name="Online-Test"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.4")\n');
    await fs.writeFile(path.join(ws, 'main.tscn'), '[gd_scene load_steps=2 format=3]\n\n[ext_resource type="Script" path="res://ok.gd" id="1"]\n\n[node name="Main" type="Node"]\nscript = ExtResource("1")\n');
    await fs.writeFile(path.join(ws, 'ok.gd'), 'extends Node\nfunc _ready():\n\tprint("hallo")\n');
    await fs.writeFile(path.join(ws, 'kaputt.gd'), 'extends Node\nfunc _ready(:\n\tprint("x")\n');
    const check = await run(ctx, 'godot_project', { action: 'check' });
    report.godot = check.content.slice(0, 600);
    expect(check.content).toContain('1/2 ohne Fehler');
    expect(check.content).toContain('kaputt.gd');
    await fs.rm(path.join(ws, 'kaputt.gd'));
    const started = await run(ctx, 'godot_project', { action: 'run', frames: 30 });
    expect(started.content).toMatch(/Exit-Code 0/);
  }, 900_000);

  it('PDF: Seite als Bild rendern (poppler)', async () => {
    const ws = await fs.mkdtemp(path.join(tmp, 'pdf-'));
    const ctx = toolContext(ws, []);
    await run(ctx, 'pdf_tool', { action: 'create', output: 'a.pdf', text: 'Vorschau-Test' });
    const rendered = await run(ctx, 'pdf_tool', { action: 'render', input: 'a.pdf', page: 1 });
    expect(rendered.isError, rendered.content).toBeFalsy();
    expect((await fs.stat(path.join(ws, '.agentix', 'pdf', 'seite-1.png'))).size).toBeGreaterThan(500);
  }, 600_000);
});
