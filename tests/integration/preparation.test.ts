/**
 * Tool-Calling-Engpass mit echtem Runner-Prozess: Nur ein Modell OHNE Werkzeuge ist verfügbar → Agentix liest die
 * Dateien selbst, lässt das schwache Modell nach festem Vertrag vorbereiten, speichert das Ergebnis als ungeprüft und
 * pausiert mit klarer Begründung. Später übernimmt ein Modell MIT Werkzeugen und bekommt die Vorbereitung zur Prüfung.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run, TaskNode } from '../../src/core/types';
import { buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel } from '../helpers/scriptedModel';
import { bottleneckReport, checkContract, classifyTask, preparationCandidates, preparedContext, type PreparableTask } from '../../runner/preparation';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

const task = (over: Partial<PreparableTask>): PreparableTask => ({ id: 't1', runId: 'r', parentId: 'root', order: 1, title: 'Analyse', description: '', priority: 3, dependsOn: [], status: 'pending', requiredTools: [], requiredCapabilities: [], inputs: {}, validation: [], agentId: null, tools: [], result: null, error: null, log: [], startedAt: null, endedAt: null, createdAt: '', updatedAt: '', ...over });
const GOOD = '## Ergebnis\nDie Funktion add in src/math.js rechnet a - b statt a + b. Änderung: Operator in Zeile 2 ersetzen.\n## Offene Punkte\nkeine\n## Sicherheit\nhoch – Datei vollständig gelesen.';

describe('Vorbereitung ohne Werkzeuge – deterministische Teile', () => {
  it('ordnet Aufgaben nach Werkzeugen bzw. Verben ein', () => {
    expect(classifyTask(task({ requiredTools: ['read_file', 'search_files'] }))).toBe('read-only');
    expect(classifyTask(task({ requiredTools: ['read_file', 'edit_file'] }))).toBe('execute');
    expect(classifyTask(task({ title: 'Architektur dokumentieren und Risiken bewerten' }))).toBe('read-only');
    expect(classifyTask(task({ title: 'Fehler beheben und Tests ausführen' }))).toBe('execute');
  });

  it('wählt nur bereite, noch nicht vorbereitete Aufgaben (Abhängigkeiten erfüllt oder vorbereitet)', () => {
    const list = [task({ id: 'a' }), task({ id: 'b', dependsOn: ['a'] }), task({ id: 'c', dependsOn: ['x-offen'] }), task({ id: 'x-offen', status: 'running' }), task({ id: 'd', prepared: { by: 'm', at: '', file: '', kind: 'analysis', summary: '', validated: true, reviewed: false } })];
    expect(preparationCandidates(list, 'root').map((item) => item.id)).toEqual(['a']);
    const afterA = list.map((item) => (item.id === 'a' ? { ...item, prepared: list[4].prepared } : item));
    expect(preparationCandidates(afterA, 'root').map((item) => item.id)).toEqual(['b']);
  });

  it('prüft den Ausgabevertrag ohne Modell und erkennt behauptete Ausführung', () => {
    expect(checkContract(GOOD).ok).toBe(true);
    expect(checkContract('Alles erledigt.').problems).toEqual(expect.arrayContaining(['Abschnitt „Ergebnis“ fehlt oder ist zu kurz.', 'Abschnitt „Offene Punkte“ fehlt.']));
    expect(checkContract(`${GOOD}\nIch habe die Datei gespeichert.`).problems).toContain('Behauptet Ausführung ohne Werkzeuge.');
  });

  it('Bericht nennt fehlende Fähigkeit, wartende Aufgaben und Zeitpunkt; Kontext fordert Prüfung', () => {
    const list = [task({ id: 'a', title: 'Fehler beheben' }), task({ id: 'b', title: 'Doku lesen', prepared: { by: 'weak', at: '', file: '.agentix/prepared/b.md', kind: 'analysis', summary: 'Befund X', validated: true, reviewed: false } })];
    const report = bottleneckReport(list, 'root', { missing: 'ein Modell mit Tool Calling', resumeAt: '2026-12-03T08:00:00Z', preparedNow: 1 });
    expect(report).toMatch(/^Derzeit sind keine weiteren Aufgaben ausführbar\. Die verbleibenden Aufgaben benötigen Werkzeuge oder Modellfähigkeiten, die aktuell nicht verfügbar sind\./);
    expect(report).toContain('Fehlt: ein Modell mit Tool Calling.');
    expect(report).toContain('„Fehler beheben“');
    expect(report).toContain('03.12., 09:00');
    expect(preparedContext(list)).toContain('ungeprüft – vor Übernahme prüfen');
    expect(preparedContext(list)).toContain('.agentix/prepared/b.md');
  });
});

describe('Vorbereitung ohne Werkzeuge – echter Worker', () => {
  it('nur Modell ohne Tool Calling: vorbereiten, ungeprüft speichern, begründet pausieren; danach übernimmt ein Modell mit Werkzeugen', async () => {
    const env = await makeEnv('prep'); cleanups.push(env.cleanup);
    await fs.mkdir(path.join(env.workspace, 'src'), { recursive: true });
    await fs.writeFile(path.join(env.workspace, 'src/math.js'), 'export function add(a, b) {\n  return a - b;\n}\n');
    await fs.writeFile(path.join(env.workspace, 'README.md'), '# Rechner\n');
    const seen: { weakSystem: string; toolContext: boolean } = { weakSystem: '', toolContext: false };
    const server = await startScriptedModel((messages, meta) => {
      if (meta.model === 'weak') { seen.weakSystem = meta.system; const user = String(messages.at(-1)?.content ?? ''); return { text: user.includes('return a - b') ? GOOD : '## Ergebnis\nzu kurz' }; }
      const all = messages.map((message) => String(message.content ?? '')).join('\n');
      if (all.includes('Vorbereitete Arbeit eines Modells OHNE Werkzeuge')) seen.toolContext = true;
      return { text: 'Vorbereitung geprüft: Der Befund stimmt. Fertig.' };
    }, { models: ['weak', 'strong'] });
    cleanups.push(server.close);
    const provider = { id: 'p1', templateId: 'custom', label: 'p1', baseUrl: server.url, freeConfirmed: true, secretName: 'CUSTOM_P1_API_KEY' };
    const run = await seed(env.repo, { providers: [provider], models: [testModel('p1', 'weak', { capabilities: ['chat'], qualityTier: 2 })], run: { title: 'Rechenfehler', prompt: 'Finde den Fehler in der Funktion add in src/math.js und behebe ihn.' } });
    const first = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_P1_API_KEY: 'x' });
    expect(first.code, first.output).toBe(0);
    const paused = (await env.repo.run(run.id))!.data as Run;
    expect(paused.status).toBe('waiting');
    expect(paused.waitingReason).toContain('Derzeit sind keine weiteren Aufgaben ausführbar');
    expect(paused.waitingReason).toContain('1 Aufgabe wurde mit einem Modell ohne Werkzeuge vorbereitet (ungeprüft)');
    // Agentix hat die Datei selbst gelesen und dem schwachen Modell den Vertrag gegeben
    expect(seen.weakSystem).toContain('Du arbeitest OHNE Werkzeuge');
    expect(server.requests.filter((request) => request.model === 'weak').every((request) => request.tools.length === 0)).toBe(true);
    const tasks = (await env.repo.tasks(run.id)) as TaskNode[];
    const root = tasks.find((item) => item.parentId === null)!;
    expect(root.prepared?.reviewed).toBe(false);
    expect(root.status).not.toBe('completed'); // nie als erledigt gewertet
    const file = await fs.readFile(path.join(env.workspace, root.prepared!.file), 'utf8');
    expect(file).toContain('Vorbereitet (ungeprüft)');
    expect(file).toContain('a - b statt a + b'); // Antwort nur möglich, weil Agentix src/math.js selbst gelesen und mitgegeben hat
    expect(file).toContain('src/math.js');
    // Ein Modell mit Werkzeugen wird verfügbar → Fortsetzung bekommt die Vorbereitung zur Prüfung
    await env.repo.store.commit([{ type: 'set', path: env.repo.path('models', 'p1__strong'), data: testModel('p1', 'strong', { qualityTier: 4 }) }]);
    await env.repo.store.commit([{ type: 'update', path: env.repo.path('runs', run.id), data: { status: 'ready', nextWakeAt: null } }]);
    const second = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_P1_API_KEY: 'x' });
    expect(second.code, second.output).toBe(0);
    expect(seen.toolContext).toBe(true);
    expect(server.requests.filter((request) => request.model === 'strong').length).toBeGreaterThan(0);
  }, 120_000);
});
