/** Web-Push-Versand, GitHub-App-Tokens und Desktop-Erkennung – gegen lokale Ersatzserver, echte Kryptografie. */
import { createServer } from 'node:http';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FileStore } from '../../runner/store/fileStore';
import { Repo } from '../../runner/repo';
import { appJwt, installationToken } from '../../runner/githubApp';
import { googleAccessToken, sendPush, signJwt, tokenKey } from '../../runner/push';
import { probeDesktop, XvfbBackend, type Exec } from '../../runner/desktop';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const decode = (part: string) => JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
const verify = (jwt: string) => { const [h, b, sig] = jwt.split('.'); const verifier = createVerify('RSA-SHA256'); verifier.update(`${h}.${b}`); return verifier.verify(publicKey, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64')); };

const servers: Array<{ close: () => void }> = [];
afterAll(() => servers.forEach((server) => server.close()));
async function mock(handler: (method: string, url: string, body: string, headers: Record<string, string | string[] | undefined>) => { status: number; body: unknown }) {
  const calls: Array<{ method: string; url: string; body: string; auth?: string }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    calls.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization });
    const reply = handler(req.method!, req.url!, body, req.headers);
    res.writeHead(reply.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, calls };
}

describe('Signaturen', () => {
  it('JWT für Google und GitHub ist korrekt RS256-signiert, mit kurzer Gültigkeit', () => {
    const jwt = signJwt({ iss: 'a@b', aud: 'x' }, privateKey);
    expect(verify(jwt)).toBe(true);
    const app = appJwt('12345', privateKey, 1_000_000);
    expect(verify(app)).toBe(true);
    expect(decode(app.split('.')[1])).toEqual({ iat: 999_940, exp: 1_000_540, iss: '12345' });
  });
});

describe('Web-Push-Versand (FCM HTTP v1)', () => {
  it('holt ein Token nur für firebase.messaging, sendet an alle Geräte und entfernt abgemeldete', async () => {
    const google = await mock((_m, _u, body) => { const assertion = new URLSearchParams(body).get('assertion')!; expect(verify(assertion)).toBe(true); expect(decode(assertion.split('.')[1]).scope).toBe('https://www.googleapis.com/auth/firebase.messaging'); return { status: 200, body: { access_token: 'ya29.test', expires_in: 3600 } }; });
    const fcm = await mock((_m, _u, body) => (JSON.parse(body).message.token === 'tok-weg' ? { status: 404, body: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } } : { status: 200, body: { name: 'projects/p/messages/1' } }));
    process.env.AGENTIX_GOOGLE_TOKEN_URL = `${google.url}/token`; process.env.AGENTIX_FCM_ENDPOINT = fcm.url;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'push-'));
    const repo = new Repo(new FileStore(dir), 'u1');
    await repo.store.commit([{ type: 'set', path: repo.path('meta', 'push'), data: { tokens: { [tokenKey('tok-ok')]: { token: 'tok-ok', createdAt: 'x' }, [tokenKey('tok-weg')]: { token: 'tok-weg', createdAt: 'x' } } } }]);
    const account = { client_email: 'agentix-push@p.iam.gserviceaccount.com', private_key: privateKey, project_id: 'p' };
    const result = await sendPush(repo, 'p', account, { event: 'completed', title: 'Fertig', body: 'Auftrag X', link: 'https://app/#/chat/c1' });
    expect(result).toEqual({ sent: 1, removed: 1, skipped: null });
    expect(fcm.calls[0].url).toBe('/v1/projects/p/messages:send');
    expect(fcm.calls[0].auth).toBe('Bearer ya29.test');
    expect(JSON.parse(fcm.calls[0].body).message.data).toMatchObject({ title: 'Fertig', event: 'completed', link: 'https://app/#/chat/c1' });
    const doc = (await repo.store.get<{ tokens: Record<string, unknown> }>(repo.path('meta', 'push')))!.data;
    expect(Object.values(doc.tokens).filter(Boolean)).toHaveLength(1);
    // abgeschaltetes Ereignis und fehlender Service-Account: nichts wird gesendet
    await repo.store.commit([{ type: 'update', path: repo.path('meta', 'push'), data: { 'prefs.failed': false } }]);
    expect((await sendPush(repo, 'p', account, { event: 'failed', title: 'x', body: 'y' })).skipped).toContain('abgeschaltet');
    expect((await sendPush(repo, 'p', null, { event: 'completed', title: 'x', body: 'y' })).skipped).toContain('Kein Service-Account');
    expect(await googleAccessToken(account)).toBe('ya29.test'); // zwischengespeichert, kein zweiter Abruf
    expect(google.calls).toHaveLength(1);
  });
});

describe('GitHub App: kurzlebige Installations-Tokens', () => {
  it('fordert ein Token nur für das eine Repository mit minimalen Rechten an', async () => {
    const api = await mock((method, url, _body, headers) => {
      expect(verify(String(headers.authorization).replace('Bearer ', ''))).toBe(true);
      if (method === 'GET' && url === '/repos/ich/projekt/installation') return { status: 200, body: { id: 77 } };
      if (method === 'GET') return { status: 404, body: { message: 'Not Found' } };
      return { status: 201, body: { token: 'ghs_kurz', expires_at: '2026-12-02T12:00:00Z', permissions: { contents: 'write' } } };
    });
    const token = await installationToken({ apiUrl: api.url, appId: '9', privateKey, owner: 'ich', repo: 'projekt' });
    expect(token).toMatchObject({ token: 'ghs_kurz', installationId: 77 });
    expect(JSON.parse(api.calls[1].body)).toEqual({ repositories: ['projekt'], permissions: { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read' } });
    await expect(installationToken({ apiUrl: api.url, appId: '9', privateKey, owner: 'ich', repo: 'fremd' })).rejects.toThrow('nicht installiert');
  });
});

describe('Desktop-Steuerung', () => {
  const fake = (present: string[], calls: string[][] = []): Exec => async (command, args) => {
    calls.push([command, ...args]);
    if (command === 'sh') return { exitCode: present.some((name) => args[1] === `command -v ${name}`) ? 0 : 1, stdout: '', stderr: '' };
    if (command === 'nvidia-smi') return { exitCode: 1, stdout: '', stderr: '' };
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  it('erkennt fehlende Bausteine ehrlich und meldet, was zu installieren ist', async () => {
    const none = await probeDesktop(fake([]), {});
    if (process.platform !== 'linux') return;
    expect(none.ready).toBe(false);
    expect(none.missing.join(' ')).toMatch(/Xvfb.*xdotool.*ImageMagick/s);
    expect(none.gpu).toBeNull();
    const all = await probeDesktop(fake(['Xvfb', 'xdotool', 'import']), {});
    expect(all).toMatchObject({ ready: true, backend: 'xvfb', screenshot: 'import' });
  });
  it('Maus und Tastatur nur innerhalb des virtuellen Bildschirms, keine Shell-Einschleusung', async () => {
    const calls: string[][] = [];
    const backend = new XvfbBackend(fake([], calls), { width: 800, height: 600 });
    await backend.click(10, 20, 'right');
    expect(calls.at(-1)).toEqual(['xdotool', 'mousemove', '10', '20', 'click', '3']);
    await expect(backend.click(900, 10)).rejects.toThrow('außerhalb');
    await expect(backend.key('ctrl+c; rm -rf /')).rejects.toThrow('Ungültige Taste');
    await backend.type('Hallo; $(rm -rf /)');
    expect(calls.at(-1)).toEqual(['xdotool', 'type', '--delay', '20', '--', 'Hallo; $(rm -rf /)']);
    await expect(backend.launch('rm -rf /')).rejects.toThrow('Ungültiges Programm');
  });
});
