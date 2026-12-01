/**
 * Einzeltests aller Werkzeuge mit echter Ausführung (ohne Sprachmodell).
 * Netzwerkabhängige Werkzeuge (Websuche, Blender-Download) werden zusätzlich in der CI mit Internetzugang geprüft.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent, Artifact, FileOp } from '../../src/core/types';
import { ArtifactSink } from '../../runner/artifacts';
import { EventBus } from '../../runner/events';
import { Repo } from '../../runner/repo';
import { runProcess } from '../../runner/sandbox';
import { FileStore } from '../../runner/store/fileStore';
import type { ToolContext, ToolResult } from '../../runner/tools/context';
import { closeBrowser } from '../../runner/tools/browser';
import { IMPLEMENTATIONS, probeCapabilities } from '../../runner/tools/index';

let tmp: string; let ws: string; let ctx: ToolContext; const fileEvents: Array<{ op: FileOp; path: string; diff?: string }> = []; const artifacts: Artifact[] = [];

async function call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tool = IMPLEMENTATIONS.get(name)!;
  try { return await tool.run(args, { ...ctx, callId: `t_${name}_${Date.now()}` }); }
  catch (error) { return { content: `Fehler: ${(error as Error).message}`, isError: true }; }
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-tools-'));
  ws = path.join(tmp, 'ws'); await fs.mkdir(ws);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: ws });
  await fs.writeFile(path.join(ws, 'README.md'), '# Werkzeugtest\nZeile zwei\n');
  execFileSync('git', ['add', '.'], { cwd: ws }); execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: ws });
  const repo = new Repo(new FileStore(path.join(tmp, 'store')), 'u');
  const events = new EventBus(repo, 'run_tools', { intervalMs: 50 });
  const sink = new ArtifactSink(repo, 'run_tools', null, ws);
  const capabilities = await probeCapabilities(path.join(tmp, 'cache'), { githubToken: false, sandboxUser: null });
  ctx = {
    runId: 'run_tools', agentId: 'main', taskId: null, callId: 'x', workspace: ws, cacheDir: path.join(tmp, 'cache'), repo, events, capabilities, github: null, secrets: {}, signal: new AbortController().signal,
    planning: {} as ToolContext['planning'], spawnSubagent: async () => ({ content: 'n/a' }), discoverTools: async () => ({ content: '' }),
    publishArtifact: async (input) => { const artifact = await sink.publish({ ...input, agentId: 'main', taskId: null, sourceTool: 'test' }); artifacts.push(artifact); return artifact; },
    idempotent: async (_tool, _args, run) => ({ result: await run(), replayed: false }),
    assertWritable: () => undefined,
    fileEvent: (op, relativePath, extra) => { fileEvents.push({ op, path: relativePath, diff: extra?.diff }); },
    runAs: (command, args, options) => runProcess(command, args, options),
  };
  await fs.mkdir(ctx.cacheDir, { recursive: true });
  process.env.AGENTIX_ALLOW_PRIVATE_FETCH = '1'; // lokale Testseiten für Browser-Werkzeuge
}, 60_000);
afterAll(async () => { await closeBrowser(); delete process.env.AGENTIX_ALLOW_PRIVATE_FETCH; await fs.rm(tmp, { recursive: true, force: true }); });

describe('File Manager', () => {
  it('liest, schreibt, bearbeitet (mit Diff), verschiebt, kopiert, sucht, prüft und löscht', async () => {
    expect((await call('write_file', { path: 'src/app.ts', content: 'export const a = 1;\n' })).content).toContain('Erstellt');
    expect(fileEvents.at(-1)).toMatchObject({ op: 'create', path: 'src/app.ts' });
    expect((await call('read_file', { path: 'src/app.ts' })).content).toContain('export const a = 1;');
    expect((await call('edit_file', { path: 'src/app.ts', oldText: 'a = 1', newText: 'a = 2' })).content).toContain('Geändert');
    expect(fileEvents.at(-1)?.diff).toContain('+export const a = 2;');
    expect((await call('edit_file', { path: 'src/app.ts', oldText: 'gibt es nicht', newText: 'x' })).isError).toBe(true);
    await call('copy_file', { from: 'src/app.ts', to: 'src/copy.ts' });
    await call('move_file', { from: 'src/copy.ts', to: 'lib/moved.ts' });
    expect((await call('list_files', { path: '.', depth: 3 })).content).toMatch(/lib\/moved\.ts/);
    expect((await call('search_files', { pattern: 'a = 2' })).content).toContain('src/app.ts:1');
    expect((await call('file_info', { path: 'src/app.ts' })).data?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await call('delete_file', { path: 'lib/moved.ts' })).content).toContain('Gelöscht');
    expect((await call('read_file', { path: '../../etc/passwd' })).isError).toBe(true);
  });
});

describe('Archive & Download Manager', () => {
  it('vergleicht Dateien (Unified Diff) und meldet identische Dateien', async () => {
    await fs.writeFile(path.join(ws, 'v1.txt'), 'a\nb\nc\n'); await fs.writeFile(path.join(ws, 'v2.txt'), 'a\nB\nc\n'); await fs.writeFile(path.join(ws, 'v3.txt'), 'a\nb\nc\n');
    const diff = await call('diff_files', { a: 'v1.txt', b: 'v2.txt' });
    expect(diff.isError).toBeFalsy();
    expect(diff.content).toContain('-b'); expect(diff.content).toContain('+B');
    expect((await call('diff_files', { a: 'v1.txt', b: 'v3.txt' })).content).toMatch(/identisch/);
    expect((await call('diff_files', { a: 'v1.txt', b: '../outside.txt' })).isError).toBe(true);
  });

  it('API-Abfrage: nur lesend, nur öffentliche HTTPS-Ziele, keine Zugangsdaten-Header', async () => {
    expect((await call('http_request', { url: 'https://example.com', method: 'POST' })).content).toMatch(/Nur lesende Methoden/);
    expect((await call('http_request', { url: 'http://example.com' })).content).toMatch(/HTTPS/);
    expect((await call('http_request', { url: 'https://127.0.0.1/x' })).isError).toBe(true);
    expect((await call('http_request', { url: 'https://example.com', headers: { Authorization: 'Bearer x' } })).content).toMatch(/nicht erlaubt/);
  });

  it('erstellt ZIP/TAR.GZ/GZ, listet, prüft und entpackt', async () => {
    await fs.mkdir(path.join(ws, 'data'), { recursive: true });
    await fs.writeFile(path.join(ws, 'data', 'a.txt'), 'A'.repeat(1000));
    for (const output of ['out/data.zip', 'out/data.tar.gz']) {
      expect((await call('archive_create', { output, paths: ['data', 'README.md'] })).isError).toBeFalsy();
      expect((await call('archive_list', { path: output })).content).toContain('a.txt');
      expect((await call('archive_verify', { path: output })).content).toContain('in Ordnung');
    }
    expect((await call('archive_create', { output: 'out/readme.gz', paths: ['README.md'] })).isError).toBeFalsy();
    expect((await call('archive_extract', { path: 'out/data.zip', destination: 'unpacked' })).content).toContain('2 Dateien');
    expect(await fs.readFile(path.join(ws, 'unpacked', 'data', 'a.txt'), 'utf8')).toHaveLength(1000);
    expect((await call('archive_extract', { path: 'out/readme.gz', destination: 'gz' })).content).toContain('1 Dateien');
    await fs.writeFile(path.join(ws, 'out', 'broken.zip'), 'PK\u0003\u0004 kaputt');
    expect((await call('archive_verify', { path: 'out/broken.zip' })).isError).toBe(true);
  });
  it('lädt eine Datei per HTTPS herunter und prüft die SHA-256', async () => {
    const result = await call('download_file', { url: 'https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz', path: 'downloads/is-number.tgz' });
    if (result.isError && /fetch failed|ENOTFOUND|Netzwerk/i.test(result.content)) return; // ohne Internet nicht prüfbar
    expect(result.content).toContain('SHA-256');
    expect((await call('archive_list', { path: 'downloads/is-number.tgz' })).content).toContain('package/package.json');
    expect((await call('download_file', { url: 'https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz', path: 'downloads/x.tgz', sha256: '0'.repeat(64) })).isError).toBe(true);
  }, 60_000);
});

describe('Code Runner', () => {
  it('führt Befehle ohne Shell, Python (venv) und Node aus und erkennt erzeugte Dateien', async () => {
    const cmd = await call('run_command', { command: 'git', args: ['log', '--oneline'] });
    expect(cmd.content).toContain('init');
    expect((await call('run_command', { command: 'sudo', args: ['id'] })).isError).toBe(true);
    const py = await call('run_python', { code: "import json\nopen('py-result.json','w').write(json.dumps({'ok': True}))\nprint('python läuft')" });
    expect(py.content).toContain('python läuft');
    expect((py.data?.produced as string[])).toContain('py-result.json');
    const node = await call('run_node', { code: "import fs from 'node:fs'; fs.writeFileSync('node-result.txt', String(6*7)); console.log('node ok');" });
    expect(node.content).toContain('node ok');
    expect(await fs.readFile(path.join(ws, 'node-result.txt'), 'utf8')).toBe('42');
    expect((await call('run_python', { code: 'import sys; sys.exit(3)' })).isError).toBe(true);
  }, 180_000);
});

describe('Git', () => {
  it('Status, Diff, Commit auf agentix/-Branch, Log und Dateiversionen', async () => {
    expect((await call('git_branch', { name: 'main' })).isError).toBe(true);
    expect((await call('git_branch', { name: 'agentix/tooltest' })).content).toContain('agentix/tooltest');
    expect((await call('git_status', {})).content).toContain('agentix/tooltest');
    expect((await call('git_diff', {})).isError).toBeFalsy();
    const commit = await call('git_commit', { message: 'Werkzeugtest' });
    expect(commit.data?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect((await call('git_log', { limit: 5 })).content).toContain('Werkzeugtest');
    expect((await call('file_history', { path: 'src/app.ts' })).content).toContain('Werkzeugtest');
    expect((await call('git_push', {})).isError).toBe(true); // ohne GitHub-Zugang korrekt verweigert
  });
});

describe('Browser Automation & Web-Vorschau (Playwright/Chromium)', () => {
  it('öffnet Seiten, interagiert, nimmt Screenshots auf und erstellt Desktop-/iPhone-Vorschauen', async () => {
    await fs.mkdir(path.join(ws, 'site'), { recursive: true });
    await fs.writeFile(path.join(ws, 'site', 'index.html'), '<!doctype html><title>Testseite</title><h1>Hallo Agentix</h1><input id="q"><button id="b" onclick="document.querySelector(\'h1\').textContent=document.querySelector(\'#q\').value">OK</button>');
    const preview = await call('preview_web', { path: 'site' });
    expect(preview.content).toContain('iPhone');
    expect(preview.content).toContain('Keine Konsolenfehler');
    const { createServer } = await import('node:http');
    const server = createServer(async (_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }).end(await fs.readFile(path.join(ws, 'site', 'index.html'))); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const opened = await call('browser_open', { url, screenshot: true });
    expect(opened.content).toContain('Hallo Agentix');
    const acted = await call('browser_act', { actions: [{ type: 'fill', selector: '#q', value: 'Formular ausgefüllt' }, { type: 'click', selector: '#b' }, { type: 'extract', selector: 'h1' }, { type: 'screenshot', value: 'nach-klick' }] });
    expect(acted.content).toContain('Formular ausgefüllt');
    server.close();
    const images = artifacts.filter((artifact) => artifact.kind === 'image');
    expect(images.length).toBeGreaterThanOrEqual(4);
    expect(images.every((artifact) => artifact.storage.type === 'inline' || artifact.bytes > 180_000)).toBe(true);
  }, 120_000);
  it('blockiert private Ziele, wenn nicht ausdrücklich erlaubt (SSRF-Schutz)', async () => {
    delete process.env.AGENTIX_ALLOW_PRIVATE_FETCH;
    expect((await call('fetch_url', { url: 'http://127.0.0.1:9/' })).content).toMatch(/privaten|reservierten/);
    expect((await call('download_file', { url: 'https://localhost/x', path: 'x' })).isError).toBe(true);
    process.env.AGENTIX_ALLOW_PRIVATE_FETCH = '1';
  });
});

describe('Unreal Engine Runner', () => {
  it('analysiert Projekte, legt C++-Klassen an, bearbeitet INI-Dateien und meldet fehlende Engine ehrlich', async () => {
    await fs.mkdir(path.join(ws, 'Game', 'Source', 'MyGame', 'Public'), { recursive: true });
    await fs.mkdir(path.join(ws, 'Game', 'Source', 'MyGame', 'Private'), { recursive: true });
    await fs.mkdir(path.join(ws, 'Game', 'Config'), { recursive: true });
    await fs.writeFile(path.join(ws, 'Game', 'MyGame.uproject'), JSON.stringify({ FileVersion: 3, EngineAssociation: '5.4', Modules: [{ Name: 'MyGame', Type: 'Runtime', LoadingPhase: 'Default' }], Plugins: [{ Name: 'EnhancedInput', Enabled: true }] }));
    await fs.writeFile(path.join(ws, 'Game', 'Source', 'MyGame', 'MyGame.Build.cs'), 'using UnrealBuildTool;');
    const info = await call('unreal_project', { path: 'Game' });
    expect(info.content).toContain('MyGame (Runtime, Default)');
    expect(info.content).toContain('Engine in dieser Umgebung: nein');
    expect((await call('unreal_scaffold_class', { module: 'MyGame', className: 'Door', baseClass: 'AActor' })).content).toContain('ADoor');
    expect(await fs.readFile(path.join(ws, 'Game', 'Source', 'MyGame', 'Public', 'Door.h'), 'utf8')).toContain('class MYGAME_API ADoor : public AActor');
    await call('unreal_config', { file: 'Game/Config/DefaultEngine.ini', section: '/Script/EngineSettings.GameMapsSettings', key: 'GameDefaultMap', value: '/Game/Maps/Main' });
    expect(await fs.readFile(path.join(ws, 'Game', 'Config', 'DefaultEngine.ini'), 'utf8')).toContain('GameDefaultMap=/Game/Maps/Main');
    expect(IMPLEMENTATIONS.get('unreal_build')!.available(ctx.capabilities)).toMatch(/UE_ROOT/);
  });
});

describe('Medien & Ergebnisse', () => {
  it('verarbeitet Bilder mit FFmpeg und veröffentlicht Ergebnisse', async () => {
    if (!ctx.capabilities.ffmpeg) return;
    await call('run_command', { command: 'ffmpeg', args: ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1', '-frames:v', '1', 'frame.png'] });
    const scaled = await call('image_process', { input: 'frame.png', output: 'frame-small.png', width: 160 });
    expect(scaled.content).toContain('frame-small.png');
    const video = await call('ffmpeg', { args: ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=5', '-t', '1', 'clip.mp4'] });
    expect(video.isError).toBeFalsy();
    const published = await call('publish_artifact', { path: 'README.md', title: 'Projektbeschreibung' });
    expect(published.content).toContain('Projektbeschreibung');
    expect(artifacts.some((artifact) => artifact.name === 'Projektbeschreibung' && artifact.storage.type === 'inline')).toBe(true);
  }, 60_000);
});

describe('Ereignisse', () => {
  it('Ereignisse landen gebündelt im Speicher', async () => {
    ctx.events.emit({ kind: 'status', title: 'Werkzeugtest abgeschlossen' });
    await ctx.events.close();
    const batches = await ctx.repo.store.query<{ events: AgentEvent[] }>(ctx.repo.path('runs', 'run_tools', 'events'));
    expect(batches.flatMap((batch) => batch.data.events).some((event) => event.title === 'Werkzeugtest abgeschlossen')).toBe(true);
  });
});
