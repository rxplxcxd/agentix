/**
 * Web-Push über Firebase Cloud Messaging (kostenlos, auch im Spark-Tarif). Gesendet wird aus dem Cloud-Worker – der
 * vertrauenswürdigen Umgebung –, weil Agentix bewusst ohne kostenpflichtige Cloud Functions auskommt. Der
 * Service-Account-Schlüssel liegt nur als GitHub-Actions-Secret vor (AGENTIX_FCM_SERVICE_ACCOUNT), nie im Browser
 * oder Repository; Werte werden aus Logs entfernt (EventBus/Runner-Redaction).
 */
import { createHash, createSign } from 'node:crypto';
import type { Repo } from './repo';

export interface ServiceAccount { client_email: string; private_key: string; project_id?: string; token_uri?: string }
export interface PushDoc { tokens?: Record<string, { token: string; createdAt: string; platform?: string }>; prefs?: Partial<Record<PushEvent, boolean>> & Record<string, unknown>; appUrl?: string }
export type PushEvent = 'completed' | 'approval' | 'failed' | 'paused';
export const PUSH_EVENTS: PushEvent[] = ['completed', 'approval', 'failed', 'paused'];

const b64url = (value: Buffer | string) => Buffer.from(value).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** RS256-signiertes JWT (für Google-Service-Accounts und GitHub Apps). */
export function signJwt(claims: Record<string, unknown>, privateKeyPem: string, header: Record<string, unknown> = {}): string {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...header }));
  const body = b64url(JSON.stringify(claims));
  const signer = createSign('RSA-SHA256'); signer.update(`${head}.${body}`);
  return `${head}.${body}.${b64url(signer.sign(privateKeyPem))}`;
}

export function parseServiceAccount(raw: string | undefined | null): ServiceAccount | null {
  if (!raw) return null;
  try { const parsed = JSON.parse(raw) as ServiceAccount; return parsed.client_email && parsed.private_key ? parsed : null; } catch { return null; }
}

let cached: { token: string; until: number; email: string } | null = null;
/** OAuth-Zugriffstoken nur für FCM (Scope firebase.messaging), 55 min zwischengespeichert. */
export async function googleAccessToken(account: ServiceAccount, fetcher: typeof fetch = fetch): Promise<string> {
  if (cached && cached.email === account.client_email && cached.until > Date.now()) return cached.token;
  const now = Math.floor(Date.now() / 1000);
  const tokenUrl = process.env.AGENTIX_GOOGLE_TOKEN_URL || account.token_uri || 'https://oauth2.googleapis.com/token';
  const assertion = signJwt({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: tokenUrl, iat: now, exp: now + 3600 }, account.private_key);
  const response = await fetcher(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  if (!response.ok) throw new Error(`Google-Token abgelehnt (HTTP ${response.status}) – Service-Account prüfen.`);
  const data = await response.json() as { access_token: string; expires_in?: number };
  cached = { token: data.access_token, until: Date.now() + Math.min(55 * 60_000, (data.expires_in ?? 3600) * 1000 - 60_000), email: account.client_email };
  return data.access_token;
}

export const tokenKey = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 32);

export interface PushMessage { event: PushEvent; title: string; body: string; link?: string; tag?: string; category?: string; urgent?: boolean }

/**
 * Sendet an alle registrierten Geräte des Nutzers. Ungültige Tokens (Gerät abgemeldet) werden entfernt.
 * Ohne Service-Account oder ohne Geräte passiert nichts (kein Fehler, keine Kosten).
 */
export async function sendPush(repo: Repo, projectId: string, account: ServiceAccount | null, message: PushMessage, fetcher: typeof fetch = fetch): Promise<{ sent: number; removed: number; skipped: string | null }> {
  if (!account) return { sent: 0, removed: 0, skipped: 'Kein Service-Account hinterlegt' };
  const doc = (await repo.store.get<PushDoc>(repo.path('meta', 'push')).catch(() => null))?.data;
  const tokens = Object.entries(doc?.tokens ?? {}).filter(([, entry]) => entry?.token);
  if (!tokens.length) return { sent: 0, removed: 0, skipped: 'Kein Gerät registriert' };
  // Mit Kategorie hat der Aufrufer bereits entschieden (Kategorien, Ruhezeit, Projekte); sonst ältere Einstellung.
  if (!message.category && doc?.prefs?.[message.event] === false) return { sent: 0, removed: 0, skipped: `Ereignis ${message.event} abgeschaltet` };
  const access = await googleAccessToken(account, fetcher);
  const endpoint = (process.env.AGENTIX_FCM_ENDPOINT || 'https://fcm.googleapis.com').replace(/\/$/, '');
  let sent = 0; const invalid: string[] = [];
  for (const [key, entry] of tokens.slice(0, 20)) {
    const response = await fetcher(`${endpoint}/v1/projects/${encodeURIComponent(account.project_id || projectId)}/messages:send`, {
      method: 'POST', headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token: entry.token, data: { title: message.title.slice(0, 120), body: message.body.slice(0, 400), link: message.link ?? '', tag: message.tag ?? message.event, event: message.event, category: message.category ?? message.event }, webpush: { headers: { Urgency: message.urgent || message.event === 'approval' ? 'high' : 'normal', TTL: '86400' } } } }),
    }).catch(() => null);
    if (response?.ok) sent += 1;
    else if (response && (response.status === 404 || response.status === 400)) {
      const text = await response.text().catch(() => '');
      if (/UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/i.test(text)) invalid.push(key);
    }
  }
  if (invalid.length) await repo.store.commit([{ type: 'update', path: repo.path('meta', 'push'), data: Object.fromEntries(invalid.map((key) => [`tokens.${key}`, null])) }]).catch(() => undefined);
  return { sent, removed: invalid.length, skipped: null };
}
