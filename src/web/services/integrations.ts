/**
 * Integration Hub in der Web-App: Installation, Schlüssel (verschlüsselter Tresor + GitHub-Secret), Verbindungstests
 * (direkt im Browser für HTTP-Server mit CORS, sonst im Cloud-Worker), Berechtigungen, OAuth-Anmeldung (PKCE) und
 * Suche im offiziellen MCP-Registry. Nichts wird als „verbunden“ angezeigt, was nicht tatsächlich getestet wurde.
 */
import { ADOPTABLE_SECRETS, CATALOG_BY_ID, DEFAULT_SECRET_MAPPING } from '../../core/integrations/catalog';
import { applyConfig, customManifest, requiredSecrets, runnerSecretName } from '../../core/integrations/policy';
import type { InstalledIntegration, IntegrationManifest, McpTransport, PermissionDecision, PermissionLevel } from '../../core/integrations/types';
import { errorMessage } from '../../core/util';
import { db, effectiveSettings, integrations, secrets, setSecret, toast } from '../state';
import { dispatchWorker, githubClient } from './runs';
import { WORKFLOW_FILE } from './github';

/** Name im Tresor bzw. als GitHub-Secret (Runner übernimmt AGENTIX_SECRET_*). */
export const vaultSecretName = (integrationId: string, name: string) => runnerSecretName(integrationId, name);

export function blankInstalled(manifest: IntegrationManifest, catalogId: string | null): InstalledIntegration {
  const now = new Date().toISOString();
  return {
    id: manifest.id, catalogId, manifest, enabled: true, scope: 'user', projectIds: [], config: {}, secretNames: { ...(DEFAULT_SECRET_MAPPING[manifest.id] ?? {}) }, browserSecrets: [],
    policy: {}, toolOverrides: {}, freeConfirmed: manifest.cost.service === 'free' && manifest.cost.software === 'free', status: 'needs-configuration', statusDetail: null, protocol: null, serverInfo: null,
    tools: [], resources: [], prompts: [], lastTest: null, lastConnectedAt: null, lastSuccessAt: null, lastError: null, toolStats: {}, usage: { calls: 0, errors: 0, rateLimited: 0, lastLatencyMs: null, connectedMs: 0 }, installedAt: now, updatedAt: now,
  };
}

/** Firestore speichert für Katalogeinträge nur den Verweis; das Manifest kommt immer aus dem aktuellen Katalog. */
export function manifestOf(item: InstalledIntegration): IntegrationManifest {
  return item.catalogId && CATALOG_BY_ID.has(item.catalogId) ? { ...CATALOG_BY_ID.get(item.catalogId)!, id: item.id } : item.manifest;
}

export async function installIntegration(manifest: IntegrationManifest, catalogId: string | null) {
  const store = db.value; if (!store) throw new Error('Keine Datenbank verbunden.');
  if (manifest.support === 'catalog-only') throw new Error('Dieser Eintrag ist nur eine Information und kann nicht installiert werden.');
  const existing = integrations.value.find((item) => item.id === manifest.id);
  if (existing) return existing;
  const item = blankInstalled(manifest, catalogId);
  try { await store.set(`integrations/${item.id}`, item as unknown as Record<string, unknown>); await adoptSecrets(item); }
  catch (error) {
    if (/permission|insufficient/i.test(errorMessage(error))) throw new Error('Die Datenbank lehnt Integrationen ab: Die Firestore-Regeln sind noch nicht aktualisiert. Einrichtung → Datenbank → „Regeln kopieren“ und in der Firebase-Konsole veröffentlichen.');
    throw error;
  }
  return item;
}

export async function updateIntegration(id: string, patch: Partial<InstalledIntegration> | Record<string, unknown>) {
  await db.value!.update(`integrations/${id}`, { ...patch, updatedAt: new Date().toISOString() });
}

export async function uninstallIntegration(item: InstalledIntegration) {
  await db.value!.delete(`integrations/${item.id}`);
  // Schlüssel im Tresor entfernen (GitHub-Secrets bleiben bestehen, bis sie im Repository gelöscht werden).
  if (secrets.value) for (const name of Object.keys(secrets.value)) if (name.startsWith(vaultSecretName(item.id, ''))) await setSecret(name, null);
}

/** Übernimmt bereits im Tresor vorhandene Schlüssel (z. B. den GitHub-Token aus der Einrichtung). Liefert übernommene Namen. */
export async function adoptSecrets(item: InstalledIntegration): Promise<string[]> {
  const vault = secrets.value; if (!vault) return [];
  const adopted: string[] = [];
  for (const [name, source] of Object.entries(ADOPTABLE_SECRETS[item.catalogId ?? item.id] ?? {})) {
    if (vault[source] && !vault[vaultSecretName(item.id, name)]) { await saveIntegrationSecret(item, name, vault[source]); adopted.push(name); }
  }
  return adopted;
}

/** Speichert einen Schlüssel verschlüsselt im Tresor und – wenn ein Worker eingerichtet ist – als GitHub-Secret. */
export async function saveIntegrationSecret(item: InstalledIntegration, name: string, value: string) {
  const vaultName = vaultSecretName(item.id, name);
  await setSecret(vaultName, value);
  const setup = effectiveSettings.value.github; const client = githubClient();
  let uploaded = false;
  if (setup?.installedAt && client) { await client.setSecret(setup.owner, setup.repo, vaultName, value); uploaded = true; }
  const current = integrations.value.find((entry) => entry.id === item.id) ?? item;
  await updateIntegration(item.id, { browserSecrets: [...new Set([...(current.browserSecrets ?? []), name])], ...(uploaded ? { workerSecrets: [...new Set([...(current.workerSecrets ?? []), name])] } : {}), [`secretNames.${name}`]: vaultName });
}

export function secretValue(item: InstalledIntegration, name: string): string | null {
  const vault = secrets.value; if (!vault) return null;
  const mapped = item.secretNames?.[name];
  return vault[vaultSecretName(item.id, name)] ?? (mapped ? vault[mapped] : null) ?? null;
}

export interface SetupStep { id: string; label: string; state: 'ok' | 'missing' | 'error' | 'pending' | 'skip'; detail: string; action?: 'confirm-cost' | 'config' | 'secret' | 'adopt' | 'oauth' | 'test' | 'unlock' }

/** Einrichtungsstand Schritt für Schritt – ehrlich aus gespeicherten Daten und echten Tests abgeleitet. */
export function setupSteps(item: InstalledIntegration, costAllowed: boolean, costReason: string | null, workerReady: boolean): SetupStep[] {
  const manifest = manifestOf(item);
  const steps: SetupStep[] = [{ id: 'installed', label: 'Installiert', state: 'ok', detail: `${manifest.name} ist in deinem Konto gespeichert.` }];
  steps.push({ id: 'cost', label: 'Kosten geprüft', state: costAllowed ? 'ok' : 'missing', detail: costAllowed ? manifest.cost.notes : costReason ?? 'Bestätigung fehlt', action: costAllowed ? undefined : 'confirm-cost' });
  if (manifest.config.length) {
    const open = manifest.config.filter((field) => field.required && !item.config?.[field.key]);
    steps.push({ id: 'config', label: 'Konfiguration', state: open.length ? 'missing' : 'ok', detail: open.length ? `Fehlt: ${open.map((field) => field.label).join(', ')}` : 'Alle Pflichtfelder ausgefüllt.', action: open.length ? 'config' : undefined });
  }
  const names = requiredSecrets(manifest).filter((name) => manifest.env.find((env) => env.name === name)?.required ?? true);
  if (manifest.auth.type === 'oauth') names.push('OAUTH_TOKENS');
  if (names.length) {
    if (!secrets.value) steps.push({ id: 'vault', label: 'Zugang (Tresor)', state: 'pending', detail: 'Tresor gesperrt – entsperren, um den Zugang zu prüfen.', action: 'unlock' });
    else {
      const missing = names.filter((name) => !secretValue(item, name));
      const adoptable = missing.filter((name) => { const source = ADOPTABLE_SECRETS[item.catalogId ?? item.id]?.[name]; return Boolean(source && secrets.value?.[source]); });
      steps.push({ id: 'vault', label: 'Zugang im Browser', state: missing.length ? 'missing' : 'ok', detail: missing.length ? `Fehlt: ${missing.map((name) => (name === 'OAUTH_TOKENS' ? 'Anmeldung beim Anbieter' : name)).join(', ')}${adoptable.length ? ' – vorhandener Schlüssel kann übernommen werden.' : ''}` : 'Alle Schlüssel verschlüsselt im Tresor.', action: missing.length ? (adoptable.length ? 'adopt' : manifest.auth.type === 'oauth' && missing.includes('OAUTH_TOKENS') ? 'oauth' : 'secret') : undefined });
    }
    const notUploaded = names.filter((name) => !item.workerSecrets?.includes(name));
    steps.push({ id: 'worker', label: 'Zugang im Cloud-Worker', state: !workerReady ? 'skip' : notUploaded.length ? 'missing' : 'ok', detail: !workerReady ? 'Kein Cloud-Worker eingerichtet – nur Browser-Nutzung.' : notUploaded.length ? `Noch nicht an den Worker übertragen: ${notUploaded.join(', ')} – Schlüssel erneut speichern.` : 'Als verschlüsselte GitHub-Secrets hinterlegt.', action: workerReady && notUploaded.length ? 'secret' : undefined });
  }
  const test = item.lastTest;
  steps.push({ id: 'test', label: 'Verbindung getestet', state: !test ? 'pending' : test.ok ? 'ok' : 'error', detail: !test ? 'Noch nicht getestet.' : test.ok ? `${test.message} (${test.where === 'browser' ? 'Browser' : 'Cloud-Worker'})` : diagnose(test.message), action: test?.ok ? undefined : 'test' });
  if (manifest.kind === 'mcp') steps.push({ id: 'tools', label: 'Werkzeuge erkannt', state: item.tools?.length ? 'ok' : 'pending', detail: item.tools?.length ? `${item.tools.length} Werkzeuge für Agenten verfügbar.` : 'Werden beim ersten erfolgreichen Test erkannt.' });
  return steps;
}

/** Verständliche Ursache für typische Fehlermeldungen. */
export function diagnose(message: string) {
  if (/401|unauthori[sz]ed|requires authorization/i.test(message)) return `Der Server verlangt eine Anmeldung, der Schlüssel fehlt oder wurde abgelehnt. Schlüssel prüfen bzw. neu erstellen und speichern. (${message.slice(0, 120)})`;
  if (/403|forbidden/i.test(message)) return `Zugriff verweigert: Der Schlüssel hat nicht die nötigen Rechte. (${message.slice(0, 120)})`;
  if (/CORS|Browser-Verbindungen/i.test(message)) return 'Der Server erlaubt keine Verbindungen direkt aus dem Browser – „Im Worker testen“ verwenden.';
  if (/ENOTFOUND|fetch failed|getaddrinfo|Zeitüberschreitung/i.test(message)) return `Server nicht erreichbar – Adresse prüfen. (${message.slice(0, 120)})`;
  return message;
}

export function missingSetup(item: InstalledIntegration): string[] {
  const manifest = manifestOf(item);
  const missing: string[] = [];
  for (const field of manifest.config) if (field.required && !item.config?.[field.key]) missing.push(field.label);
  for (const name of requiredSecrets(manifest)) {
    const spec = manifest.env.find((env) => env.name === name);
    if ((spec ? spec.required : true) && !item.browserSecrets?.includes(name)) missing.push(name);
  }
  if (manifest.auth.type === 'oauth' && !item.browserSecrets?.includes('OAUTH_TOKENS')) missing.push('OAuth-Anmeldung');
  return missing;
}

function httpTransport(manifest: IntegrationManifest): Extract<McpTransport, { type: 'streamable-http' | 'sse' }> | null {
  const candidates = [manifest.transport, ...(manifest.alternatives ?? [])];
  return (candidates.find((transport) => transport && transport.type !== 'stdio') as Extract<McpTransport, { type: 'streamable-http' | 'sse' }> | undefined) ?? null;
}

function authHeaders(item: InstalledIntegration): Record<string, string> {
  const auth = manifestOf(item).auth;
  const value = (name: string) => secretValue(item, name);
  if (auth.type === 'bearer' && value(auth.secret)) return { Authorization: `Bearer ${value(auth.secret)}` };
  if (auth.type === 'header' && value(auth.secret)) return { [auth.header]: `${auth.prefix ?? ''}${value(auth.secret)}` };
  if (auth.type === 'basic' && value(auth.userSecret) && value(auth.passwordSecret)) return { Authorization: `Basic ${btoa(`${value(auth.userSecret)}:${value(auth.passwordSecret)}`)}` };
  if (auth.type === 'oauth') { try { const tokens = JSON.parse(value('OAUTH_TOKENS') ?? 'null'); if (tokens?.access_token) return { Authorization: `Bearer ${tokens.access_token}` }; } catch { /* keine Tokens */ } }
  return {};
}

/** Verbindungstest direkt im Browser (nur HTTP-Transporte; scheitert bei Servern ohne CORS ehrlich mit Hinweis). */
export async function testInBrowser(item: InstalledIntegration): Promise<{ ok: boolean; message: string }> {
  const manifest = manifestOf(item);
  const transport = httpTransport(manifest);
  if (!transport) return { ok: false, message: 'Dieser Server läuft als lokaler Prozess (stdio) – Test im Cloud-Worker starten.' };
  const started = performance.now();
  try {
    const url = applyConfig(transport.url, item.config ?? {});
    if (/\{\{secret:/.test(url)) return { ok: false, message: 'Die Server-Adresse enthält ein Secret – Test im Cloud-Worker starten.' };
    const { openHttpClient, discover } = await import('../../core/integrations/mcpClient');
    const opened = await openHttpClient({ type: transport.type, url }, { headers: authHeaders(item), timeoutMs: 20_000 });
    const found = await discover(opened.client);
    await opened.client.close().catch(() => undefined);
    const latencyMs = Math.round(performance.now() - started);
    const message = `${found.tools.length} Werkzeuge erkannt · Protokoll ${opened.protocol.version ?? '?'}`;
    await updateIntegration(item.id, { status: 'connected', statusDetail: null, tools: found.tools, resources: found.resources, prompts: found.prompts, protocol: opened.protocol, serverInfo: opened.serverInfo, lastConnectedAt: new Date().toISOString(), lastSuccessAt: new Date().toISOString(), lastTest: { at: new Date().toISOString(), ok: true, where: 'browser', message, latencyMs } });
    return { ok: true, message };
  } catch (error) {
    const raw = errorMessage(error);
    const cors = /Failed to fetch|NetworkError|Load failed|CORS/i.test(raw);
    const auth = /401|403|unauthori[sz]ed|forbidden/i.test(raw);
    const message = cors ? 'Der Server erlaubt keine direkten Browser-Verbindungen (CORS). Bitte „Im Worker testen“ verwenden.' : auth ? `Zugriff verweigert (${raw.slice(0, 160)}). Schlüssel bzw. Anmeldung prüfen.` : raw.slice(0, 400);
    await updateIntegration(item.id, { status: cors ? item.status : auth ? 'needs-configuration' : 'error', statusDetail: message, lastTest: { at: new Date().toISOString(), ok: false, where: 'browser', message, latencyMs: Math.round(performance.now() - started) }, lastError: { at: new Date().toISOString(), message } });
    return { ok: false, message };
  }
}

/** Verbindungstest im Cloud-Worker (stdio-Server, Server ohne CORS): Worker-Sonderaufgabe integration-test:<id>. */
export async function testInWorker(item: InstalledIntegration): Promise<{ ok: boolean; message: string }> {
  const setup = effectiveSettings.value.github; const client = githubClient();
  if (!setup?.installedAt || !client) return { ok: false, message: 'Kein Cloud-Worker eingerichtet bzw. Tresor gesperrt.' };
  await dispatchWorker(null).catch(() => undefined); // gleicht fehlende Secrets ab (ensureWorkerSecrets)
  try {
    await client.dispatch(setup.owner, setup.repo, WORKFLOW_FILE, setup.defaultBranch, { run_id: '', chain: '0', task: `integration-test:${item.id}` });
  } catch (error) {
    const message = errorMessage(error);
    return { ok: false, message: /task/i.test(message) ? 'Der installierte Worker-Workflow kennt Sonderaufgaben noch nicht – unter Einrichtung „Worker installieren“ erneut ausführen.' : message };
  }
  await updateIntegration(item.id, { status: 'connecting', statusDetail: 'Test im Cloud-Worker läuft (Start dauert ca. 30–90 s) …' });
  return { ok: true, message: 'Test im Cloud-Worker gestartet. Das Ergebnis erscheint hier automatisch.' };
}

export async function setPolicy(item: InstalledIntegration, level: PermissionLevel, decision: PermissionDecision) {
  await updateIntegration(item.id, { [`policy.${level}`]: decision });
}

export async function addCustomServer(input: { name: string; description: string; transport: McpTransport; auth: IntegrationManifest['auth']; env?: IntegrationManifest['env']; keywords?: string[] }) {
  const slug = input.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'server';
  let id = `custom-${slug}`; let n = 2;
  while (integrations.value.some((item) => item.id === id)) id = `custom-${slug}-${n++}`;
  const manifest = customManifest({ id, name: input.name, description: input.description || `Eigener MCP-Server ${input.name}`, transport: input.transport, auth: input.auth, env: input.env ?? [] });
  if (input.keywords?.length) manifest.keywords = [...new Set([...manifest.keywords, ...input.keywords])];
  const { validateManifest } = await import('../../core/integrations/policy');
  const errors = validateManifest(manifest);
  if (errors.length) throw new Error(errors.join(' '));
  return installIntegration(manifest, null);
}

// ───────────────────────────── Offizielles MCP-Registry ─────────────────────────────

export interface RegistryEntry { name: string; title: string; description: string; version: string; websiteUrl: string | null; remotes: Array<{ type: string; url: string }>; packages: Array<{ registryType: string; identifier: string; version: string; transport: string }>; publishedAt: string | null }

/** Live-Suche im offiziellen MCP-Registry (registry.modelcontextprotocol.io) – Einträge sind Community-Angaben, ungeprüft. */
export async function searchMcpRegistry(query: string): Promise<RegistryEntry[]> {
  const url = `https://registry.modelcontextprotocol.io/v0.1/servers?search=${encodeURIComponent(query)}&limit=40`;
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`MCP-Registry antwortet mit HTTP ${response.status}`);
  const body = await response.json() as { servers?: Array<{ server: Record<string, any>; _meta?: Record<string, any> }> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return (body.servers ?? []).filter((entry) => entry._meta?.['io.modelcontextprotocol.registry/official']?.isLatest !== false).map(({ server, _meta }) => ({
    name: String(server.name), title: String(server.title ?? server.name), description: String(server.description ?? ''), version: String(server.version ?? ''), websiteUrl: server.websiteUrl ?? null,
    remotes: (server.remotes ?? []).map((remote: { type: string; url: string }) => ({ type: remote.type, url: remote.url })),
    packages: (server.packages ?? []).map((pkg: { registryType: string; identifier: string; version: string; transport?: { type: string } }) => ({ registryType: pkg.registryType, identifier: pkg.identifier, version: pkg.version, transport: pkg.transport?.type ?? 'stdio' })),
    publishedAt: _meta?.['io.modelcontextprotocol.registry/official']?.publishedAt ?? null,
  }));
}

/** Registry-Eintrag als eigene (ungeprüfte) Integration übernehmen – mit fester Paketversion bzw. Remote-URL. */
export async function addFromRegistry(entry: RegistryEntry) {
  const remote = entry.remotes.find((item) => item.type === 'streamable-http' || item.type === 'sse');
  const pkg = entry.packages.find((item) => (item.registryType === 'npm' || item.registryType === 'pypi') && item.transport === 'stdio' && item.version);
  let transport: McpTransport;
  if (remote && !/\{[a-z_]+\}/i.test(remote.url)) transport = { type: remote.type === 'sse' ? 'sse' : 'streamable-http', url: remote.url };
  else if (pkg?.registryType === 'npm') transport = { type: 'stdio', command: 'npx', args: ['-y', `${pkg.identifier}@${pkg.version}`], package: { registry: 'npm', name: pkg.identifier, version: pkg.version }, cwd: 'scratch' };
  else if (pkg?.registryType === 'pypi') transport = { type: 'stdio', command: pkg.identifier, args: [], package: { registry: 'pypi', name: pkg.identifier, version: pkg.version, bin: pkg.identifier }, cwd: 'scratch' };
  else throw new Error('Kein unterstützter Transport (Remote-URL ohne Platzhalter, npm- oder PyPI-Paket) im Registry-Eintrag.');
  const item = await addCustomServer({ name: entry.title, description: `${entry.description} (aus dem MCP-Registry: ${entry.name} ${entry.version})`, transport, auth: { type: 'none' }, keywords: entry.name.split(/[/.-]/).filter((word) => word.length > 3) });
  await updateIntegration(item.id, { 'manifest.verification': 'community', 'manifest.registryName': entry.name, 'manifest.publisher': entry.name.split('/')[0], 'manifest.sources': [{ label: `MCP Registry: ${entry.name}`, url: `https://registry.modelcontextprotocol.io/v0.1/servers?search=${encodeURIComponent(entry.name)}` }] });
  return item;
}

// ───────────────────────────── OAuth (PKCE) ─────────────────────────────

const OAUTH_STATE = 'agentix-oauth';
const redirectUrl = () => `${location.origin}${location.pathname}`;

function oauthProvider(item: InstalledIntegration, serverUrl: string) {
  const key = `${OAUTH_STATE}:${item.id}`;
  const stored = () => { try { return JSON.parse(sessionStorage.getItem(key) ?? '{}'); } catch { return {}; } };
  const save = (patch: Record<string, unknown>) => sessionStorage.setItem(key, JSON.stringify({ ...stored(), ...patch }));
  return {
    get redirectUrl() { return redirectUrl(); },
    get clientMetadata() { return { client_name: 'Agentix', redirect_uris: [redirectUrl()], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    state: () => `${item.id}.${crypto.randomUUID()}`,
    clientInformation: () => stored().client,
    saveClientInformation: (client: unknown) => save({ client }),
    tokens: () => stored().tokens,
    saveTokens: async (tokens: { access_token: string; refresh_token?: string; expires_in?: number }) => {
      save({ tokens });
      const info = stored();
      const payload = { ...tokens, expires_at: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined, client_id: info.client?.client_id, token_endpoint: info.tokenEndpoint, resource: serverUrl };
      await saveIntegrationSecret(item, 'OAUTH_TOKENS', JSON.stringify(payload));
    },
    redirectToAuthorization: (url: URL) => { save({ pending: true, serverUrl }); sessionStorage.setItem(`${OAUTH_STATE}:active`, item.id); location.assign(url.toString()); },
    saveCodeVerifier: (verifier: string) => save({ verifier }),
    codeVerifier: () => stored().verifier,
    saveDiscoveryState: (state: { authorizationServerMetadata?: { token_endpoint?: string } }) => save({ discovery: state, tokenEndpoint: state?.authorizationServerMetadata?.token_endpoint }),
    discoveryState: () => stored().discovery,
  };
}

/** Startet die OAuth-Anmeldung beim MCP-Server (Weiterleitung zum Anbieter, Rückkehr in die App). */
export async function startOAuth(item: InstalledIntegration) {
  const transport = httpTransport(manifestOf(item));
  if (!transport) throw new Error('OAuth ist nur für Remote-Server möglich.');
  const serverUrl = applyConfig(transport.url, item.config ?? {});
  if (!secrets.value) throw new Error('Bitte zuerst den Tresor entsperren – das Token wird verschlüsselt gespeichert.');
  const { auth } = await import('@modelcontextprotocol/client');
  const result = await auth(oauthProvider(item, serverUrl) as never, { serverUrl });
  if (result === 'AUTHORIZED') { toast(`${manifestOf(item).name}: bereits angemeldet.`, 'success'); return; }
}

/** Beim App-Start: Rückkehr vom Anbieter (?code=…&state=…) verarbeiten. */
export async function completeOAuthRedirect(): Promise<string | null> {
  const params = new URLSearchParams(location.search);
  const code = params.get('code'); const state = params.get('state');
  const active = sessionStorage.getItem(`${OAUTH_STATE}:active`);
  if (!code || !active) return null;
  const item = integrations.value.find((entry) => entry.id === active);
  history.replaceState(null, '', `${location.pathname}#/integrations/${active}`);
  sessionStorage.removeItem(`${OAUTH_STATE}:active`);
  if (!item || (state && !state.startsWith(`${active}.`))) { toast('OAuth-Rückkehr passt zu keiner Integration.', 'error'); return null; }
  try {
    const stored = JSON.parse(sessionStorage.getItem(`${OAUTH_STATE}:${item.id}`) ?? '{}');
    const { auth } = await import('@modelcontextprotocol/client');
    await auth(oauthProvider(item, stored.serverUrl) as never, { serverUrl: stored.serverUrl, authorizationCode: code });
    toast(`${manifestOf(item).name}: Anmeldung erfolgreich – Token verschlüsselt gespeichert.`, 'success');
    await testInBrowser(integrations.value.find((entry) => entry.id === item.id) ?? item);
    return item.id;
  } catch (error) { toast(`Anmeldung fehlgeschlagen: ${errorMessage(error)}`, 'error'); return item.id; }
}
