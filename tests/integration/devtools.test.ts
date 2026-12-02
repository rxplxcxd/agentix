/**
 * PDF-, Datenbank-, .NET-, Godot-, Unity- und Abhängigkeitswerkzeuge. Deterministische Teile als Unit-Tests; PDF und
 * SQLite laufen echt (Python, pypdf). .NET/Godot-Builds laufen in der Online-CI (Programme dort verfügbar).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checksumFor } from '../../runner/deps';
import { EventBus } from '../../runner/events';
import { Repo } from '../../runner/repo';
import { runProcess } from '../../runner/sandbox';
import { FileStore } from '../../runner/store/fileStore';
import type { ToolContext, ToolResult } from '../../runner/tools/context';
import { classifySql, connectionEnv, godotCompatibility, parseGodotProject, parseMsbuild, parseTrx, parseUnityVersion } from '../../runner/tools/devtools';
import { IMPLEMENTATIONS, probeCapabilities } from '../../runner/tools/index';

let tmp: string; let ws: string; let ctx: ToolContext;
async function call(name: string, args: Record<string, unknown>, secrets: Record<string, string> = {}): Promise<ToolResult> {
  try { return await IMPLEMENTATIONS.get(name)!.run(args, { ...ctx, secrets, callId: `t_${name}` }); } catch (error) { return { content: `Fehler: ${(error as Error).message}`, isError: true }; }
}
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-dev-')); ws = path.join(tmp, 'ws'); await fs.mkdir(ws);
  const repo = new Repo(new FileStore(path.join(tmp, 'store')), 'u');
  ctx = {
    runId: 'r', agentId: 'main', taskId: null, callId: 'x', workspace: ws, cacheDir: path.join(tmp, 'cache'), repo, events: new EventBus(repo, 'r', { intervalMs: 50 }),
    capabilities: await probeCapabilities(path.join(tmp, 'cache'), { githubToken: false, sandboxUser: null }), github: null, secrets: {}, signal: new AbortController().signal,
    planning: {} as ToolContext['planning'], spawnSubagent: async () => ({ content: '' }), discoverTools: async () => ({ content: '' }), publishArtifact: async () => { throw new Error('n/a'); },
    idempotent: async (_t, _a, run) => ({ result: await run(), replayed: false }), assertWritable: () => undefined, fileEvent: () => undefined,
    runAs: (command, args, options) => runProcess(command, args, { ...options, keepEnv: true }),
  };
  await fs.mkdir(ctx.cacheDir, { recursive: true });
}, 60_000);
afterAll(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

describe('Deterministische Auswertung', () => {
  it('SQL-Einstufung: lesend, schreibend, zerstörend (Kommentare und Strings zählen nicht)', () => {
    expect(classifySql('SELECT * FROM t WHERE name = \'drop table x\'')).toBe('read');
    expect(classifySql('WITH a AS (SELECT 1) SELECT * FROM a')).toBe('read');
    expect(classifySql('-- delete from t\nSELECT 1')).toBe('read');
    expect(classifySql('INSERT INTO t VALUES (1)')).toBe('write');
    expect(classifySql('UPDATE t SET a = 1 WHERE id = 2')).toBe('write');
    expect(classifySql('UPDATE t SET a = 1')).toBe('destructive');
    expect(classifySql('DELETE FROM t')).toBe('destructive');
    expect(classifySql('SELECT 1; DROP TABLE t')).toBe('destructive');
    expect(classifySql('ALTER TABLE t DROP COLUMN a')).toBe('destructive');
  });
  it('Verbindungs-URL wird in Umgebungsvariablen zerlegt (Lesemodus erzwungen), nichts im Klartext-Argument', () => {
    const env = connectionEnv('postgres', 'postgres://nutzer:ge%40heim@db.example:6543/app?sslmode=require', true);
    expect(env).toMatchObject({ PGHOST: 'db.example', PGPORT: '6543', PGUSER: 'nutzer', PGPASSWORD: 'ge@heim', PGDATABASE: 'app', PGSSLMODE: 'require', PGOPTIONS: '-c default_transaction_read_only=on' });
  });
  it('MSBuild-Fehler und TRX-Ergebnisse', () => {
    const out = 'Program.cs(12,5): error CS1002: ; expected [/w/app.csproj]\nProgram.cs(12,5): error CS1002: ; expected [/w/app.csproj]\nUtil.cs(3,1): warning CS0168: Variable declared [/w/app.csproj]';
    expect(parseMsbuild(out)).toEqual([{ file: 'Program.cs', line: 12, column: 5, severity: 'error', code: 'CS1002', message: '; expected' }, { file: 'Util.cs', line: 3, column: 1, severity: 'warning', code: 'CS0168', message: 'Variable declared' }]);
    const trx = '<TestRun><Results><UnitTestResult testName="Adds" outcome="Failed"><Output><ErrorInfo><Message>Expected 3 but was 4</Message></ErrorInfo></Output></UnitTestResult></Results><ResultSummary><Counters total="5" executed="5" passed="4" failed="1" notExecuted="0" /></ResultSummary></TestRun>';
    expect(parseTrx(trx)).toEqual({ total: 5, passed: 4, failed: 1, skipped: 0, failures: [{ name: 'Adds', message: 'Expected 3 but was 4' }] });
  });
  it('Godot-Projekt lesen und Versionen prüfen (inkompatibel wird abgelehnt)', () => {
    const info = parseGodotProject('[application]\nconfig/name="Hüpfer"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.3", "Forward Plus")\n\n[autoload]\nGame="*res://game.gd"\n');
    expect(info).toMatchObject({ name: 'Hüpfer', engine: '4.3', mainScene: 'res://main.tscn', autoload: ['Game'] });
    expect(godotCompatibility('4.3', '4.4.1').ok).toBe(true);
    expect(godotCompatibility('4.5', '4.4.1').ok).toBe(false);
    expect(godotCompatibility('3.5', '4.4.1').ok).toBe(false);
  });
  it('Unity-Version und Prüfsummenlisten', () => {
    expect(parseUnityVersion('m_EditorVersion: 2022.3.20f1\nm_EditorVersionWithRevision: x')).toBe('2022.3.20f1');
    expect(checksumFor('abc123'.padEnd(64, '0') + '  ffmpeg-master-latest-linux64-gpl.tar.xz\n', 'ffmpeg-master-latest-linux64-gpl.tar.xz')).toBe('abc123'.padEnd(64, '0'));
    expect(checksumFor('deadbeef  other.zip', 'ffmpeg.tar.xz')).toBeNull();
  });
});

describe('Echte Ausführung', () => {
  it('PDF: erstellen, Infos, Text, zusammenführen, Seiten entnehmen, drehen – jede Ausgabe geprüft', async () => {
    expect((await call('pdf_tool', { action: 'create', output: 'a.pdf', text: 'Rechnung Nr. 17\nBetrag: 42 €\nÄpfel & Birnen' })).content).toContain('Geprüft');
    await call('pdf_tool', { action: 'create', output: 'b.pdf', text: Array.from({ length: 120 }, (_, i) => `Zeile ${i + 1}`).join('\n') });
    const info = await call('pdf_tool', { action: 'info', input: 'b.pdf' });
    expect(info.isError, info.content).toBeFalsy();
    expect(info.data).toMatchObject({ pages: 3, encrypted: false, textLayer: true });
    expect((await call('pdf_tool', { action: 'text', input: 'a.pdf' })).content).toContain('Betrag: 42');
    expect((await call('pdf_tool', { action: 'merge', inputs: ['a.pdf', 'b.pdf'], output: 'm.pdf' })).data).toMatchObject({ pages: 4 });
    expect((await call('pdf_tool', { action: 'extract', input: 'm.pdf', pages: '2-3', output: 'x.pdf' })).data).toMatchObject({ pages: 2 });
    expect((await call('pdf_tool', { action: 'rotate', input: 'x.pdf', pages: '1', degrees: 90, output: 'r.pdf' })).data).toMatchObject({ pages: 2 });
    expect((await call('pdf_tool', { action: 'extract', input: 'm.pdf', pages: '9', output: 'y.pdf' })).content).toContain('außerhalb');
    expect((await call('pdf_tool', { action: 'reorder', input: 'x.pdf', order: [2, 1], output: 'o.pdf' })).data).toMatchObject({ pages: 2 });
  }, 120_000);

  it('SQLite: Schema, lesende Abfrage mit Export, schreibende Abfrage in db_query abgelehnt, Änderung mit Sicherung, zerstörend nur bestätigt', async () => {
    await runProcess('python3', ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript("create table kunden(id integer primary key, name text); insert into kunden(name) values (\'Ada\'),(\'Linus\');"); c.commit()', path.join(ws, 'app.db')], { cwd: ws, timeoutMs: 20_000, keepEnv: true });
    const schema = await call('db_inspect', { database: 'app.db' });
    expect(schema.content).toContain('"kunden"');
    expect(schema.content).toContain('"rows": 2');
    const query = await call('db_query', { database: 'app.db', sql: 'SELECT name FROM kunden ORDER BY id', export: 'kunden.csv' });
    expect(query.content).toContain('Ada\nLinus');
    expect(await fs.readFile(path.join(ws, 'kunden.csv'), 'utf8')).toContain('name');
    expect((await call('db_query', { database: 'app.db', sql: 'DELETE FROM kunden' })).content).toContain('nur lesende');
    const change = await call('db_execute', { database: 'app.db', sql: "INSERT INTO kunden(name) VALUES ('Grace')" });
    expect(change.content).toMatch(/1 Zeile\(n\) geändert .*Sicherung vorher/);
    expect((await call('db_execute', { database: 'app.db', sql: 'DROP TABLE kunden' })).content).toContain('confirmDestructive');
    expect((await call('db_query', { database: 'app.db', sql: 'SELECT count(*) AS n FROM kunden' })).content).toContain('3');
    const backup = await call('db_execute', { action: 'backup', database: 'app.db', output: 'sicherung.db' });
    expect(backup.content).toContain('Integritätsprüfung: ok');
  }, 60_000);

  it('Postgres/MySQL nur über Secret-Namen; fehlendes Secret wird verständlich gemeldet, URL nie im Argument', async () => {
    expect((await call('db_query', { engine: 'postgres', connection: 'postgres://x:y@h/db', sql: 'SELECT 1' })).content).toContain('NAME eines Worker-Secrets');
    expect((await call('db_query', { engine: 'postgres', connection: 'DATABASE_URL', sql: 'SELECT 1' })).content).toContain('nicht vorhanden');
  });

  it('Unity ohne Editor: info und check funktionieren, Build sagt ehrlich, was fehlt', async () => {
    const dir = path.join(ws, 'unity');
    await fs.mkdir(path.join(dir, 'ProjectSettings'), { recursive: true }); await fs.mkdir(path.join(dir, 'Assets', 'Scripts'), { recursive: true }); await fs.mkdir(path.join(dir, 'Packages'), { recursive: true });
    await fs.writeFile(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 2022.3.20f1\n');
    await fs.writeFile(path.join(dir, 'Packages', 'manifest.json'), JSON.stringify({ dependencies: { 'com.unity.test-framework': '1.1.33' } }));
    await fs.writeFile(path.join(dir, 'Assets', 'Scripts', 'Player.cs'), 'public class Player {}');
    expect((await call('unity_project', { action: 'info', project: 'unity' })).content).toContain('Unity 2022.3.20f1 · 1 C#-Skripte');
    const check = await call('unity_project', { action: 'check', project: 'unity' });
    expect(check.content).toContain('Fehlende .meta-Dateien: 1');
    const build = await call('unity_project', { action: 'build', project: 'unity' });
    expect(build.isError).toBe(true);
    expect(build.content).toContain('kein Unity-Editor 2022.3.20f1');
  });

  it('Godot-Info ohne Engine und Abhängigkeitsübersicht ohne Installation', async () => {
    await fs.mkdir(path.join(ws, 'spiel'), { recursive: true });
    await fs.writeFile(path.join(ws, 'spiel', 'project.godot'), 'config/name="Spiel"\nconfig/features=PackedStringArray("4.4")\n');
    await fs.writeFile(path.join(ws, 'spiel', 'main.gd'), 'extends Node\n');
    expect((await call('godot_project', { action: 'info', project: 'spiel' })).content).toContain('Godot-Projekt „Spiel“ · Projekt-Version 4.4');
    const deps = await call('dependencies', { names: ['sqlite', 'pypdf', 'ffmpeg'] });
    expect(deps.content).toContain('- sqlite:');
    expect(deps.content).toMatch(/- pypdf: (\d|FEHLT)/);
  });
});
