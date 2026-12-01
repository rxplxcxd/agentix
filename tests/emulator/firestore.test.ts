/**
 * Firestore-Sicherheitsregeln und Runner-Persistenz gegen den echten Firestore-/Auth-Emulator.
 * Start: npm run test:emulator (oder laufende Emulatoren auf 127.0.0.1:8080/9099).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createRun } from '../../src/core/runs';
import type { Run } from '../../src/core/types';
import { Repo } from '../../runner/repo';
import { FirestoreRestStore } from '../../runner/store/firestoreRest';
import { API_KEY, AUTH_HOST, FS_HOST, PROJECT, fsGet, fsSet, resetEmulators, signUp } from '../helpers/emulator';

let alice: Awaited<ReturnType<typeof signUp>>;
let bob: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  await resetEmulators();
  alice = await signUp('alice@example.test');
  bob = await signUp('bob@example.test');
});

describe('Firestore-Regeln (v2)', () => {
  it('erlaubt Zugriff nur auf den eigenen Nutzerbereich', async () => {
    const own = await fsSet(`users/${alice.uid}/projects/p1`, { id: 'p1', name: 'Mein Projekt' }, alice.idToken);
    expect(own.status).toBe(200);
    expect((await fsGet(`users/${alice.uid}/projects/p1`, alice.idToken)).status).toBe(200);
    expect((await fsGet(`users/${alice.uid}/projects/p1`, bob.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/projects/p2`, { id: 'p2', name: 'fremd' }, bob.idToken)).status).toBe(403);
    expect((await fsGet(`users/${alice.uid}/projects/p1`, null)).status).toBe(403);
  });
  it('sperrt unbekannte Sammlungen und Pfade außerhalb von users/', async () => {
    expect((await fsSet(`users/${alice.uid}/geheim/x`, { a: 1 }, alice.idToken)).status).toBe(403);
    expect((await fsSet('public/x', { a: 1 }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/runs/r1/fremdsub/x`, { a: 1 }, alice.idToken)).status).toBe(403);
  });
  it('lehnt Klartext-Schlüssel und manipulierte Tresor-Dokumente ab', async () => {
    expect((await fsSet(`users/${alice.uid}/providers/openrouter`, { id: 'openrouter', apiKey: 'sk-or-123' }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/providers/openrouter`, { id: 'openrouter', secretName: 'OPENROUTER_API_KEY' }, alice.idToken)).status).toBe(200);
    expect((await fsSet(`users/${alice.uid}/vault/main`, { version: 1, kdf: 'PBKDF2-SHA256', iterations: 600000, salt: 's', iv: 'i', data: 'd', updatedAt: 'x', klartext: 'nein' }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/vault/main`, { version: 1, kdf: 'PBKDF2-SHA256', iterations: 600000, salt: 's', iv: 'i', data: 'd', updatedAt: 'x' }, alice.idToken)).status).toBe(200);
  });
  it('validiert Aufträge und Nachrichten', async () => {
    expect((await fsSet(`users/${alice.uid}/runs/bad`, { status: 'erfunden', prompt: 'x' }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/runs/good`, createRun({ id: 'good', title: 't', prompt: 'p' }) as unknown as Record<string, unknown>, alice.idToken)).status).toBe(200);
    expect((await fsSet(`users/${alice.uid}/chats/c1/messages/m1`, { role: 'hacker', text: 'x' }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/chats/c1/messages/m1`, { role: 'user', text: 'Hallo' }, alice.idToken)).status).toBe(200);
  });
  it('Integrationen: nur für den eigenen Nutzer, ohne Klartext-Geheimnisse; Übergabe-Datensätze als Run-Unterkollektion', async () => {
    const integration = { id: 'notion', catalogId: 'notion', enabled: true, status: 'needs-configuration', secretNames: { OAUTH_TOKENS: 'AGENTIX_SECRET_INT_NOTION_OAUTH_TOKENS' } };
    expect((await fsSet(`users/${alice.uid}/integrations/notion`, integration, alice.idToken)).status).toBe(200);
    expect((await fsGet(`users/${alice.uid}/integrations/notion`, bob.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/integrations/notion`, integration, bob.idToken)).status).toBe(403);
    for (const leak of [{ token: 'x' }, { secrets: { A: 'b' } }, { accessToken: 'x' }, { refreshToken: 'x' }, { apiKey: 'x' }]) expect((await fsSet(`users/${alice.uid}/integrations/leak`, { ...integration, id: 'leak', ...leak }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/integrations/bad`, { id: 'bad', enabled: 'ja' }, alice.idToken)).status).toBe(403);
    expect((await fsSet(`users/${alice.uid}/runs/good/handoffs/00000001`, { seq: 1, status: 'completed' }, alice.idToken)).status).toBe(200);
    expect((await fsGet(`users/${alice.uid}/runs/good/handoffs/00000001`, bob.idToken)).status).toBe(403);
  });
});

describe('Runner-Persistenz über die Firestore-REST-API (als Nutzer, Regeln aktiv)', () => {
  it('meldet sich per Refresh-Token an, schreibt atomar und vergibt Leases exklusiv per Transaktion', async () => {
    const store = new FirestoreRestStore({ apiKey: API_KEY, projectId: PROJECT, refreshToken: alice.refreshToken, firestoreEmulatorHost: FS_HOST, authEmulatorHost: AUTH_HOST });
    await store.token();
    expect(store.uid).toBe(alice.uid);
    const repo = new Repo(store, alice.uid);
    const run = createRun({ id: 'run_lease', title: 'Lease', prompt: 'x' });
    await store.commit([{ type: 'set', path: repo.path('runs', run.id), data: run as unknown as Record<string, unknown> }]);
    // Wie in Produktion: keine Server-Transaktionen (die echte Datenbank lehnt sie für Nutzer-Tokens ab).
    const seen: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { seen.push(`${String(input)} ${typeof init?.body === 'string' ? init.body : ''}`); return realFetch(input, init); }) as typeof fetch;
    // Zwei Worker versuchen gleichzeitig die Lease zu erhalten – genau einer gewinnt.
    const acquire = (workerId: string) => store.runTransaction(async (tx) => {
      const doc = await tx.get<Run>(repo.path('runs', run.id));
      if (doc!.data.lease && Date.parse(doc!.data.lease.expiresAt) > Date.now()) return false;
      tx.update(repo.path('runs', run.id), { lease: { workerId, expiresAt: new Date(Date.now() + 60_000).toISOString(), heartbeatAt: new Date().toISOString(), acquiredAt: new Date().toISOString() }, status: 'running' });
      return true;
    });
    const other = new FirestoreRestStore({ apiKey: API_KEY, projectId: PROJECT, refreshToken: alice.refreshToken, firestoreEmulatorHost: FS_HOST, authEmulatorHost: AUTH_HOST });
    const results = await Promise.all([acquire('w1'), other.runTransaction(async (tx) => {
      const doc = await tx.get<Run>(repo.path('runs', run.id));
      if (doc!.data.lease && Date.parse(doc!.data.lease.expiresAt) > Date.now()) return false;
      tx.update(repo.path('runs', run.id), { lease: { workerId: 'w2', expiresAt: new Date(Date.now() + 60_000).toISOString(), heartbeatAt: new Date().toISOString(), acquiredAt: new Date().toISOString() }, status: 'running' });
      return true;
    })]);
    globalThis.fetch = realFetch;
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(seen.some((line) => /beginTransaction|newTransaction|"transaction"/.test(line))).toBe(false);
    expect(seen.some((line) => line.includes(':commit') && line.includes('currentDocument'))).toBe(true);
    const stored = (await repo.run(run.id))!.data;
    expect(['w1', 'w2']).toContain(stored.lease!.workerId);
    // Feldpfade, Inkremente und exklusives Journal
    await repo.updateRun(run.id, { 'control.pauseRequested': true }, { 'stats.events': 3 });
    expect((await repo.run(run.id))!.data.control.pauseRequested).toBe(true);
    expect((await repo.run(run.id))!.data.stats.events).toBe(3);
    const entry = { opKey: 'op1', runId: run.id, tool: 'git_push', args: {}, status: 'started' as const, result: null, startedAt: new Date().toISOString(), finishedAt: null, workerId: 'w1' };
    expect(await repo.journalStart(entry)).toBe(true);
    expect(await repo.journalStart(entry)).toBe(false);
    await repo.ledger().record({ providerId: 'github-models', model: 'openai/gpt-4.1-mini', at: new Date().toISOString(), requests: 1, failed: 0, rateLimited: 0, inputTokens: 10, outputTokens: 5, cachedTokens: 0, reasoningTokens: 0, live: null, blockedUntil: null });
    await repo.ledger().record({ providerId: 'github-models', model: 'openai/gpt-4.1-mini', at: new Date().toISOString(), requests: 1, failed: 0, rateLimited: 0, inputTokens: 10, outputTokens: 5, cachedTokens: 0, reasoningTokens: 0, live: null, blockedUntil: null });
    const day = new Date().toISOString().slice(0, 10);
    const rows = await repo.ledger().read('github-models', 'openai/gpt-4.1-mini', [day]);
    expect(rows[0].requests).toBe(2);
    expect(Object.values(rows[0].hourly).reduce((a, b) => a + b, 0)).toBe(2);
    // Fremde Daten bleiben für diesen Worker unsichtbar
    const bobRepo = new Repo(store, bob.uid);
    await expect(bobRepo.run('irgendwas')).rejects.toThrow(/403|PERMISSION/);
  });
});
