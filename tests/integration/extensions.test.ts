/** Erweiterungen im echten Worker-Prozess: Push nach Abschluss, GitHub-App-Token für fremde Repositories, Desktop-Prüfung. */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { tokenKey } from '../../runner/push';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

async function mock(handler: (method: string, url: string, body: string) => { status: number; body: unknown }) {
  const calls: Array<{ method: string; url: string; body: string }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8'); calls.push({ method: req.method!, url: req.url!, body });
    const reply = handler(req.method!, req.url!, body);
    res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, calls };
}
const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' } }).toString();

describe('Erweiterungen im Worker', () => {
  it('Web-Push: nach Abschluss erhält das registrierte Gerät eine Nachricht mit Link zum Chat; Secret nicht im Log', async () => {
    const env = await makeEnv('push'); cleanups.push(env.cleanup);
    const google = await mock(() => ({ status: 200, body: { access_token: 'ya29.int', expires_in: 3600 } }));
    const fcm = await mock(() => ({ status: 200, body: { name: 'm/1' } }));
    const model = await startScriptedModel(() => ({ text: 'Erledigt.' }), { models: ['m1'] });
    const run = await seed(env.repo, { providers: [{ id: 'custom_p', templateId: 'custom', label: 'P', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_P_API_KEY' }], models: [testModel('custom_p', 'm1')], run: { title: 'Bericht', prompt: 'Sag Hallo.', chatId: 'c9' } });
    await env.repo.store.commit([{ type: 'set', path: env.repo.path('meta', 'push'), data: { appUrl: 'https://app.example/agentix/', tokens: { [tokenKey('geraet-1')]: { token: 'geraet-1', createdAt: 'x' } } } }]);
    const account = JSON.stringify({ type: 'service_account', project_id: 'proj', client_email: 'agentix-push@proj.iam.gserviceaccount.com', private_key: privateKey });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_P_API_KEY: 'x', AGENTIX_FCM_SERVICE_ACCOUNT: account, AGENTIX_FIREBASE_PROJECT_ID: 'proj', AGENTIX_GOOGLE_TOKEN_URL: `${google.url}/token`, AGENTIX_FCM_ENDPOINT: fcm.url });
    expect(result.code, result.output).toBe(0);
    expect(((await env.repo.run(run.id))!.data as Run).status).toBe('completed');
    expect(fcm.calls).toHaveLength(1);
    const message = JSON.parse(fcm.calls[0].body).message;
    expect(message).toMatchObject({ token: 'geraet-1', data: { title: 'Auftrag fertig', event: 'completed', category: 'run-completed', link: 'https://app.example/agentix/#/chat/c9' } });
    expect(message.data.body).toMatch(/ist abgeschlossen\. (\d+ Prüfung(en)? bestanden, keine Fehler|Keine automatische Prüfung möglich)/);
    expect(result.output).toContain('Push gesendet (run-completed) an 1 Gerät(e)');
    // Verlauf: jede Benachrichtigung wird festgehalten (auch für die Anzeige in der App)
    const history = (await env.repo.store.get<{ items: Array<{ category: string; sent: number }> }>(env.repo.path('meta', 'notifications')))!.data.items;
    expect(history[0]).toMatchObject({ category: 'run-completed', sent: 1 });
    expect(result.output).not.toContain('PRIVATE KEY');
    await model.close();
  }, 90_000);

  it('GitHub App: fremdes Repository mit kurzlebigem Installations-Token statt persönlichem Token', async () => {
    const env = await makeEnv('ghapp'); cleanups.push(env.cleanup);
    const server = path.join(env.tmp, 'server');
    for (const [owner, name] of [['ich', 'worker'], ['andere', 'projekt']]) {
      const src = path.join(env.tmp, `src-${name}`); await fs.mkdir(src, { recursive: true });
      gitIn(src, 'init', '-q', '-b', 'main'); await fs.writeFile(path.join(src, 'README.md'), name); gitIn(src, 'add', '.'); gitIn(src, 'commit', '-q', '-m', 'init');
      await fs.mkdir(path.join(server, owner), { recursive: true }); gitIn(env.tmp, 'clone', '-q', '--bare', src, path.join(server, owner, `${name}.git`));
    }
    await fs.rm(env.workspace, { recursive: true, force: true }); gitIn(env.tmp, 'clone', '-q', path.join(server, 'ich', 'worker.git'), env.workspace);
    const api = await mock((method, url) => (method === 'GET' && url === '/repos/andere/projekt/installation' ? { status: 200, body: { id: 5 } } : method === 'POST' && url === '/app/installations/5/access_tokens' ? { status: 201, body: { token: 'ghs_kurzlebig123', expires_at: 'x', permissions: {} } } : { status: 404, body: {} }));
    const model = await startScriptedModel((messages) => (toolResults(messages).some((result) => result.call?.name === 'read_file') ? { text: 'Gelesen.' } : { calls: [{ name: 'read_file', args: { path: 'README.md' } }] }), { models: ['m1'] });
    const run = await seed(env.repo, { providers: [{ id: 'custom_g', templateId: 'custom', label: 'G', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_G_API_KEY' }], models: [testModel('custom_g', 'm1')], run: { title: 'Lesen', prompt: 'Lies README.md.', repo: { owner: 'andere', name: 'projekt', baseBranch: 'main', workBranch: 'agentix/app-test' } } });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_G_API_KEY: 'x', GITHUB_TOKEN: 'worker-token', GITHUB_REPOSITORY: 'ich/worker', GITHUB_SERVER_URL: `file://${server}`, GITHUB_API_URL: api.url, AGENTIX_GH_APP_ID: '42', AGENTIX_GH_APP_KEY: privateKey });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status, state.error ?? '').toBe('completed');
    expect(api.calls.map((call) => `${call.method} ${call.url}`)).toEqual(['GET /repos/andere/projekt/installation', 'POST /app/installations/5/access_tokens']);
    const events = await allEvents(env.repo, run.id);
    expect(events.some((event) => event.title.startsWith('GitHub App: Zugriff auf andere/projekt'))).toBe(true);
    expect(JSON.stringify(events)).not.toContain('ghs_kurzlebig123');
    await model.close();
  }, 90_000);

  it('Desktop-Prüfung meldet ehrlich, was die Umgebung kann, und speichert den Bericht', async () => {
    const env = await makeEnv('desktop'); cleanups.push(env.cleanup);
    // Ohne Paketinstallation (apt-get auf CI-Runnern dauert länger als der Test); die echte Installation prüft der Online-Job.
    const result = await runRunner(env, { AGENTIX_TASK: 'desktop-probe', AGENTIX_DESKTOP_INSTALL: '0' });
    expect(result.code, result.output).toBe(0);
    const report = (await env.repo.store.get<{ capabilities: { ready: boolean; missing: string[] }; test: { ok: boolean; error: string | null } }>(env.repo.path('meta', 'desktop')))!.data;
    expect(typeof report.capabilities.ready).toBe('boolean');
    if (!report.test.ok) expect(report.test.error).toBeTruthy();
    expect(result.output).toMatch(/Desktop-Test: (ok|nicht möglich)/);
  }, 120_000);
});
