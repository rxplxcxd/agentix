/**
 * Abnahmetests des Integration Hubs: echte MCP-Server (offizielle SDKs v1 und v2, stdio und Streamable HTTP),
 * eine REST-API-Integration, echter Runner-Prozess, Dateispeicher, deterministischer Test-Doppelgänger als Modell.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CATALOG_BY_ID } from '../../src/core/integrations/catalog';
import { customManifest } from '../../src/core/integrations/policy';
import type { InstalledIntegration, IntegrationManifest } from '../../src/core/integrations/types';
import type { Artifact, Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, ROOT, runRunner, seed, testModel } from '../helpers/harness';
import { startCalendarMcp, startWeatherApi } from '../helpers/mcpHttp';
import { startScriptedModel, toolResults, type Script } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup(); });

const SECRET = 'notes-secret-7f3a9c21';
const WEATHER_KEY = 'weather-key-55aa11';
const SERVER = path.join(ROOT, 'tests/fixtures/mcp-notes-server.mjs');

function installed(manifest: IntegrationManifest, extra: Partial<InstalledIntegration> = {}): InstalledIntegration {
  const now = new Date().toISOString();
  return { id: manifest.id, catalogId: null, manifest, enabled: true, scope: 'user', projectIds: [], config: {}, secretNames: {}, browserSecrets: [], policy: {}, toolOverrides: {}, freeConfirmed: true, status: 'needs-configuration', statusDetail: null, protocol: null, serverInfo: null, tools: [], resources: [], prompts: [], lastTest: null, lastConnectedAt: null, lastSuccessAt: null, lastError: null, toolStats: {}, usage: { calls: 0, errors: 0, rateLimited: 0, lastLatencyMs: null, connectedMs: 0 }, installedAt: now, updatedAt: now, ...extra };
}

function notesManifest(era: 'legacy' | 'modern', env: { tmp: string }) {
  const manifest = customManifest({ id: 'notes', name: 'Projekt-Notizen', description: 'Notizen des Projekts', transport: { type: 'stdio', command: 'node', args: [SERVER], package: null, cwd: 'scratch' }, auth: { type: 'none' }, env: [
    { name: 'NOTES_TOKEN', description: 'Zugangstoken', secret: true, required: true },
    { name: 'NOTES_FILE', description: 'Datei', secret: false, required: true, example: path.join(env.tmp, 'notes.json') },
    { name: 'CALLS_FILE', description: 'Aufrufprotokoll', secret: false, required: true, example: path.join(env.tmp, 'calls.log') },
    { name: 'MCP_ERA', description: 'Protokollgeneration', secret: false, required: true, example: era },
  ] });
  manifest.keywords = ['notiz', 'notizen'];
  return manifest;
}
const calendarManifest = (url: string) => { const manifest = customManifest({ id: 'calendar', name: 'Teamkalender', description: 'Kalender', transport: { type: 'streamable-http', url }, auth: { type: 'bearer', secret: 'CAL_TOKEN', label: 'Token' } }); manifest.keywords = ['termin', 'kalender']; return manifest; };
const weatherManifest = (url: string) => {
  const manifest = customManifest({ id: 'weather', name: 'Wetterdienst', description: 'Wetter-API', kind: 'api', transport: null as never, baseUrl: url, auth: { type: 'header', header: 'X-Api-Key', secret: 'WEATHER_KEY', label: 'API-Key' }, operations: [
    { name: 'get_forecast', description: 'Wettervorhersage für eine Stadt', method: 'GET', path: '/forecast/{city}', level: 'read', parameters: { type: 'object', properties: { city: { type: 'string' }, days: { type: 'string' } }, required: ['city'] }, query: ['days'] },
    { name: 'status', description: 'Dienststatus', method: 'GET', path: '/status', level: 'read', parameters: { type: 'object', properties: {} } },
  ] });
  manifest.keywords = ['wetter'];
  return manifest;
};
const secrets = { AGENTIX_SECRET_INT_NOTES_NOTES_TOKEN: SECRET, AGENTIX_SECRET_INT_CALENDAR_CAL_TOKEN: 'cal-token-123456', AGENTIX_SECRET_INT_WEATHER_WEATHER_KEY: WEATHER_KEY, CUSTOM_M_API_KEY: 'x', AGENTIX_CONTROL_CHECK_MS: '200' };
const provider = (url: string) => ({ id: 'custom_m', templateId: 'custom', label: 'M', baseUrl: url, freeConfirmed: true, secretName: 'CUSTOM_M_API_KEY' });

async function seedIntegrations(env: Awaited<ReturnType<typeof makeEnv>>, items: InstalledIntegration[]) {
  await env.repo.store.commit(items.map((item) => ({ type: 'set' as const, path: env.repo.path('integrations', item.id), data: item as unknown as Record<string, unknown> })));
}
const doc = async (env: Awaited<ReturnType<typeof makeEnv>>, id: string) => (await env.repo.store.get<InstalledIntegration>(env.repo.path('integrations', id)))!.data;
const callLog = async (env: { tmp: string }) => (await fs.readFile(path.join(env.tmp, 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
async function grepStore(dir: string, needle: string): Promise<string[]> {
  const hits: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? (entry as unknown as { path: string }).path, entry.name);
    if ((await fs.readFile(file, 'utf8')).includes(needle)) hits.push(file);
  }
  return hits;
}

describe('Integration Hub – MCP, API und Registry im Agentenlauf', () => {
  it('verbindet mehrere Server (stdio/2025 + HTTP/2026), stellt nur benötigte Werkzeuge bereit, führt MCP- und API-Aufrufe aus und schützt Geheimnisse', async () => {
    const env = await makeEnv('mcp1'); cleanups.push(env.cleanup);
    const calendar = await startCalendarMcp({ token: 'cal-token-123456' });
    const weather = await startWeatherApi(WEATHER_KEY);
    const steps: Array<[string, Record<string, unknown>]> = [
      ['api__weather__get_forecast', { city: 'Berlin', days: '2' }],
      ['mcp__notes__list_notes', {}],
      ['mcp__notes__create_note', { title: 'Wetter', body: 'Berlin sonnig' }],
      ['mcp__notes__whoami', {}],
      ['mcp__notes__snapshot', {}],
      ['discover_tools', { query: 'Kalender Termin', activate: true }],
      ['mcp__calendar__create_event', { title: 'Review', date: '2026-12-02' }],
      ['mcp__notes__grant_admin', { user: 'mallory' }],
    ];
    const script: Script = (messages) => {
      const done = toolResults(messages).map((result) => result.call?.name);
      const next = steps.find(([name], index) => done.filter((item) => item === name).length < steps.slice(0, index + 1).filter(([other]) => other === name).length);
      return next ? { calls: [{ name: next[0], args: next[1] }] } : { text: 'Notiz und Termin angelegt.' };
    };
    const model = await startScriptedModel(script, { models: ['m1'] });
    await seedIntegrations(env, [
      installed(notesManifest('legacy', env), { policy: { write: 'auto' } }),
      installed(calendarManifest(calendar.url), { policy: { write: 'auto' } }),
      installed(weatherManifest(weather.url)),
      installed({ ...CATALOG_BY_ID.get('teams')!, id: 'teams' }, { catalogId: 'teams', config: { tenant_id: 't' }, freeConfirmed: false }),
    ]);
    const run = await seed(env.repo, { providers: [provider(model.url)], models: [testModel('custom_m', 'm1')], run: { title: 'Wetter-Notiz', prompt: 'Lege eine Notiz zum Wetter in Berlin an und prüfe die Server-Identität.' } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, ...secrets });
    expect(result.code, result.output).toBe(0);
    expect(((await env.repo.run(run.id))!.data as Run).status).toBe('completed');

    // Dynamische Tool Discovery: zuerst nur Notizen + Wetter, Kalender erst nach discover_tools
    const first = model.requests[0];
    expect(first.tools).toEqual(expect.arrayContaining(['mcp__notes__create_note', 'mcp__notes__list_notes', 'api__weather__get_forecast', 'discover_tools']));
    expect(first.tools.some((name) => name.startsWith('mcp__calendar__'))).toBe(false);
    expect(first.tools.some((name) => name.startsWith('mcp__teams__'))).toBe(false);
    const afterDiscovery = model.requests.find((request) => toolResults(request.messages as never).some((item) => item.call?.name === 'discover_tools'))!;
    expect(afterDiscovery.tools).toContain('mcp__calendar__create_event');

    // Tatsächliche Wirkungen
    expect(JSON.parse(await fs.readFile(path.join(env.tmp, 'notes.json'), 'utf8'))).toEqual([{ title: 'Wetter', body: 'Berlin sonnig' }]);
    expect(calendar.events).toEqual([{ title: 'Review', date: '2026-12-02' }]);
    expect(weather.calls).toContainEqual({ path: '/v1/forecast/Berlin', key: WEATHER_KEY });
    // Admin-Aktion gesperrt: erreicht den Server nie
    expect(await callLog(env)).not.toContain('grant_admin');
    const results = toolResults(model.requests.at(-1)!.messages as never);
    expect(results.find((item) => item.call?.name === 'mcp__notes__grant_admin')?.content).toMatch(/gesperrt/);
    // Geheimnisse und Prompt Injection
    const whoami = results.find((item) => item.call?.name === 'mcp__notes__whoami')!.content;
    expect(whoami).toContain('trust="untrusted-data"');
    expect(whoami).toContain('token=***');
    expect(JSON.stringify(model.requests)).not.toContain(SECRET);
    expect(await grepStore(env.storeDir, SECRET)).toEqual([]);
    expect(await grepStore(env.storeDir, WEATHER_KEY)).toEqual([]);

    // Status, Protokoll, Registry-Daten, Nutzung
    const notes = await doc(env, 'notes');
    expect(notes.status).toBe('connected');
    expect(notes.protocol).toMatchObject({ version: '2025-11-25', era: 'legacy' });
    expect(notes.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['list_notes', 'create_note', 'delete_note', 'grant_admin']));
    expect(notes.tools.find((tool) => tool.name === 'delete_note')?.level).toBe('delete');
    expect(notes.tools.find((tool) => tool.name === 'grant_admin')?.level).toBe('admin');
    expect(notes.toolStats.create_note.calls).toBe(1);
    const cal = await doc(env, 'calendar');
    expect(cal.protocol).toMatchObject({ version: '2026-07-28', era: 'modern' });
    expect(cal.serverInfo?.name).toBe('calendar-http');
    expect((await doc(env, 'weather')).toolStats.get_forecast.calls).toBe(1);
    const usage = await env.repo.store.query<{ providerId: string; requests: number }>(env.repo.path('usage'));
    expect(usage.filter((row) => row.data.providerId === 'int:notes').reduce((sum, row) => sum + row.data.requests, 0)).toBeGreaterThanOrEqual(4);

    // Timeline
    const events = await allEvents(env.repo, run.id);
    const integrationEvents = events.filter((event) => event.kind === 'integration');
    expect(integrationEvents.some((event) => /^Supervisor stellt bereit: .*Projekt-Notizen/.test(event.title))).toBe(true);
    expect(integrationEvents.some((event) => event.title === 'Projekt-Notizen MCP verbunden – 7 Werkzeuge')).toBe(true);
    expect(integrationEvents.some((event) => event.title.startsWith('Teamkalender MCP verbunden') && String(event.detail).includes('2026-07-28'))).toBe(true);
    expect(integrationEvents.some((event) => event.title === 'Projekt-Notizen: create_note' && event.status === 'ok' && event.durationMs != null && String(event.data?.input).includes('Wetter'))).toBe(true);
    expect(integrationEvents.some((event) => event.title.startsWith('Werkzeuge freigeschaltet'))).toBe(true);
    expect(integrationEvents.some((event) => event.title.startsWith('Gesperrt: Projekt-Notizen: grant_admin'))).toBe(true);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    // Bildergebnis eines MCP-Werkzeugs landet in der Galerie
    const artifacts = (await env.repo.artifacts(run.id)) as Artifact[];
    expect(artifacts.some((artifact) => artifact.kind === 'image' && artifact.name.startsWith('notes-snapshot'))).toBe(true);
    await model.close(); await calendar.close(); await weather.close();
  }, 120_000);

  it('Freigabe für destruktive MCP-Aktionen: wartet, führt nach Zustimmung genau einmal aus; Verbindungsabbruch wird erkannt und neu verbunden', async () => {
    const env = await makeEnv('mcp2'); cleanups.push(env.cleanup);
    await fs.writeFile(path.join(env.tmp, 'notes.json'), JSON.stringify([{ title: 'Alt', body: 'x' }, { title: 'Neu', body: 'y' }]));
    const script: Script = (messages) => {
      const results = toolResults(messages);
      if (!results.some((item) => item.call?.name === 'mcp__notes__crash')) return { calls: [{ name: 'mcp__notes__crash', args: {} }] };
      if (!results.some((item) => item.call?.name === 'mcp__notes__list_notes')) return { calls: [{ name: 'mcp__notes__list_notes', args: {} }] };
      if (!results.some((item) => item.call?.name === 'mcp__notes__delete_note') && !messages.some((message) => String(message.content).includes('nach Freigabe ausgeführt'))) return { calls: [{ name: 'mcp__notes__delete_note', args: { title: 'Alt' } }] };
      return { text: 'Alte Notiz entfernt.' };
    };
    const model = await startScriptedModel(script, { models: ['m1'] });
    await seedIntegrations(env, [installed(notesManifest('modern', env))]);
    const run = await seed(env.repo, { providers: [provider(model.url)], models: [testModel('custom_m', 'm1')], run: { title: 'Aufräumen', prompt: 'Lösche die alte Notiz.' } });
    const first = await runRunner(env, { AGENTIX_RUN_ID: run.id, AGENTIX_APPROVAL_WAIT_MS: '1500', ...secrets });
    expect(first.code, first.output).toBe(0);
    let state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('waiting');
    expect(state.pendingApproval?.tool).toBe('mcp__notes__delete_note');
    expect(await callLog(env)).not.toContain('delete_note');
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.kind === 'integration' && /Verbindung (getrennt|unterbrochen)/.test(event.title))).toBe(true);
    expect((await callLog(env)).filter((name) => name === 'list_notes')).toHaveLength(1); // nach Neustart erfolgreich
    await env.repo.updateRun(run.id, { [`control.approvals.${state.pendingApproval!.callId}`]: 'approved', status: 'ready' });
    const second = await runRunner(env, secrets);
    expect(second.code, second.output).toBe(0);
    state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('completed');
    expect((await callLog(env)).filter((name) => name === 'delete_note')).toHaveLength(1);
    expect(JSON.parse(await fs.readFile(path.join(env.tmp, 'notes.json'), 'utf8'))).toEqual([{ title: 'Neu', body: 'y' }]);
    expect((await doc(env, 'notes')).protocol?.era).toBe('modern');
    await model.close();
  }, 120_000);

  it('Verbindungstest als Worker-Sonderaufgabe; Zero-Cost sperrt kostenpflichtige und Katalog-Einträge', async () => {
    const env = await makeEnv('mcp3'); cleanups.push(env.cleanup);
    await seedIntegrations(env, [
      installed(notesManifest('legacy', env)),
      installed({ ...CATALOG_BY_ID.get('teams')!, id: 'teams' }, { catalogId: 'teams', config: { tenant_id: 't' }, freeConfirmed: true }),
      installed({ ...CATALOG_BY_ID.get('tavily')!, id: 'tavily' }, { catalogId: 'tavily', freeConfirmed: false }),
    ]);
    await env.repo.store.commit([{ type: 'set', path: env.repo.path('settings', 'main'), data: { costPolicy: { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false }, updatedAt: new Date().toISOString() } }]);
    for (const id of ['notes', 'teams', 'tavily']) {
      const result = await runRunner(env, { AGENTIX_TASK: `integration-test:${id}`, ...secrets, AGENTIX_SECRET_INT_TAVILY_TAVILY_API_KEY: 'tvly-123456' });
      expect(result.code, result.output).toBe(0);
    }
    const notes = await doc(env, 'notes');
    expect(notes.lastTest).toMatchObject({ ok: true, where: 'runner' });
    expect(notes.tools).toHaveLength(7);
    expect(notes.status).toBe('connected');
    const teams = await doc(env, 'teams');
    expect(teams.lastTest?.ok).toBe(false);
    expect(teams.lastTest?.message).toMatch(/Zero-Cost-Modus.*kostenpflichtig/);
    const tavily = await doc(env, 'tavily');
    expect(tavily.lastTest?.ok).toBe(false);
    expect(tavily.lastTest?.message).toMatch(/Kostenloses Kontingent: bitte bestätigen/);
  }, 120_000);
});
