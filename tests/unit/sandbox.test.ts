import { zipSync } from 'fflate';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveInside, runProcess, scrubbedEnv } from '../../runner/sandbox';
import { extractArchive, listArchive, safeEntryPath } from '../../runner/tools/archive';
import { htmlToText } from '../../runner/tools/web';
import { scaffoldClass, setIniValue } from '../../runner/tools/unreal';
import { compactHistory, selectToolsForBudget } from '../../runner/agent';
import { TOOL_SPECS } from '../../src/core/tools/spec';
import { IMPLEMENTATIONS } from '../../runner/tools/index';
import { applyFieldPaths } from '../../runner/store/docstore';
import { encodeValue, decodeValue, quoteFieldPath } from '../../runner/store/firestoreRest';

let dir: string;
beforeAll(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-sandbox-')); await fs.mkdir(path.join(dir, 'ws', 'src'), { recursive: true }); await fs.writeFile(path.join(dir, 'secret.txt'), 'geheim'); });
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('Sandbox', () => {
  it('verhindert Pfadflucht über .., absolute Pfade, .git und Symlinks', async () => {
    const ws = path.join(dir, 'ws');
    await expect(resolveInside(ws, '../secret.txt')).rejects.toThrow(/verlässt/);
    await expect(resolveInside(ws, '/etc/passwd')).rejects.toThrow(/Absolute/);
    await expect(resolveInside(ws, '.git/config')).rejects.toThrow(/\.git/);
    await fs.symlink(path.join(dir, 'secret.txt'), path.join(ws, 'link.txt'));
    await expect(resolveInside(ws, 'link.txt')).rejects.toThrow(/Symlink/);
    expect(await resolveInside(ws, 'src/new.ts')).toBe(path.join(await fs.realpath(ws), 'src/new.ts'));
  });
  it('führt Programme ohne Shell aus (keine Command Injection)', async () => {
    const result = await runProcess('echo', ['hallo; rm -rf / && echo $HOME `id`'], { cwd: dir, timeoutMs: 5000 });
    expect(result.stdout.trim()).toBe('hallo; rm -rf / && echo $HOME `id`');
    await expect(runProcess('bash -c id', [], { cwd: dir, timeoutMs: 5000 })).rejects.toThrow(/Ungültiger Programmname/);
  });
  it('bricht nach Timeout ab und begrenzt die Ausgabe', async () => {
    const slow = await runProcess('sleep', ['5'], { cwd: dir, timeoutMs: 300 });
    expect(slow.timedOut).toBe(true);
    const big = await runProcess('python3', ['-c', 'print("x"*500000)'], { cwd: dir, timeoutMs: 10_000, maxOutput: 1000 });
    expect(big.truncated).toBe(true);
    expect(big.stdout.length).toBe(1000);
  });
  it('gibt keine Zugangsdaten an Kindprozesse weiter', async () => {
    process.env.AGENTIX_REFRESH_TOKEN_TEST = 'x'; process.env.MY_API_KEY = 'y'; process.env.GITHUB_TOKEN_DUMMY = 'z';
    const env = scrubbedEnv();
    expect(Object.keys(env).some((key) => /TOKEN|KEY|SECRET/.test(key))).toBe(false);
    const result = await runProcess('env', [], { cwd: dir, timeoutMs: 5000 });
    expect(result.stdout).not.toMatch(/MY_API_KEY|AGENTIX_REFRESH_TOKEN_TEST|GITHUB_TOKEN_DUMMY/);
  });
});

describe('Archive Manager', () => {
  it('lehnt Zip-Slip-Einträge ab und entpackt sichere Archive', async () => {
    const evil = path.join(dir, 'evil.zip');
    await fs.writeFile(evil, zipSync({ '../escape.txt': new TextEncoder().encode('böse') }));
    await expect(extractArchive(evil, path.join(dir, 'out1'))).rejects.toThrow(/Unsicherer Archivpfad/);
    await expect(fs.access(path.join(dir, 'escape.txt'))).rejects.toThrow();
    expect(() => safeEntryPath('/x', '/abs/path')).toThrow();
    const good = path.join(dir, 'good.zip');
    await fs.writeFile(good, zipSync({ 'a/b.txt': new TextEncoder().encode('ok'), 'c.txt': new TextEncoder().encode('ok2') }));
    expect((await listArchive(good)).map((entry) => entry.name).sort()).toEqual(['a/b.txt', 'c.txt']);
    const written = await extractArchive(good, path.join(dir, 'out2'));
    expect(written.sort()).toEqual(['a/b.txt', 'c.txt']);
    expect(await fs.readFile(path.join(dir, 'out2', 'a', 'b.txt'), 'utf8')).toBe('ok');
  });
});

describe('Werkzeug-Registry', () => {
  it('jede spezifizierte Funktion ist implementiert', () => {
    for (const spec of TOOL_SPECS) expect(IMPLEMENTATIONS.has(spec.name)).toBe(true);
    expect(IMPLEMENTATIONS.size).toBe(TOOL_SPECS.length);
  });
  it('wählt bei kleinem Kontext die wichtigsten Werkzeuge', () => {
    const chosen = selectToolsForBudget(TOOL_SPECS, 1500).map((tool) => tool.name);
    expect(chosen.slice(0, 3)).toEqual(['plan_tasks', 'start_task', 'complete_task']);
    expect(chosen.length).toBeLessThan(TOOL_SPECS.length);
  });
  it('verdichtet den Verlauf ohne Tool-Paare zu trennen', () => {
    const history = [{ role: 'system' as const, content: 's' }, { role: 'user' as const, content: 'auftrag' }];
    for (let index = 0; index < 40; index += 1) history.push({ role: 'assistant', content: `Schritt ${index}`, toolCalls: [{ id: `c${index}`, name: 'read_file', arguments: { path: `f${index}` } }] } as never, { role: 'tool', toolCallId: `c${index}`, name: 'read_file', content: 'x'.repeat(2000) } as never);
    const compacted = compactHistory(history, 3000, 500);
    expect(compacted.length).toBeLessThan(history.length);
    expect(compacted[2].content).toContain('Verdichteter Verlauf');
    const firstKept = compacted.findIndex((message, index) => index > 2 && message.role !== 'user');
    expect(compacted[firstKept].role).toBe('assistant');
    for (let index = 0; index < compacted.length; index += 1) if (compacted[index].role === 'tool') expect(['assistant', 'tool']).toContain(compacted[index - 1].role);
  });
});

describe('Unreal, Web und Persistenz-Helfer', () => {
  it('bearbeitet INI-Dateien und erzeugt UCLASS-Gerüste', () => {
    const ini = setIniValue('[/Script/EngineSettings.GameMapsSettings]\nGameDefaultMap=/Game/Old\n', '/Script/EngineSettings.GameMapsSettings', 'GameDefaultMap', '/Game/New');
    expect(ini).toContain('GameDefaultMap=/Game/New');
    expect(setIniValue('', 'Core.Log', 'LogTemp', 'Verbose')).toContain('[Core.Log]\nLogTemp=Verbose');
    const cls = scaffoldClass('MyGame', 'Door', 'AActor');
    expect(cls.header).toContain('class MYGAME_API ADoor : public AActor');
    expect(cls.source).toContain('void ADoor::Tick(float DeltaTime)');
  });
  it('wandelt HTML in Text um und entfernt Skripte', () => {
    const parsed = htmlToText('<html><head><title>T</title><script>alert(1)</script></head><body><h1>Titel</h1><p>A &amp; B</p><a href="/x">Link</a></body></html>', 'https://example.com/a');
    expect(parsed.title).toBe('T');
    expect(parsed.text).not.toContain('alert');
    expect(parsed.text).toContain('# Titel');
    expect(parsed.text).toContain('A & B');
    expect(parsed.links[0]).toContain('https://example.com/x');
  });
  it('kodiert Firestore-Werte und Feldpfade korrekt', () => {
    expect(encodeValue(5)).toEqual({ integerValue: '5' });
    expect(decodeValue(encodeValue({ a: [1, 'x', null, { b: true }] }))).toEqual({ a: [1, 'x', null, { b: true }] });
    expect(quoteFieldPath('hourly.13')).toBe('hourly.`13`');
    expect(quoteFieldPath('control.approvals.abc123')).toBe('control.approvals.abc123');
    expect(applyFieldPaths({ stats: { a: 1 } }, { 'control.pause': true }, { 'stats.a': 2 })).toEqual({ stats: { a: 3 }, control: { pause: true } });
  });
});
