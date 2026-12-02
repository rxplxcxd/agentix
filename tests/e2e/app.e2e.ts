/**
 * Browser-End-to-End-Test der kompletten Anwendung (iPhone-Viewport, Chromium-Engine).
 *
 * Echt: Web-App-Build, Firebase Auth + Firestore (Emulator mit Regeln), Tresor-Kryptografie, Sealed-Box-Secrets,
 *       Runner-Bundle als eigener Prozess, alle Werkzeuge, Git, Checkpoints, Recovery, Live-Listener der UI.
 * Test-Doppelgänger (klar gekennzeichnet): GitHub-REST-API (page.route) und das Sprachmodell (scriptedModel),
 *       weil in dieser Testumgebung weder ein GitHub-Token des Nutzers noch Internetzugang zu Modellanbietern besteht.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_KEY, AUTH_HOST, FS_HOST, PROJECT, adminGet, adminQuery, adminSet, resetEmulators } from '../helpers/emulator';
import { ROOT, RUNNER } from '../helpers/harness';
import { mainScript, startScriptedModel } from '../helpers/scriptedModel';
import { startCalendarMcp } from '../helpers/mcpHttp';

const require = createRequire(import.meta.url);
// CJS-Variante: das ESM-Paket von libsodium-wrappers 0.7.x ist fehlerhaft gebündelt.
const sodium = require('libsodium-wrappers') as typeof import('libsodium-wrappers');
// Playwright ist global vorinstalliert und wird zur Laufzeit geladen (keine Typen im Projekt).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { chromium, devices } = require('playwright') as any;
const SHOTS = path.join(ROOT, 'test-results', 'e2e');
const PORT = 4174;
const BASE = `http://127.0.0.1:${PORT}/`;

let tmp: string; let preview: ChildProcess; let model: Awaited<ReturnType<typeof startScriptedModel>>;
let browser: any; let page: any; // eslint-disable-line @typescript-eslint/no-explicit-any
const errors: string[] = [];
const github = { files: new Map<string, Buffer>(), secrets: new Map<string, string>(), dispatches: [] as Array<Record<string, string>>, runs: [] as Array<{ id: number; status: string; conclusion: string | null; created_at: string; html_url: string; event: string; run_started_at: string }>, breakWorker: false, conversions: 0, created: [] as Array<Record<string, unknown>> };
const runners: ChildProcess[] = [];
let keypair: { publicKey: Uint8Array; privateKey: Uint8Array };
let cloneCount = 0;

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const step = (title: string) => page.locator('.step').filter({ has: page.locator('.step-head', { hasText: title }) });
async function openStep(title: string) { const el = step(title); if ((await el.locator('.step-head').getAttribute('aria-expanded')) !== 'true') await el.locator('.step-head').click(); return el; }
const shot = (name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
async function until<T>(fn: () => Promise<T | null | undefined | false>, ms: number, label: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const value = await fn(); if (value) return value; if (Date.now() > end) throw new Error(`Zeitüberschreitung: ${label}`); await new Promise((r) => setTimeout(r, 250)); }
}

async function currentUid(): Promise<string> {
  const accounts = await (await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: '{}' })).json();
  return accounts.userInfo?.find((info: { email: string }) => info.email === 'nutzer@example.test')?.localId as string;
}

/** Startet den Runner so, wie es der GitHub-Actions-Workflow täte – mit den Secrets, die die Web-App hochgeladen hat. */
function startWorker(inputs: Record<string, string>) {
  cloneCount += 1;
  const workspace = path.join(tmp, `ws${cloneCount}`);
  git(tmp, 'clone', '-q', path.join(tmp, 'origin.git'), workspace);
  const env: Record<string, string> = {
    PATH: process.env.PATH!, HOME: process.env.HOME!, GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'testuser/agentix-workspace', GITHUB_RUN_ID: String(100 + cloneCount), GITHUB_REF_NAME: 'main', GITHUB_SERVER_URL: 'https://github.com',
    AGENTIX_FIREBASE_API_KEY: github.secrets.get('AGENTIX_FIREBASE_API_KEY')!, AGENTIX_FIREBASE_PROJECT_ID: github.secrets.get('AGENTIX_FIREBASE_PROJECT_ID')!, AGENTIX_REFRESH_TOKEN: github.secrets.get('AGENTIX_REFRESH_TOKEN')!,
    AGENTIX_RUN_ID: inputs.run_id ?? '', AGENTIX_CHAIN: inputs.chain ?? '0', FIRESTORE_EMULATOR_HOST: FS_HOST, FIREBASE_AUTH_EMULATOR_HOST: AUTH_HOST,
    AGENTIX_WORKSPACE: workspace, AGENTIX_CACHE_DIR: path.join(tmp, 'cache'), AGENTIX_ALLOW_TEST_PROVIDER: '1', AGENTIX_LOCAL_REMOTE: '1', AGENTIX_LEASE_MS: '4000', AGENTIX_HEARTBEAT_MS: '1000', AGENTIX_EVENT_INTERVAL_MS: '400',
  };
  for (const [name, value] of github.secrets) if (name.startsWith('CUSTOM_')) env[name] = value;
  if (github.breakWorker) env.AGENTIX_REFRESH_TOKEN = 'abgelaufen'; // simuliert einen Worker, der beim Start scheitert
  const ghRun = { id: 9000 + cloneCount, status: 'in_progress', conclusion: null as string | null, created_at: new Date().toISOString(), run_started_at: new Date().toISOString(), html_url: `https://github.com/testuser/agentix-workspace/actions/runs/${9000 + cloneCount}`, event: 'workflow_dispatch' };
  github.runs.unshift(ghRun);
  const child = spawn(process.execPath, [RUNNER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('exit', (code) => { ghRun.status = 'completed'; ghRun.conclusion = code === 0 ? 'success' : 'failure'; });
  child.stderr!.on('data', (chunk) => process.stdout.write(`[worker${cloneCount}:err] ${chunk}`));
  if (process.env.AGENTIX_TEST_VERBOSE) child.stdout!.on('data', (chunk) => process.stdout.write(`[worker${cloneCount}] ${chunk}`));
  runners.push(child);
  return child;
}

beforeAll(async () => {
  await sodium.ready;
  keypair = sodium.crypto_box_keypair();
  await fs.mkdir(SHOTS, { recursive: true });
  await resetEmulators();
  execFileSync(process.execPath, ['scripts/build-runner.mjs'], { cwd: ROOT });
  execFileSync('npx', ['vite', 'build', '--outDir', 'dist-e2e', '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, env: { ...process.env, VITE_USE_EMULATORS: '1', VITE_FIREBASE_API_KEY: API_KEY, VITE_FIREBASE_PROJECT_ID: PROJECT, VITE_FIREBASE_AUTH_DOMAIN: 'localhost', VITE_FIREBASE_APP_ID: '1:1:web:e2e' } });
  preview = spawn('npx', ['vite', 'preview', '--outDir', 'dist-e2e', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  await until(async () => (await fetch(BASE).catch(() => null))?.ok, 30_000, 'Vorschau-Server');
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentix-e2e-'));
  git(tmp, 'init', '-q', '--bare', '-b', 'main', 'origin.git'); git(tmp, 'clone', '-q', 'origin.git', 'seed');
  await fs.writeFile(path.join(tmp, 'seed', 'README.md'), '# agentix-workspace\n'); git(path.join(tmp, 'seed'), 'add', '.'); git(path.join(tmp, 'seed'), 'commit', '-q', '-m', 'init'); git(path.join(tmp, 'seed'), 'push', '-q', 'origin', 'main');
  model = await startScriptedModel(mainScript, { delayMs: 150 });
  // Simuliertes Mikrofon (Sinuston) für den Diktat-Test; Berechtigungsdialoge werden automatisch bestätigt.
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const context = await browser.newContext({ ...devices['iPhone 15 Pro'], deviceScaleFactor: 2, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  page = await context.newPage();
  page.on('pageerror', (error: Error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message: { type(): string; text(): string }) => { if (message.type() === 'error' && !/ERR_TUNNEL|Failed to load resource|ERR_NAME_NOT_RESOLVED/.test(message.text())) errors.push(message.text()); });

  // ── Test-Doppelgänger: GitHub-REST-API ──
  await page.context().route('https://api.github.com/**', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const request = route.request(); const url = new URL(request.url()); const method = request.method();
    const json = (status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: body === null ? '' : JSON.stringify(body) });
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    const p = url.pathname;
    if (p === '/user') return json(200, { login: 'testuser', id: 1, name: 'Test', avatar_url: '' });
    // GitHub-App-Manifest: einmaliger Code → App-Daten (privater Schlüssel nur in dieser Antwort)
    if (p === '/app-manifests/einmal-code/conversions' && method === 'POST') { github.conversions = (github.conversions ?? 0) + 1; return json(201, { id: 4242, slug: 'agentix-testuser', name: 'Agentix testuser', owner: { login: 'testuser' }, html_url: 'https://github.com/apps/agentix-testuser', pem: '-----BEGIN RSA PRIVATE KEY-----\nE2E\n-----END RSA PRIVATE KEY-----', client_secret: 'nicht-gebraucht', webhook_secret: null }); }
    if (p === '/user/repos' && method === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}');
      if (github.created.some((repo) => repo.name === body.name)) return json(422, { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] });
      github.created.push(body);
      return json(201, { full_name: `testuser/${body.name}`, name: body.name, owner: { login: 'testuser' }, private: body.private, default_branch: 'main', permissions: { admin: true, push: true } });
    }
    if (/^\/repos\/testuser\/[^/]+\/branches\/main\/rename$/.test(p) && method === 'POST') return json(201, { name: JSON.parse(request.postData() ?? '{}').new_name });
    if (p === '/user/repos') return json(200, [...github.created.map((repo) => ({ full_name: `testuser/${repo.name}`, name: repo.name, owner: { login: 'testuser' }, private: repo.private, default_branch: 'main', permissions: { admin: true, push: true }, pushed_at: new Date().toISOString() })), { full_name: 'testuser/agentix-workspace', name: 'agentix-workspace', owner: { login: 'testuser' }, private: false, default_branch: 'main', permissions: { admin: true, push: true }, pushed_at: new Date().toISOString() }, { full_name: 'testuser/andere-app', name: 'andere-app', owner: { login: 'testuser' }, private: true, default_branch: 'develop', permissions: { admin: false, push: true }, pushed_at: new Date(Date.now() - 86_400_000).toISOString() }]);
    if (p === '/repos/testuser/agentix-workspace') return json(200, { full_name: 'testuser/agentix-workspace', private: false, default_branch: 'main', visibility: 'public', permissions: { admin: true, push: true } });
    if (p === '/repos/testuser/agentix-workspace/actions/secrets/public-key') return json(200, { key_id: 'key-1', key: Buffer.from(keypair.publicKey).toString('base64') });
    const secret = p.match(/^\/repos\/testuser\/agentix-workspace\/actions\/secrets\/([A-Z0-9_]+)$/);
    if (secret && method === 'PUT') {
      const body = JSON.parse(request.postData() ?? '{}');
      const plain = sodium.crypto_box_seal_open(Buffer.from(body.encrypted_value, 'base64'), keypair.publicKey, keypair.privateKey);
      github.secrets.set(secret[1], Buffer.from(plain).toString('utf8'));
      return json(201, null);
    }
    const contents = p.match(/^\/repos\/testuser\/agentix-workspace\/contents\/(.+)$/);
    if (contents) {
      const file = decodeURIComponent(contents[1]);
      if (method === 'GET') return github.files.has(file) ? json(200, { sha: 'sha-' + file, encoding: 'base64', content: github.files.get(file)!.toString('base64') }) : json(404, { message: 'Not Found' });
      if (method === 'PUT') { const body = JSON.parse(request.postData() ?? '{}'); github.files.set(file, Buffer.from(body.content, 'base64')); return json(201, { content: { path: file } }); }
    }
    if (p === '/repos/testuser/agentix-workspace/actions/secrets' && method === 'GET') return json(200, { total_count: github.secrets.size, secrets: [...github.secrets.keys()].map((name) => ({ name, updated_at: new Date().toISOString() })) });
    if (p === '/repos/testuser/agentix-workspace/actions/workflows/agentix-worker.yml/runs') return json(200, { total_count: github.runs.length, workflow_runs: github.runs.slice(0, 10) });
    const jobs = p.match(/^\/repos\/testuser\/agentix-workspace\/actions\/runs\/(\d+)\/jobs$/);
    if (jobs) { const ghRun = github.runs.find((item) => item.id === Number(jobs[1])); return json(200, { jobs: [{ id: 1, status: ghRun?.status, conclusion: ghRun?.conclusion, html_url: ghRun?.html_url, steps: [{ number: 1, name: 'Set up job', status: 'completed', conclusion: 'success' }, { number: 5, name: 'Agentix Runner', status: 'completed', conclusion: ghRun?.conclusion === 'failure' ? 'failure' : 'success' }] }] }); }
    const dispatch = p.match(/^\/repos\/testuser\/agentix-workspace\/actions\/workflows\/agentix-worker\.yml\/dispatches$/);
    if (dispatch && method === 'POST') { const body = JSON.parse(request.postData() ?? '{}'); github.dispatches.push(body.inputs ?? {}); startWorker(body.inputs ?? {}); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }); }
    return json(404, { message: `Test-Doppelgänger: ${method} ${p} nicht definiert` });
  });
  // ── Test-Doppelgänger: Modellanbieter (HTTPS-Endpunkt → lokaler Skript-Server) ──
  await page.context().route('https://llm.e2e.test/**', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    // Eingestelltes Modell: Anbieter antwortet 404 (wie Google bei gemini-2.5-flash für neue Nutzer).
    if (request.method() === 'POST' && JSON.parse(request.postData() ?? '{}').model === 'eingestellt-1') return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: 'This model is no longer available to new users.' } }) });
    const target = request.url().replace('https://llm.e2e.test/v1', model.url);
    const response = await fetch(target, { method: request.method(), headers: { 'content-type': 'application/json' }, body: request.postData() ?? undefined });
    const headers: Record<string, string> = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', 'content-type': response.headers.get('content-type') ?? 'application/json' };
    response.headers.forEach((value: string, key: string) => { if (key.startsWith('x-ratelimit')) headers[key] = value; });
    return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  });
}, 240_000);

afterAll(async () => {
  for (const child of runners) child.kill('SIGKILL');
  preview?.kill(); await browser?.close(); await model?.close();
  if (tmp && !process.env.AGENTIX_KEEP_TMP) await fs.rm(tmp, { recursive: true, force: true });
});

describe('Agentix im Browser (iPhone)', () => {
  it('Navigation: alle Bereiche öffnen ohne Laufzeitfehler', async () => {
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: /Was bauen wir/ }).waitFor();
    await shot('01-start');
    // Hauptbereiche in der Seitenleiste
    for (const label of ['Agenten', 'Projekte', 'Dateien', 'Integrationen']) {
      await page.getByRole('button', { name: 'Navigation öffnen' }).click();
      await page.locator('.drawer.open').getByRole('button', { name: label, exact: true }).first().click();
      await page.locator('.topbar-title', { hasText: label }).waitFor();
      await page.locator('.page-header h1', { hasText: label }).first().waitFor();
    }
    // Agenten: Reiter Aufträge/Instanzen
    await page.goto(`${BASE}#/tasks`);
    await page.getByRole('tab', { name: 'Instanzen' }).click();
    await page.locator('.page-header h1', { hasText: 'Agenten' }).waitFor();
    // Einstellungen über das Kontomenü, dann jeder Bereich der Übersicht
    await page.getByRole('button', { name: 'Navigation öffnen' }).click();
    await page.locator('.drawer.open .account-btn').click();
    await page.getByRole('menuitem', { name: 'Einstellungen' }).click();
    for (const label of ['Allgemein', 'Personalisierung', 'Sicherheit & Tresor', 'Modelle', 'Werkzeuge', 'Automatisierungen', 'Kosten & Limits', 'Ressourcen', 'Worker', 'Einrichtung']) {
      await page.goto(`${BASE}#/settings`);
      await page.locator('.settings-row', { hasText: label }).click();
      await page.locator('.settings-back').waitFor();
      await page.locator('.page-header h1').first().waitFor();
    }
    await shot('02-einstellungen-lokal');
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Registrierung per E-Mail und Cloud-Datenbank (Regeln aktiv)', async () => {
    await page.goto(`${BASE}#/setup`);
    await page.getByRole('button', { name: 'Anmelden' }).first().click();
    await page.getByRole('button', { name: 'Neues Konto erstellen' }).click();
    await page.getByLabel('E-Mail').fill('nutzer@example.test');
    await page.getByLabel('Passwort').fill('sicheres-passwort-1');
    await page.getByRole('button', { name: 'Konto erstellen' }).click();
    await page.getByText('Kostenlos · ohne Abo').first().waitFor({ timeout: 20_000 });
    await page.getByText('Lesen und Schreiben im eigenen Bereich funktioniert').waitFor({ timeout: 20_000 });
    await shot('03-setup-konto');
  }, 60_000);

  it('Setup-Assistent: Tresor, GitHub, Repository, Worker-Installation mit verschlüsselten Secrets', async () => {
    const vault = await openStep('Schlüsseltresor');
    await vault.getByLabel('Passphrase', { exact: true }).fill('meine-tresor-passphrase');
    await vault.getByLabel('Passphrase wiederholen').fill('meine-tresor-passphrase');
    await vault.getByRole('button', { name: 'Tresor anlegen' }).click();
    await page.getByText(/Tresor angelegt/).first().waitFor();
    // Passphrasen-Safe: Passphrase mit zweitem Passwort sichern
    await vault.getByLabel('Safe-Passwort (mind. 10 Zeichen)').fill('mein-safe-passwort');
    await vault.getByLabel('Safe-Passwort wiederholen').fill('mein-safe-passwort');
    await vault.getByRole('button', { name: 'Im Safe sichern' }).click();
    await vault.getByText('Passphrasen-Safe aktiv').waitFor();
    const gh = await openStep('GitHub verbinden');
    await gh.getByLabel('GitHub-Token').fill('github_pat_TESTDOUBLE');
    await gh.getByRole('button', { name: 'Prüfen & speichern' }).click();
    await gh.getByText('Verbunden als').waitFor();
    const repo = await openStep('Projekt-Repository');
    await repo.getByLabel('Repository wählen').selectOption('testuser/agentix-workspace');
    await repo.getByRole('button', { name: 'Verwenden' }).click();
    await page.getByText('Projekt-Repository: testuser/agentix-workspace').waitFor();
    const worker = await openStep('Cloud-Worker installieren');
    await worker.getByRole('button', { name: 'Worker installieren', exact: true }).click();
    await worker.getByText('Installation gespeichert').waitFor({ timeout: 30_000 });
    await shot('04-worker-installiert');
    // Das ins Repository geschriebene Runner-Bundle ist bitgenau das ausgelieferte (SHA-256).
    const bundle = await fs.readFile(RUNNER);
    expect(createHash('sha256').update(github.files.get('.agentix/runner.mjs')!).digest('hex')).toBe(createHash('sha256').update(bundle).digest('hex'));
    expect(github.files.get('.github/workflows/agentix-worker.yml')!.toString()).toContain('workflow_dispatch');
    // Secrets wurden per Sealed Box verschlüsselt und sind mit dem privaten Schlüssel lesbar.
    expect(github.secrets.get('AGENTIX_FIREBASE_PROJECT_ID')).toBe(PROJECT);
    const refresh = github.secrets.get('AGENTIX_REFRESH_TOKEN')!;
    const exchange = await (await fetch(`http://${AUTH_HOST}/securetoken.googleapis.com/v1/token?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refresh)}` })).json();
    expect(exchange.user_id).toBeTruthy();
    // Testlauf: der Worker meldet sich über Firestore zurück
    await worker.getByRole('button', { name: 'Testlauf starten' }).click();
    await worker.getByText('Worker hat sich gemeldet').waitFor({ timeout: 45_000 });
    await shot('05-worker-test');
  }, 120_000);

  it('Provider einrichten, testen und kostenlose Modelle registrieren', async () => {
    const providersStep = await openStep('KI-Provider');
    await providersStep.locator('.provider-head', { hasText: 'Eigener OpenAI-kompatibler Endpunkt' }).click();
    const form = providersStep.locator('.provider-form');
    await form.getByLabel('Name').fill('E2E-Testmodell');
    await form.getByLabel('HTTPS-Basis-URL (OpenAI-kompatibel)').fill('https://llm.e2e.test/v1');
    await form.getByLabel('API-Key').fill('e2e-schluessel');
    await form.locator('label.confirm input').check();
    await form.getByRole('button', { name: 'Speichern' }).click();
    await form.getByText(/Gespeichert/).waitFor();
    await form.getByRole('button', { name: 'Testen & Modelle registrieren' }).click();
    await form.getByText(/Test erfolgreich/).waitFor({ timeout: 30_000 });
    await shot('06-provider');
  }, 90_000);

  it('Direkte Antwort erscheint mit Schreibmaschinen-Effekt und steht am Ende vollständig da', async () => {
    await page.goto(`${BASE}#/chat`);
    await page.getByLabel('Nachricht').fill('Hallo, wie planst du?');
    await page.getByRole('button', { name: 'Senden' }).click();
    const answer = page.locator('.msg-assistant').last();
    await answer.locator('.type-caret').waitFor({ timeout: 20_000 }); // tippt sichtbar
    const partial = (await answer.locator('.prose').innerText()).length;
    await answer.locator('.type-caret').waitFor({ state: 'detached', timeout: 20_000 });
    const full = await answer.locator('.prose').innerText();
    expect(full).toContain('Ich plane die Arbeit in drei Schritten.');
    expect(partial).toBeLessThan(full.length);
    await shot('06b-schreibmaschine');
  }, 60_000);

  it('Fähigkeiten: @-Menü, Websuche im Chat ohne Agentenmodus mit Quellen, @Coding aktiviert und deaktiviert den Agentenmodus', async () => {
    // Test-Doppelgänger für Wikipedia (CORS über origin=*), damit der Test nicht vom Internet abhängt.
    await page.route('https://*.wikipedia.org/w/api.php**', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const url = new URL(route.request().url());
      const headers = { 'access-control-allow-origin': '*' };
      if (url.searchParams.get('origin') !== '*') return route.fulfill({ status: 400, headers, json: { error: 'origin fehlt' } });
      if (url.searchParams.get('list') === 'search') return route.fulfill({ headers, json: { query: { search: [{ title: 'Mount Everest' }] } } });
      return route.fulfill({ headers, json: { query: { pages: { 1: { title: 'Mount Everest', extract: 'Der Mount Everest ist mit 8848 Metern der höchste Berg der Erde.' } } } } });
    });
    await page.goto(`${BASE}#/chat`);
    const box = page.getByLabel('Nachricht', { exact: true });
    await box.click();
    await box.pressSequentially('@Web');
    const menu = page.locator('.mention-menu');
    await menu.waitFor();
    expect(await menu.locator('.mention-item').first().innerText()).toContain('@Websuche');
    await shot('06f-erwaehnung-menue');
    await page.keyboard.press('Enter');
    await page.locator('.cap-chip', { hasText: 'Websuche' }).waitFor();
    expect(await box.inputValue()).toBe('');
    expect(await page.locator('.agent-toggle').getAttribute('aria-pressed')).toBe('false');
    const before = model.requests.length;
    await box.fill('Wie hoch ist der Mount Everest?');
    await page.getByRole('button', { name: 'Senden' }).click();
    const answer = page.locator('.msg-assistant').last();
    await answer.locator('.sources').waitFor({ timeout: 30_000 });
    expect(await answer.locator('.sources').innerText()).toContain('Mount Everest');
    await expect.poll(() => answer.locator('.prose').innerText(), { timeout: 20_000 }).toContain('8848 m hoch');
    // Die Chat-Anfrage (nicht der nachgelagerte Gedächtnis-Aufruf) enthält die gesammelten Quellen.
    const request = model.requests.slice(before).find((item) => JSON.stringify(item.messages.at(-1)).includes('Everest'))!;
    expect(JSON.stringify(request.messages)).toContain('<sources>');
    expect(request.tools).toEqual([]); // keine Werkzeuge nötig – auch schwache Modelle können das
    await page.locator('.msg-user .cap-tag', { hasText: 'Websuche' }).last().waitFor();
    // Agent-Fähigkeit schaltet den Agentenmodus ein – und beim Entfernen wieder aus
    await box.click();
    await box.pressSequentially('@Cod');
    await page.locator('.mention-item', { hasText: '@Coding' }).click();
    await page.locator('.toast', { hasText: 'Agentenmodus wurde aktiviert' }).waitFor();
    expect(await page.locator('.agent-toggle').getAttribute('aria-pressed')).toBe('true');
    await shot('06g-faehigkeit-agent');
    await page.locator('.cap-chip', { hasText: 'Coding' }).click();
    expect(await page.locator('.agent-toggle').getAttribute('aria-pressed')).toBe('false');
    await page.locator('.cap-chip', { hasText: 'Websuche' }).click();
    await page.unroute('https://*.wikipedia.org/w/api.php**');
  }, 90_000);

  it('Diktat ohne Live-Erkennung (wie iOS-Home-Bildschirm-App): Aufnahme mit echtem Pegel, Transkription, Fehler + Wiederholung, Berechtigung verweigert', async () => {
    const tab = await page.context().newPage();
    try {
      // Wie in der iOS-PWA: keine nutzbare Web-Speech-Erkennung → Agentix muss aufnehmen und transkribieren.
      await tab.addInitScript(() => { const w = window as unknown as Record<string, unknown>; delete w.SpeechRecognition; delete w.webkitSpeechRecognition; });
      const uploads: Array<{ size: number; type: string; model: string | null; method: string }> = [];
      const logs: string[] = [];
      tab.on('console', (message: any) => logs.push(`${message.type()}: ${message.text()}`.slice(0, 200))); // eslint-disable-line @typescript-eslint/no-explicit-any
      let failNext = true;
      await tab.route('https://api.groq.com/openai/v1/audio/transcriptions', async (route: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        const body: Buffer = route.request().postDataBuffer() ?? Buffer.alloc(0);
        const text = body.toString('latin1');
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'POST' } });
        uploads.push({ method: route.request().method(), size: body.length, type: /Content-Type: (audio\/[\w.+-]+)/.exec(text)?.[1] ?? '', model: /name="model"\r\n\r\n([^\r]+)/.exec(text)?.[1] ?? null });
        if (failNext) { failNext = false; return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'überlastet' }); }
        return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { text: 'Hallo von der Aufnahme' } });
      });
      await tab.goto(`${BASE}#/chat`);
      const unlock = tab.getByRole('button', { name: 'Tresor entsperren' });
      if (await unlock.isVisible().catch(() => false)) {
        await unlock.click();
        const vaultSheet = tab.locator('.sheet', { hasText: 'Schlüsseltresor' });
        await vaultSheet.getByLabel('Passphrase', { exact: true }).fill('meine-tresor-passphrase');
        await vaultSheet.getByRole('button', { name: 'Entsperren' }).click();
        await vaultSheet.waitFor({ state: 'detached' });
      }
      // Ohne Transkriptionsdienst: ehrlicher Hinweis statt eines Mikrofons, das nichts tut.
      const mic = tab.locator('button.mic');
      await expect.poll(() => mic.getAttribute('class')).toContain('needs-setup');
      await mic.click();
      await tab.locator('.toast', { hasText: 'Transkriptionsdienst' }).waitFor();
      // Groq einrichten (kostenlos, Browser-Aufrufe erlaubt)
      await tab.goto(`${BASE}#/setup`);
      const stepEl = tab.locator('.step').filter({ has: tab.locator('.step-head', { hasText: 'KI-Provider' }) });
      if ((await stepEl.locator('.step-head').getAttribute('aria-expanded')) !== 'true') await stepEl.locator('.step-head').click();
      // Neuer Tab: Tresor ist gesperrt – direkt im Schritt entsperren.
      const pass = stepEl.getByLabel('Passphrase', { exact: true });
      if (await pass.isVisible().catch(() => false)) { await pass.fill('meine-tresor-passphrase'); await stepEl.getByRole('button', { name: 'Entsperren' }).click(); }
      await stepEl.locator('.provider-head', { hasText: 'Groq' }).click();
      const form = stepEl.locator('.provider-form');
      await form.locator('input[type=password]').fill('gsk_e2e_test');
      if (await form.locator('label.confirm input').count()) await form.locator('label.confirm input').check();
      await form.getByRole('button', { name: 'Speichern' }).click();
      await form.getByText(/Gespeichert/).waitFor();
      await tab.goto(`${BASE}#/chat`);
      await expect.poll(() => mic.getAttribute('class')).not.toContain('needs-setup');
      // Aufnahme 1: Dienst überlastet → Aufnahme bleibt erhalten
      await mic.click();
      await tab.getByRole('button', { name: 'Aufnahme beenden und transkribieren' }).waitFor();
      await expect.poll(() => mic.evaluate((el: HTMLElement) => Number(el.style.getPropertyValue('--lvl'))), { timeout: 5000 }).toBeGreaterThan(0); // echter Pegel vom (simulierten) Mikrofon
      await tab.waitForTimeout(1500);
      await mic.click();
      await tab.locator('.toast', { hasText: 'Die Aufnahme bleibt erhalten' }).waitFor({ timeout: 20_000 }).catch(async (error: unknown) => {
        throw new Error(`${String(error).slice(0, 120)} | Meldungen: ${JSON.stringify(await tab.locator('.toast').allInnerTexts())} | Uploads: ${uploads.length} | Mikrofon: ${await mic.getAttribute('class')} ${await mic.getAttribute('aria-label')} | Uploads: ${JSON.stringify(uploads)} | Konsole: ${logs.slice(-8).join(' || ')}`);
      });
      // Erneut tippen: dieselbe Aufnahme wird gesendet, Text landet bearbeitbar im Feld
      await mic.click();
      await expect.poll(() => tab.getByLabel('Nachricht', { exact: true }).inputValue(), { timeout: 20_000 }).toBe('Hallo von der Aufnahme');
      expect(uploads.length).toBe(2);
      expect(uploads[0].size).toBeGreaterThan(1200);
      expect(uploads[1].size).toBe(uploads[0].size);
      expect(uploads[0].model).toBe('whisper-large-v3-turbo');
      expect(uploads[0].type).toMatch(/^audio\//);
      await tab.screenshot({ path: path.join(SHOTS, '06h-diktat.png') });
      // Berechtigung verweigert → verständliche Meldung
      await tab.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); });
      await tab.getByLabel('Nachricht', { exact: true }).fill('');
      await mic.click();
      await tab.locator('.toast', { hasText: 'Mikrofonzugriff nicht erlaubt' }).waitFor();
    } finally { await tab.close(); }
  }, 120_000);

  it('Interaktive Darstellungen im Chat: Rechner mit Reglern, Tabelle sortieren, Zurücksetzen', async () => {
    await page.goto(`${BASE}#/chat`);
    await page.getByLabel('Nachricht').fill('Zeig mir einen Sparrechner und meine Kosten');
    await page.getByRole('button', { name: 'Senden' }).click();
    const calc = page.locator('.viz-calc').last();
    await calc.waitFor({ timeout: 30_000 });
    const endwert = calc.locator('.viz-metric.hl strong');
    await page.waitForTimeout(400);
    const before = await endwert.innerText();
    expect(before).toMatch(/31\.0\d\d/); // 200 € × 10 Jahre, 5 %
    // Regler verschieben (wie ein Nutzer: Wert setzen + input-Ereignis)
    await calc.getByLabel('Monatliche Sparrate').evaluate((el: Element) => { const input = el as HTMLInputElement; input.value = '400'; input.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.waitForTimeout(450);
    const after = await endwert.innerText();
    expect(after).not.toBe(before);
    expect(await calc.locator('svg .viz-line').count()).toBe(1);
    await shot('06e-viz-rechner');
    await calc.getByRole('button', { name: 'Ausgangswerte' }).click();
    await page.waitForTimeout(450);
    expect(await endwert.innerText()).toBe(before);
    // Tabelle: Summe und Sortierung
    const table = page.locator('.viz-table').last();
    await expect.poll(() => table.locator('tfoot').innerText()).toContain('1.265');
    await table.getByRole('button', { name: /Betrag/ }).click();
    expect(await table.locator('tbody tr').first().innerText()).toContain('Versicherung');
    await table.getByRole('button', { name: /Betrag/ }).click();
    expect(await table.locator('tbody tr').first().innerText()).toContain('Miete');
    await shot('06f-viz-tabelle');
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Eingestelltes Modell: Chat weicht automatisch aus, Hinweis statt Fehler, Modell verschwindet aus der Auswahl', async () => {
    const uidValue = await until(async () => {
      const accounts = await (await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: '{}' })).json();
      return accounts.userInfo?.find((info: { email: string }) => info.email === 'nutzer@example.test')?.localId as string | undefined;
    }, 10_000, 'Nutzer-ID');
    const existing = (await adminQuery(`users/${uidValue}`, 'models'))[0];
    const retiredKey = `${existing.providerId}::eingestellt-1`;
    await adminSet(`users/${uidValue}/models/${retiredKey.replace(/\//g, '|')}`, { ...existing, id: retiredKey, modelId: 'eingestellt-1', label: 'eingestellt-1', stale: false });
    await page.goto(`${BASE}#/chat`);
    await page.getByRole('button', { name: 'Modell und Limits' }).click();
    await page.getByRole('radio', { name: /eingestellt-1/ }).click();
    await page.getByRole('button', { name: 'Schließen' }).click();
    await page.getByLabel('Nachricht').fill('Hallo nach dem Ausfall');
    await page.getByRole('button', { name: 'Senden' }).click();
    const answer = page.locator('.msg-assistant').last();
    await answer.locator('.msg-notice', { hasText: 'eingestellt-1: vom Anbieter eingestellt' }).waitFor({ timeout: 30_000 });
    expect(await answer.locator('.run-note.error').count()).toBe(0);
    expect((await answer.locator('.prose').innerText()).length).toBeGreaterThan(5);
    await until(async () => (await adminGet(`users/${uidValue}/models/${retiredKey}`))?.stale === true, 10_000, 'Modell als eingestellt markiert');
    await page.getByRole('button', { name: 'Modell und Limits' }).click();
    expect(await page.getByRole('radio', { name: /eingestellt-1/ }).count()).toBe(0);
    await shot('06c-ausweichen');
    await page.getByRole('button', { name: 'Schließen' }).click();
  }, 60_000);

  it('Agentenauftrag: Live-Timeline, Worker-Abbruch, Recovery, Ergebnis', async () => {
    // Für den Runner zeigt der Endpunkt auf den lokalen Skript-Server (der Browser nutzt weiter die HTTPS-Adresse über den Test-Doppelgänger).
    await page.goto(`${BASE}#/chat`);
    await page.getByRole('button', { name: 'Fähigkeiten und Optionen' }).click();
    await page.getByText('Agentenmodus (Cloud-Worker)').click();
    await page.getByRole('button', { name: 'Fertig' }).click();
    const uidValue = await until(async () => {
      const accounts = await (await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: '{}' })).json();
      return accounts.userInfo?.find((info: { email: string }) => info.email === 'nutzer@example.test')?.localId as string | undefined;
    }, 10_000, 'Nutzer-ID');
    const providers = await adminQuery(`users/${uidValue}`, 'providers');
    const custom = providers.find((provider) => String(provider.id).startsWith('custom_'))!;
    await adminSet(`users/${uidValue}/providers/${custom.id}`, { ...custom, baseUrl: model.url });
    await page.getByLabel('Nachricht').fill('Schreibe eine Notiz, führe eine Python-Auswertung aus und packe die Ergebnisse in ein Archiv.');
    await page.getByRole('button', { name: 'Senden' }).click();
    await page.locator('.run-card').waitFor({ timeout: 15_000 });
    // Während der Worker automatisch startet: nur Statusbanner, kein „Worker starten“-Knopf
    if (await page.locator('.run-card .live-banner').count()) {
      await shot('06d-worker-startet');
      expect(await page.locator('.run-card').getByRole('button', { name: 'Worker starten' }).count()).toBe(0);
    }
    await page.locator('.run-card .checklist', { hasText: 'Notiz schreiben' }).waitFor({ timeout: 45_000 }); // Aufgabenplan als Checkliste im Verlauf
    await shot('07-live-timeline');
    // Worker hart beenden, sobald die erste Aufgabe gesichert ist
    const runs = await until(async () => { const list = await adminQuery(`users/${uidValue}`, 'runs'); return list.find((run) => (run.checkpointSeq as number) >= 1) ?? null; }, 60_000, 'erster Checkpoint');
    const firstWorker = runners.at(-1)!;
    firstWorker.kill('SIGKILL');
    await page.getByText('Der Worker meldet sich nicht mehr').waitFor({ timeout: 20_000 });
    await shot('08-worker-verloren');
    await page.getByRole('button', { name: 'Neuen Worker starten' }).first().click();
    await page.getByText(/Fertig: notes\/plan\.md/).first().waitFor({ timeout: 90_000 });
    await shot('09-abgeschlossen');
    const final = await until(async () => { const doc = await adminGet(`users/${uidValue}/runs/${runs.id}`); return doc?.status === 'completed' ? doc : null; }, 30_000, 'Auftrag abgeschlossen');
    expect(final.status).toBe('completed');
    expect(github.dispatches.filter((inputs) => inputs.run_id === runs.id).length).toBe(2);
    const titles = (await adminQuery(`users/${uidValue}/runs/${runs.id}`, 'events')).flatMap((batch) => (batch.events as Array<{ title: string }>).map((event) => event.title));
    expect(titles.some((title) => /Checkpoint #\d+ geladen/.test(title))).toBe(true);
  }, 240_000);

  it('Arbeitsbereich: Aktivitätsgruppen, Aufgabenbaum, Subagents, Dateien mit Diff, Ergebnisse, Checkpoints', async () => {
    await page.locator('.workspace-bar').click();
    const sheet = page.locator('.sheet');
    await sheet.locator('.group-line').first().click();
    await sheet.locator('.group-events .ev').first().waitFor();
    await shot('10-aktivitaet');
    await sheet.getByRole('tab', { name: /Aufgaben/ }).click();
    for (const title of ['Notiz schreiben', 'Python-Auswertung', 'Archiv bauen']) await sheet.locator('.tree-line', { hasText: title }).filter({ hasText: 'Abgeschlossen' }).first().waitFor();
    await shot('11-aufgaben');
    await sheet.getByRole('tab', { name: /Agenten/ }).click();
    await sheet.locator('.agent-card', { hasText: 'Testing Agent' }).filter({ hasText: 'scripted-1' }).first().waitFor();
    await shot('12-agenten');
    await sheet.getByRole('tab', { name: /Dateien/ }).click();
    await sheet.locator('.file-row', { hasText: 'notes/plan.md' }).click();
    await page.locator('.diff-line.add', { hasText: '# Plan' }).first().waitFor();
    await shot('13-datei-diff');
    await page.getByRole('button', { name: 'Schließen' }).last().click();
    await sheet.getByRole('tab', { name: /Ergebnisse/ }).click();
    await sheet.locator('.thumb img').first().waitFor();
    await shot('14-ergebnisse');
    await sheet.getByRole('tab', { name: /Checkpoints/ }).click();
    await sheet.locator('.checkpoints li').first().waitFor();
    expect(await sheet.locator('.checkpoints li').count()).toBeGreaterThanOrEqual(3);
    await shot('15-checkpoints');
    await page.getByRole('button', { name: 'Schließen' }).last().click();
  }, 90_000);

  it('Worker scheitert beim Start: Karte zeigt Grund, Log-Link und „Erneut versuchen“; fehlende Schlüssel werden automatisch hinterlegt', async () => {
    const customSecret = [...github.secrets.keys()].find((name) => name.startsWith('CUSTOM_'))!;
    const value = github.secrets.get(customSecret)!;
    github.secrets.delete(customSecret); // Schlüssel liegt nur im Tresor, nicht im Repository
    github.breakWorker = true;
    await page.goto(`${BASE}#/chat`);
    await page.getByLabel('Nachricht').fill('Baue ein kleines 2D-Spiel.');
    await page.getByRole('button', { name: 'Senden' }).click();
    const card = page.locator('.run-card').last();
    await card.waitFor({ timeout: 15_000 });
    await card.getByText(/Worker ist fehlgeschlagen \(Schritt „Agentix Runner“\)/).waitFor({ timeout: 45_000 });
    expect(await card.getByRole('link', { name: 'Log bei GitHub öffnen' }).getAttribute('href')).toMatch(/actions\/runs\/9\d+/);
    await card.getByRole('button', { name: 'Erneut versuchen' }).waitFor();
    expect(github.secrets.get(customSecret)).toBe(value);
    await shot('16a-worker-fehlgeschlagen');
    // Nach Behebung startet der erneute Versuch einen funktionierenden Worker
    github.breakWorker = false;
    await card.getByRole('button', { name: 'Erneut versuchen' }).click();
    await card.getByText(/Worker ist fehlgeschlagen/).waitFor({ state: 'detached', timeout: 30_000 });
  }, 120_000);

  it('Einführung, eigene Anweisungen und Gedächtnis: anlegen, nutzen, vergessen', async () => {
    await page.goto(`${BASE}#/welcome`);
    await page.getByRole('heading', { name: /Beschreib es/ }).waitFor();
    await page.getByRole('button', { name: 'Weiter' }).click();
    await page.getByRole('heading', { name: /kostenlos/ }).waitFor();
    await page.getByRole('button', { name: 'Weiter' }).click();
    await page.getByRole('button', { name: 'Kostenlos einrichten' }).waitFor();
    await shot('welcome-3');
    await page.goto(`${BASE}#/settings/personal`);
    await page.getByLabel('Name der KI').fill('Nova');
    await page.getByLabel('Eigene Anweisungen').fill('Antworte immer in Stichpunkten.');
    await page.getByRole('button', { name: 'Speichern' }).first().click();
    await page.getByText('Gespeichert – gilt ab der nächsten Nachricht.').waitFor();
    await page.getByLabel('Erinnerung hinzufügen').fill('Ich entwickle ein Spiel namens Skyforge mit Unreal.');
    await page.getByRole('button', { name: 'Merken' }).click();
    await page.locator('.memory-item', { hasText: 'Skyforge' }).waitFor();
    await shot('settings-gedaechtnis');
    await page.locator('.memory-item', { hasText: 'Skyforge' }).getByRole('button', { name: 'Vergessen' }).click();
    await page.locator('.memory-item', { hasText: 'Skyforge' }).waitFor({ state: 'detached' });
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Ressourcen-Dashboard zeigt gemessene und vom Anbieter bestätigte Werte korrekt gekennzeichnet', async () => {
    await page.goto(`${BASE}#/resources`);
    await page.getByText('E2E-Testmodell').first().waitFor();
    await page.getByText('vom Anbieter bestätigt').first().waitFor({ timeout: 20_000 });
    await page.getByText('direkt gemessen').first().waitFor();
    await shot('16-ressourcen');
    await page.goto(`${BASE}#/hub`);
    await page.getByRole('tab', { name: /Meine Modelle/ }).click();
    await page.getByText('Scripted Test Model').first().waitFor();
    await shot('17-hub-verzeichnis');
    // Sammlung per Klick aus einer Vorlage anlegen und als Modellgruppe des Hauptagenten wählen
    await page.getByRole('tab', { name: /Sammlungen/ }).click();
    await page.locator('.preset', { hasText: 'Kostenlos + Tool Calling' }).first().click();
    const card = page.locator('.collection-card', { hasText: 'Kostenlos + Tool Calling' }).first();
    await card.waitFor();
    await card.getByRole('button', { name: 'Für Agenten aktivieren' }).click();
    await page.getByLabel('Modellgruppe Hauptagent').waitFor();
    expect(await page.getByLabel('Modellgruppe Hauptagent').inputValue()).not.toBe('');
    await shot('17b-sammlungen');
    await page.goto(`${BASE}#/settings/limits`);
    await page.locator('.kv', { hasText: 'nur kostenlos' }).first().waitFor();
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Repository-Auswahl: Erkennung im Chat fragt nach, zeigt alle freigegebenen Repositories, Freigabe für den Worker', async () => {
    await page.goto(`${BASE}#/chat`);
    await page.getByLabel('Nachricht').fill('Schau dir bitte mein GitHub-Repository an und prüfe die Issues');
    await page.getByRole('button', { name: 'Senden' }).click();
    const picker = page.locator('.sheet', { hasText: 'Repository wählen' });
    await picker.getByText('Mit welchem Repository soll ich arbeiten?').waitFor({ timeout: 10_000 });
    await picker.getByRole('option', { name: /agentix-workspace/ }).waitFor();
    await picker.getByRole('option', { name: /andere-app/ }).waitFor();
    expect(await picker.locator('.repo-item', { hasText: 'agentix-workspace' }).getByText('Worker').count()).toBe(1);
    await shot('18-repo-auswahl');
    // Abbrechen: nichts gesendet, Text bleibt erhalten
    await picker.getByRole('button', { name: 'Schließen' }).click();
    expect(await page.getByLabel('Nachricht').inputValue()).toContain('GitHub-Repository');
    // Über die Repository-Schaltfläche ein fremdes Repository wählen: Freigabe wird ausdrücklich erfragt
    await page.getByRole('button', { name: 'Repository wählen' }).click();
    // Freigabe nur, wenn der Token noch nicht für den Worker freigegeben ist (z. B. durch die GitHub-Integration).
    await picker.getByRole('option', { name: /andere-app/ }).click();
    const chip = page.locator('.repo-chip', { hasText: 'andere-app' });
    const ask = picker.getByText('Zugriff auf testuser/andere-app erlauben?');
    await Promise.race([chip.waitFor(), ask.waitFor()]);
    if (await ask.isVisible()) {
      await shot('18b-repo-freigabe');
      await picker.getByRole('button', { name: 'Erlauben und auswählen' }).click();
    }
    await chip.waitFor();
    // Mit gewähltem Repository fragt der Chat nicht erneut
    await page.getByLabel('Nachricht', { exact: true }).fill('');
    expect(await page.locator('.sheet', { hasText: 'Repository wählen' }).count()).toBe(0);
    // Neues Repository direkt im Auswahldialog anlegen
    await chip.click();
    await picker.getByRole('button', { name: /Neues Repository erstellen/ }).click();
    const create = picker.locator('.repo-create');
    await create.getByLabel('Name').fill('Mein Spiel');
    expect(await create.getByLabel('Name').inputValue()).toBe('Mein-Spiel'); // Leerzeichen → Bindestrich
    await create.getByLabel('Name').fill('spiel-ä');
    await create.getByText(/Nur Buchstaben, Ziffern/).waitFor();
    await create.getByLabel('Name').fill('mein-spiel');
    await create.getByLabel('.gitignore').selectOption('Godot');
    await create.getByLabel('Startbranch').fill('develop');
    await create.getByText(/als privates Repository/).waitFor();
    await create.getByRole('button', { name: 'Repository erstellen' }).click();
    await page.locator('.repo-chip', { hasText: 'mein-spiel' }).waitFor({ timeout: 10_000 });
    expect(github.created).toEqual([expect.objectContaining({ name: 'mein-spiel', private: true, auto_init: true, gitignore_template: 'Godot' })]);
    await page.locator('.toast', { hasText: 'Repository testuser/mein-spiel angelegt' }).waitFor();
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Erweiterungen: Checklisten, VAPID-Prüfung, GitHub App über Manifest-Rücksprung, Installation', async () => {
    await page.goto(`${BASE}#/settings/extensions`);
    await page.locator('.page-header h1', { hasText: 'Erweiterungen' }).waitFor();
    for (const title of ['Web-Push', 'GitHub App', 'Desktop-Steuerung']) await page.locator('.card', { hasText: title }).first().waitFor();
    // Benachrichtigungen: Kategorien mit Standardwerten, Ruhezeit einschalten → wird gespeichert
    const notify = page.locator('.card', { hasText: 'Ruhezeit' });
    await notify.getByText('Prüfung fehlgeschlagen').waitFor();
    await notify.getByText('Nachts nicht stören').click();
    await notify.getByLabel('Von', { exact: true }).waitFor();
    // VAPID: falsches Format wird abgelehnt, richtiges gespeichert
    const push = page.locator('.card', { hasText: 'Web-Push' }).first();
    await push.getByLabel('VAPID-Schlüssel').fill('kein-schluessel');
    await push.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText(/sieht nicht wie ein VAPID-Schlüssel aus/).waitFor();
    await push.getByLabel('VAPID-Schlüssel').fill('B' + 'x'.repeat(86));
    await push.getByRole('button', { name: 'Speichern' }).click();
    await page.getByText('Schlüssel gespeichert.').waitFor();
    await shot('19-erweiterungen');
    // GitHub App: Rücksprung mit Code (wie nach „Create GitHub App“) – Schlüssel landet nur als Actions-Secret
    await page.evaluate(() => sessionStorage.setItem('agentix.ghAppFlow', JSON.stringify({ state: 's-123', at: Date.now() })));
    await page.goto(`${BASE}?code=einmal-code&state=s-123#/chat`);
    const appCard = page.locator('.card', { hasText: 'GitHub App' }).first();
    // Neu geladene Seite: Tresor ist gesperrt – der Schlüssel wird erst nach dem Entsperren hinterlegt (nie im Klartext gespeichert)
    await appCard.getByText(/GitHub hat die App erstellt/).waitFor({ timeout: 20_000 });
    expect(github.conversions).toBe(0);
    await appCard.getByLabel('Passphrase', { exact: true }).fill('meine-tresor-passphrase');
    await appCard.getByRole('button', { name: 'Entsperren' }).click();
    await appCard.getByText(/App-ID 4242/).waitFor({ timeout: 20_000 });
    expect(github.conversions).toBe(1);
    expect(github.secrets.get('AGENTIX_GH_APP_ID')).toBe('4242');
    expect(github.secrets.get('AGENTIX_GH_APP_KEY')).toContain('PRIVATE KEY');
    expect(String(github.files.get('.github/workflows/agentix-worker.yml') ?? '')).toContain('AGENTIX_GH_APP_KEY: ${{ secrets.AGENTIX_GH_APP_KEY }}');
    expect(page.url()).not.toContain('einmal-code');
    // Installation: Rücksprung mit installation_id
    await page.goto(`${BASE}?installation_id=99&setup_action=install`);
    await appCard.getByText(/Installiert/).waitFor({ timeout: 15_000 }).catch(async (error: unknown) => { await shot('19x-fehler'); throw error; });
    await shot('19b-github-app');
    // Für die folgenden Tests den Tresor wieder entsperren (Neuladen sperrt ihn)
    await page.getByRole('button', { name: 'Tresor entsperren' }).click();
    const vaultSheet = page.locator('.sheet', { hasText: 'Schlüsseltresor' });
    await vaultSheet.getByLabel('Passphrase', { exact: true }).fill('meine-tresor-passphrase');
    await vaultSheet.getByRole('button', { name: 'Entsperren' }).click();
    await vaultSheet.waitFor({ state: 'detached' });
    expect(errors.join('\n')).toBe('');
  }, 60_000);

  it('Integration Store: suchen, installieren, Kosten bestätigen, eigenen MCP-Server im Browser verbinden, Berechtigungen, Import, Palette, Vorlage', async () => {
    const calendar = await startCalendarMcp({ token: 'kal-token-778899', cors: true });
    const card = (name: string) => page.locator('.int-card').filter({ has: page.locator('.int-card-title strong', { hasText: new RegExp(`^${name}$`) }) });
    try {
      await page.goto(`${BASE}#/integrations`);
      await page.getByLabel('Integrationen durchsuchen').fill('tavily');
      await card('Tavily').click();
      const sheet = page.locator('.sheet');
      await sheet.getByText('Offiziell').first().waitFor();
      await sheet.getByRole('button', { name: 'Installieren' }).click();
      const check = sheet.locator('.setup-check');
      await check.getByText('Nächster Schritt: Kosten geprüft').waitFor();
      await check.getByRole('button', { name: 'Bestätigen' }).click();
      await check.getByText('Nächster Schritt: Zugang im Browser').waitFor();
      await sheet.getByLabel('Tavily API-Key').fill('tvly-e2e-key-123');
      await sheet.getByRole('button', { name: 'Speichern' }).first().click();
      await sheet.locator('.secret-row').getByText('hinterlegt').waitFor();
      await check.getByText('Nächster Schritt: Verbindung getestet').waitFor(); // Tresor und Worker erledigt
      await check.locator('li.step-ok', { hasText: 'Zugang im Cloud-Worker' }).waitFor();
      expect(await until(async () => github.secrets.get('AGENTIX_SECRET_INT_TAVILY_TAVILY_API_KEY'), 10_000, 'GitHub-Secret der Integration')).toBe('tvly-e2e-key-123');
      await page.getByRole('button', { name: 'Schließen' }).last().click();
      // GitHub übernimmt den Token aus der Einrichtung automatisch (Tresor + Worker-Secret)
      await page.getByLabel('Integrationen durchsuchen').fill('github');
      await card('GitHub').click();
      await sheet.getByRole('button', { name: 'Installieren' }).click();
      await sheet.locator('.setup-check li.step-ok', { hasText: 'Zugang im Browser' }).waitFor();
      expect(await until(async () => github.secrets.get('AGENTIX_SECRET_INT_GITHUB_GITHUB_PERSONAL_ACCESS_TOKEN'), 10_000, 'GitHub-Token übernommen')).toBeTruthy();
      await shot('17b-github-checkliste');
      await page.getByRole('button', { name: 'Schließen' }).last().click();
      await page.getByLabel('Integrationen durchsuchen').fill('');
      // Eigener Server (Streamable HTTP, Bearer-Token) – Test direkt im Browser
      await page.getByRole('tab', { name: /Eigener Server/ }).click();
      await page.getByLabel('Name *').fill('Teamkalender');
      await page.getByLabel('Server-URL *').fill(calendar.url);
      await page.getByLabel('Authentifizierung').selectOption('bearer');
      await page.getByLabel('Token / Schlüssel').fill('kal-token-778899');
      await page.getByLabel(/Stichwörter/).fill('kalender, termin');
      await page.getByRole('button', { name: 'Hinzufügen' }).click();
      await sheet.getByRole('heading', { name: 'Teamkalender' }).waitFor();
      await sheet.locator('.setup-check').getByText(/Kosten unbekannt: bitte bestätigen/).first().waitFor(); // Zero-Cost: unbekannte Kosten erst nach Bestätigung
      expect(await sheet.getByRole('button', { name: 'Im Browser testen' }).isDisabled()).toBe(true);
      await sheet.locator('.setup-check').getByRole('button', { name: 'Bestätigen' }).click();
      await sheet.getByRole('button', { name: 'Im Browser testen' }).click();
      await sheet.getByText(/2 Werkzeuge erkannt · Protokoll 2026-07-28/).first().waitFor({ timeout: 20_000 });
      await sheet.locator('.int-status').getByText('Verbunden').waitFor();
      await sheet.locator('.setup-check').getByText('Einsatzbereit').waitFor();
      await sheet.locator('.tool-list').getByText('create_event').waitFor();
      await sheet.locator('.tool-list li', { hasText: 'create_event' }).getByText('Lesen und schreiben').waitFor();
      await sheet.getByLabel('Berechtigung Lesen und schreiben').selectOption('auto');
      await shot('18-integration-verbunden');
      expect(calendar.calls).toEqual([]); // Werkzeugerkennung ruft keine Werkzeuge auf
      await page.getByRole('button', { name: 'Schließen' }).last().click();
      // JSON-Import (Geheimnis landet im Tresor, nicht in der Datenbank)
      await page.getByRole('tab', { name: /Eigener Server/ }).click();
      await page.getByLabel('MCP-Konfiguration (JSON)').fill(JSON.stringify({ mcpServers: { notizen: { command: 'npx', args: ['-y', 'notes-mcp@1.0.0'], env: { NOTES_API_KEY: 'geheim-12345' } } } }));
      await page.getByRole('button', { name: 'Importieren' }).click();
      await page.getByText(/1 Server importiert/).waitFor();
      await page.getByRole('tab', { name: /Installiert/ }).click();
      for (const name of ['Tavily', 'Teamkalender', 'notizen']) await card(name).waitFor();
      const stored = await adminQuery(`users/${(await currentUid())}`, 'integrations');
      expect(JSON.stringify(stored)).not.toContain('geheim-12345');
      expect(JSON.stringify(stored)).not.toContain('kal-token-778899');
      // Deinstallieren
      await card('notizen').click();
      await sheet.getByRole('button', { name: 'Deinstallieren' }).click();
      await page.locator('.confirm, .sheet').getByRole('button', { name: 'Entfernen' }).last().click();
      await card('notizen').waitFor({ state: 'detached' });
      // Befehlspalette findet Integrationen und Aktionen
      await page.getByRole('button', { name: /Suchen und Befehle/ }).click();
      await page.getByLabel('Suchen', { exact: true }).fill('kalender');
      await page.locator('.palette-item', { hasText: 'Teamkalender' }).first().click();
      await page.locator('.sheet').getByRole('heading', { name: 'Teamkalender' }).waitFor();
      await page.getByRole('button', { name: 'Schließen' }).last().click();
      // Vorlage speichern und wiederverwenden
      await page.goto(`${BASE}#/chat`);
      await page.getByLabel('Nachricht').fill('Fasse die offenen Termine im Teamkalender zusammen.');
      await page.getByRole('button', { name: 'Fähigkeiten und Optionen' }).click();
      await page.getByRole('button', { name: 'Als Vorlage speichern' }).click();
      await page.getByText(/Vorlage „Fasse die offenen Termine/).first().waitFor();
      await page.getByLabel('Nachricht').fill('');
      await page.locator('.template-use', { hasText: 'Fasse die offenen Termine' }).click();
      expect(await page.getByLabel('Nachricht').inputValue()).toBe('Fasse die offenen Termine im Teamkalender zusammen.');
      await page.getByLabel('Nachricht').fill('');
    } finally { await calendar.close(); }
  }, 120_000);

  it('Automationen: Vorlage wählen, Ablauf bearbeiten, Probelauf ohne Nebenwirkungen, speichern, löschen', async () => {
    await page.goto(`${BASE}#/automations`);
    await page.getByRole('button', { name: 'Automation', exact: true }).click();
    await page.locator('.wf-template', { hasText: 'Website überwachen' }).click();
    const editor = page.locator('.sheet', { hasText: 'Ablauf' });
    await editor.locator('.wf-step').first().waitFor();
    expect(await editor.locator('.wf-step').count()).toBe(3); // Anfrage, Wenn, Benachrichtigen (verschachtelt)
    // Schritt ergänzen: Variable setzen
    await editor.getByLabel('Schritt hinzufügen').last().selectOption('set');
    expect(await editor.locator('.wf-step').count()).toBe(4);
    await editor.getByRole('button', { name: 'Probelauf' }).click();
    const log = editor.locator('.wf-log');
    await log.getByText('Probelauf – keine Aktionen ausgeführt').waitFor();
    await log.getByText(/würde ausführen: GET https:\/\/example\.com/).waitFor();
    await shot('20-automation-editor');
    await editor.getByRole('button', { name: 'Speichern' }).click();
    const card = page.locator('.card', { hasText: 'Website überwachen' });
    await card.getByText('alle 1 h').waitFor();
    await card.getByRole('button', { name: 'Löschen' }).click();
    await page.locator('.sheet', { hasText: 'Automation löschen?' }).getByRole('button', { name: 'Löschen' }).click();
    await card.waitFor({ state: 'detached' });
  }, 60_000);

  it('Layout: keine horizontalen Überläufe und jede Seite vollständig scrollbar (iPhone und Desktop)', async () => {
    const routes = ['chat', 'projects', 'agents', 'tasks', 'hub', 'integrations', 'integrations/github', 'tools', 'files', 'resources', 'automations', 'setup', 'settings', 'settings/general', 'settings/personal', 'settings/limits', 'settings/workers', 'settings/security', 'welcome'];
    const audit = () => page.evaluate(() => {
      const width = window.innerWidth;
      const offenders: string[] = [];
      const clipped = (el: Element | null): boolean => { for (let node = el?.parentElement; node; node = node.parentElement) { const style = getComputedStyle(node); if (['auto', 'scroll', 'hidden', 'clip'].includes(style.overflowX)) return node.getBoundingClientRect().right <= width + 1; } return false; };
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        if (el.closest('svg')) continue; // Icons: der umgebende Button wird geprüft
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || getComputedStyle(el).visibility === 'hidden') continue;
        if ((rect.right > width + 1 || rect.left < -1) && !clipped(el)) offenders.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ').slice(0, 2).join('.')} (${Math.round(rect.left)}–${Math.round(rect.right)})`);
      }
      const scrollers = Array.from(document.querySelectorAll<HTMLElement>('.content, .chat-scroll, .sheet-body, .workspace-body, .sidebar, .palette-list')).filter((el) => el.scrollHeight > el.clientHeight + 4 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY));
      const unreachable: string[] = [];
      for (const el of scrollers) { el.scrollTop = el.scrollHeight; if (Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) > 4) unreachable.push(el.className); el.scrollTop = 0; }
      return { offenders: [...new Set(offenders)].slice(0, 12), docOverflow: document.documentElement.scrollWidth - width, unreachable };
    });
    const results: Record<string, unknown> = {};
    for (const size of [null, { width: 1280, height: 820 }]) {
      if (size) await page.setViewportSize(size);
      for (const target of routes) {
        await page.goto(`${BASE}#/${target}`);
        await page.waitForTimeout(target === 'integrations/github' ? 900 : 500);
        const result = await audit();
        if (result.offenders.length || result.docOverflow > 0 || result.unreachable.length) results[`${size ? 'desktop' : 'iphone'}:${target}`] = result;
        if (!size) await shot(`layout-${target.replace('/', '-')}`);
      }
      // Gespräch mit Auftragskarten, Arbeitsbereich und Reiter „Modelle“
      await page.goto(`${BASE}#/chat`);
      if (!size) await page.getByRole('button', { name: 'Navigation öffnen' }).click();
      await page.locator('.chat-item').first().click();
      await page.locator('.run-card').first().waitFor();
      await page.waitForTimeout(600);
      const chatResult = await audit();
      if (chatResult.offenders.length || chatResult.docOverflow > 0 || chatResult.unreachable.length) results[`${size ? 'desktop' : 'iphone'}:chat-run`] = chatResult;
      expect(await page.evaluate(() => Math.min(...[...document.querySelectorAll('.msg-assistant .msg-body')].map((el) => el.getBoundingClientRect().width)))).toBeGreaterThan(200);
      if (!size) { await shot('layout-chat-run'); await page.locator('.workspace-bar').click(); }
      const workspace = page.locator(size ? '.workspace-pane' : '.sheet');
      await workspace.getByRole('tab', { name: /Modelle/ }).click();
      await workspace.getByText('Wechselmodus').waitFor();
      const modelsResult = await audit();
      if (modelsResult.offenders.length || modelsResult.docOverflow > 0 || modelsResult.unreachable.length) results[`${size ? 'desktop' : 'iphone'}:workspace-models`] = modelsResult;
      if (!size) { await shot('layout-workspace-modelle'); await page.getByRole('button', { name: 'Schließen' }).last().click(); }
      await page.goto(`${BASE}#/chat`);
      await page.getByRole('button', { name: /Suchen und Befehle/ }).click();
      await page.locator('.palette').waitFor();
      await page.getByLabel('Suchen', { exact: true }).waitFor();
      const palette = await audit();
      if (palette.offenders.length || palette.docOverflow > 0) results[`${size ? 'desktop' : 'iphone'}:palette`] = palette;
      await page.getByLabel('Suchen', { exact: true }).press('Escape');
      await page.locator('.palette').waitFor({ state: 'detached' });
    }
    await page.setViewportSize(devices['iPhone 15 Pro'].viewport);
    if (Object.keys(results).length) console.log('LAYOUT', JSON.stringify(results, null, 1));
    expect(results).toEqual({});
    expect(errors.join('\n')).toBe('');
  }, 180_000);
});
