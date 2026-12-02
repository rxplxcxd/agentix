/**
 * GitHub App im Worker: kurzlebige Installations-Tokens (1 h) nur für das jeweilige Repository und nur mit den
 * minimal nötigen Rechten – statt eines breit berechtigten persönlichen Tokens. Der private Schlüssel liegt
 * ausschließlich als GitHub-Actions-Secret vor (AGENTIX_GH_APP_KEY) und verlässt den Worker nicht.
 */
import { signJwt } from './push';

export const APP_PERMISSIONS = { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read' } as const;

export function appJwt(appId: string, privateKeyPem: string, nowSeconds = Math.floor(Date.now() / 1000)) {
  // GitHub erlaubt max. 10 min Gültigkeit; 60 s Rückdatierung gegen Uhrabweichung.
  return signJwt({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId }, privateKeyPem);
}

export interface InstallationToken { token: string; expiresAt: string; installationId: number; permissions: Record<string, string> }

export async function installationToken(input: { apiUrl: string; appId: string; privateKey: string; owner: string; repo: string }, fetcher: typeof fetch = fetch): Promise<InstallationToken> {
  const api = input.apiUrl.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${appJwt(input.appId, input.privateKey)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'agentix-worker' };
  const installation = await fetcher(`${api}/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/installation`, { headers });
  if (installation.status === 404) throw new Error(`Die Agentix GitHub App ist für ${input.owner}/${input.repo} nicht installiert. In Agentix: Einstellungen → Erweiterungen → GitHub App → „Repositories freigeben“.`);
  if (!installation.ok) throw new Error(`GitHub App: Installation nicht abrufbar (HTTP ${installation.status}).`);
  const { id } = await installation.json() as { id: number };
  const response = await fetcher(`${api}/app/installations/${id}/access_tokens`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ repositories: [input.repo], permissions: APP_PERMISSIONS }) });
  if (!response.ok) throw new Error(`GitHub App: Token für ${input.owner}/${input.repo} verweigert (HTTP ${response.status}) – Berechtigungen der App prüfen.`);
  const data = await response.json() as { token: string; expires_at: string; permissions: Record<string, string> };
  return { token: data.token, expiresAt: data.expires_at, installationId: id, permissions: data.permissions };
}
