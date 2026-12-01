/**
 * Berechtigungen, Kostenprüfung, Validierung und Konfigurationsimport für Integrationen.
 */
import type { CostPolicy } from '../types';
import type { AuthSpec, DiscoveredTool, InstalledIntegration, IntegrationManifest, McpTransport, PermissionDecision, PermissionLevel } from './types';
import { MANIFEST_VERSION } from './types';

export const LEVEL_LABEL: Record<PermissionLevel, string> = { read: 'Nur lesen', write: 'Lesen und schreiben', execute: 'Ausführen', delete: 'Löschen', admin: 'Administrative Aktionen' };
export const DECISION_LABEL: Record<PermissionDecision, string> = { auto: 'Automatisch erlaubt', approval: 'Mit Freigabe', blocked: 'Gesperrt' };

/** Sichere Voreinstellung: Lesen automatisch, Schreiben/Ausführen mit Freigabe, Löschen und Admin gesperrt bzw. mit Freigabe. */
export const SAFE_DEFAULT_POLICY: Record<PermissionLevel, PermissionDecision> = { read: 'auto', write: 'approval', execute: 'approval', delete: 'approval', admin: 'blocked' };

/**
 * Leitet die Berechtigungsstufe eines MCP-Werkzeugs ab. Annotationen des Servers sind Hinweise (nicht vertrauenswürdig):
 * Sie können eine Stufe nur verschärfen, nie unter die aus dem Namen erkennbare Stufe absenken.
 */
export function classifyTool(tool: { name: string; description?: string; annotations?: DiscoveredTool['annotations'] }): PermissionLevel {
  const text = `${tool.name} ${tool.annotations?.title ?? ''}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const words = new Set(text.split(' '));
  const has = (...list: string[]) => list.some((word) => words.has(word) || text.includes(`${word} `) || text.startsWith(word));
  let level: PermissionLevel = 'read';
  if (has('admin', 'permission', 'permissions', 'role', 'roles', 'grant', 'revoke', 'invite', 'billing', 'transfer', 'secret', 'secrets', 'token', 'tokens', 'member', 'members')) level = 'admin';
  else if (has('delete', 'remove', 'drop', 'destroy', 'purge', 'truncate', 'archive', 'trash', 'uninstall')) level = 'delete';
  else if (has('run', 'exec', 'execute', 'deploy', 'trigger', 'dispatch', 'start', 'stop', 'restart', 'call', 'invoke', 'eval', 'query', 'sql', 'navigate', 'click', 'type', 'evaluate', 'browser')) level = 'execute';
  else if (has('create', 'update', 'write', 'edit', 'set', 'add', 'post', 'send', 'publish', 'push', 'merge', 'move', 'rename', 'upload', 'comment', 'insert', 'upsert', 'patch', 'put', 'save', 'store', 'assign', 'close', 'reopen', 'fork', 'commit')) level = 'write';
  if (tool.annotations?.destructiveHint === true && (level === 'read' || level === 'write')) level = 'delete';
  if (tool.annotations?.readOnlyHint === false && level === 'read') level = 'write';
  // „query“ bei reinen Lesewerkzeugen (readOnlyHint) bleibt „execute“ – SQL-Abfragen können je nach Server schreiben.
  return level;
}

export function decisionFor(installed: Pick<InstalledIntegration, 'policy' | 'toolOverrides'> & { manifest: Pick<IntegrationManifest, 'defaultPolicy'> }, toolName: string, level: PermissionLevel): PermissionDecision {
  const override = installed.toolOverrides?.[toolName];
  if (override) return override;
  return installed.policy?.[level] ?? installed.manifest.defaultPolicy?.[level] ?? SAFE_DEFAULT_POLICY[level];
}

export interface IntegrationCostDecision { allowed: boolean; reason: string | null; requiresConfirmation: boolean }

/**
 * Zero-Cost-Prüfung: Ein kostenloser MCP-Server bedeutet nicht, dass der angebundene Dienst kostenlos ist.
 * Kostenpflichtige Dienste bleiben im Zero-Cost-Modus gesperrt; kostenlose Kontingente und unbekannte Kosten
 * brauchen die ausdrückliche Bestätigung des Nutzers (ohne hinterlegte Zahlungsmethode).
 */
export function evaluateIntegrationCost(policy: CostPolicy, manifest: IntegrationManifest, freeConfirmed: boolean): IntegrationCostDecision {
  const zero = policy.zeroCostMode || policy.policy === 'FREE_ONLY' || !policy.paidServicesAllowed;
  const cost = manifest.cost;
  if (cost.software === 'paid' || cost.service === 'paid') {
    return zero ? { allowed: false, reason: `Zero-Cost-Modus: ${manifest.name} ist kostenpflichtig (${cost.notes}).`, requiresConfirmation: false } : { allowed: freeConfirmed, reason: freeConfirmed ? null : 'Kostenpflichtig – ausdrückliche Zustimmung nötig.', requiresConfirmation: true };
  }
  if (cost.service === 'free-tier' || cost.service === 'unknown' || cost.software === 'unknown') {
    if (!freeConfirmed) return { allowed: false, reason: `${cost.service === 'free-tier' ? 'Kostenloses Kontingent' : 'Kosten unbekannt'}: bitte bestätigen, dass ${manifest.name} ohne Zahlungsmethode genutzt wird.`, requiresConfirmation: true };
    return { allowed: true, reason: null, requiresConfirmation: true };
  }
  return { allowed: true, reason: null, requiresConfirmation: false };
}

const ID = /^[a-z0-9][a-z0-9-]{1,48}$/;

/** Prüft ein Manifest (Katalog, eigener Server, Import) und liefert verständliche Fehler. */
export function validateManifest(manifest: IntegrationManifest): string[] {
  const errors: string[] = [];
  if (manifest.manifestVersion !== MANIFEST_VERSION) errors.push(`Unbekannte Manifest-Version ${String(manifest.manifestVersion)}.`);
  if (!ID.test(manifest.id ?? '')) errors.push('ID: 2–49 Zeichen, Kleinbuchstaben, Ziffern und Bindestriche.');
  if (!manifest.name?.trim()) errors.push('Name fehlt.');
  if (!['mcp', 'api', 'native'].includes(manifest.kind)) errors.push('Art muss mcp, api oder native sein.');
  if (manifest.kind === 'mcp') {
    if (!manifest.transport) errors.push('MCP-Integration braucht einen Transport.');
    else errors.push(...validateTransport(manifest.transport));
  }
  if (manifest.kind === 'api') {
    if (!manifest.baseUrl || !/^https:\/\//.test(manifest.baseUrl.replace(/\{\{[a-z_]+\}\}/gi, 'x'))) errors.push('API-Integration braucht eine HTTPS-Basis-URL.');
    if (!manifest.operations?.length) errors.push('API-Integration braucht mindestens eine Operation.');
    for (const operation of manifest.operations ?? []) if (!/^[a-z][a-z0-9_]{1,40}$/.test(operation.name)) errors.push(`Operation „${operation.name}“: nur Kleinbuchstaben, Ziffern, Unterstrich.`);
  }
  errors.push(...validateAuth(manifest.auth));
  return errors;
}

function validateTransport(transport: McpTransport): string[] {
  if (transport.type === 'stdio') {
    const errors: string[] = [];
    if (!/^[a-zA-Z0-9._/-]+$/.test(transport.command)) errors.push('Befehl darf nur ein Programmname/Pfad sein (keine Shell).');
    if (['sh', 'bash', 'zsh', 'cmd', 'powershell', 'pwsh'].includes(transport.command.split('/').at(-1) ?? '')) errors.push('Shells sind als MCP-Befehl nicht erlaubt.');
    if (!Array.isArray(transport.args) || transport.args.some((arg) => typeof arg !== 'string')) errors.push('Argumente müssen eine Liste von Texten sein.');
    if (transport.package && !/^[0-9][0-9a-zA-Z.+-]*$/.test(transport.package.version)) errors.push('Paketversion muss fest angegeben sein (kein „latest“).');
    return errors;
  }
  const url = transport.url.replace(/\{\{[a-z_]+\}\}/gi, 'example');
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname))) return ['Server-URL muss HTTPS verwenden.'];
  } catch { return ['Ungültige Server-URL.']; }
  return [];
}

function validateAuth(auth: AuthSpec): string[] {
  if (!auth || !auth.type) return ['Authentifizierung fehlt (type: none, bearer, header, basic, query oder oauth).'];
  const secretOk = (name: string) => /^[A-Z][A-Z0-9_]{1,60}$/.test(name);
  if ((auth.type === 'bearer' || auth.type === 'header' || auth.type === 'query') && !secretOk(auth.secret)) return ['Secret-Name: Großbuchstaben, Ziffern, Unterstrich (z. B. NOTION_TOKEN).'];
  if (auth.type === 'basic' && (!secretOk(auth.userSecret) || !secretOk(auth.passwordSecret))) return ['Secret-Namen für Benutzer/Passwort ungültig.'];
  if (auth.type === 'header' && !/^[A-Za-z0-9-]{2,60}$/.test(auth.header)) return ['Header-Name ungültig.'];
  return [];
}

/** Ersetzt {{config}}-Platzhalter; fehlende Werte → Fehler. */
export function applyConfig(text: string, config: Record<string, string>): string {
  return text.replace(/\{\{([a-z_]+)\}\}/gi, (_match, key: string) => {
    const value = config[key];
    if (value == null || value === '') throw new Error(`Konfiguration „${key}“ fehlt.`);
    return value;
  });
}

/** Namen aller Secrets, die eine Integration benötigt. */
export function requiredSecrets(manifest: IntegrationManifest): string[] {
  const names = new Set<string>();
  const auth = manifest.auth;
  if (auth.type === 'bearer' || auth.type === 'header' || auth.type === 'query') names.add(auth.secret);
  if (auth.type === 'basic') { names.add(auth.userSecret); names.add(auth.passwordSecret); }
  for (const env of manifest.env) if (env.secret) names.add(env.name);
  return [...names];
}

/** Name des GitHub-Secrets im Runner (Präfix sorgt dafür, dass der Runner es annimmt und aus der Umgebung entfernt). */
export const runnerSecretName = (integrationId: string, secret: string) => `AGENTIX_SECRET_INT_${integrationId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_${secret}`;

/** Modellsichtbarer Werkzeugname: mcp__<integration>__<tool> (max. 64 Zeichen, nur [a-zA-Z0-9_-]). */
export function externalToolName(kind: 'mcp' | 'api', integrationId: string, tool: string) {
  const clean = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_');
  const name = `${kind}__${clean(integrationId)}__${clean(tool)}`;
  if (name.length <= 64) return name;
  let hash = 0;
  for (const char of `${integrationId}/${tool}`) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `${name.slice(0, 55)}_${hash.toString(36).slice(0, 8)}`;
}

/**
 * Import einer üblichen MCP-Konfiguration ({"mcpServers": {"name": {command,args,env} | {url,headers}}}).
 * Geheimnisse aus env/headers werden NICHT übernommen, sondern als Secret-Platzhalter angelegt.
 */
export function importMcpConfig(json: string): { manifests: IntegrationManifest[]; secrets: Array<{ integrationId: string; name: string; valueProvided: boolean }>; errors: string[] } {
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch (error) { return { manifests: [], secrets: [], errors: [`Kein gültiges JSON: ${(error as Error).message}`] }; }
  const root = (parsed as { mcpServers?: unknown; servers?: unknown })?.mcpServers ?? (parsed as { servers?: unknown })?.servers;
  if (!root || typeof root !== 'object') return { manifests: [], secrets: [], errors: ['Erwartet {"mcpServers": {…}} oder {"servers": {…}}.'] };
  const manifests: IntegrationManifest[] = []; const secrets: Array<{ integrationId: string; name: string; valueProvided: boolean }> = []; const errors: string[] = [];
  for (const [rawName, raw] of Object.entries(root as Record<string, Record<string, unknown>>)) {
    const id = rawName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
    const env: IntegrationManifest['env'] = [];
    for (const [name, value] of Object.entries((raw.env as Record<string, string>) ?? {})) {
      const secret = /key|token|secret|password|auth/i.test(name);
      env.push({ name: name.toUpperCase().replace(/[^A-Z0-9_]/g, '_'), description: `aus Import (${rawName})`, secret, required: true, example: secret ? undefined : String(value) });
      if (secret) secrets.push({ integrationId: `custom-${id}`, name, valueProvided: Boolean(value) });
    }
    let transport: McpTransport;
    let auth: AuthSpec = { type: 'none' };
    if (typeof raw.url === 'string') {
      const headers = (raw.headers as Record<string, string>) ?? {};
      const authHeader = Object.keys(headers).find((key) => key.toLowerCase() === 'authorization');
      if (authHeader) { auth = { type: 'bearer', secret: 'TOKEN', label: `Token für ${rawName}` }; secrets.push({ integrationId: `custom-${id}`, name: 'TOKEN', valueProvided: true }); }
      transport = { type: raw.type === 'sse' || /\/sse\/?$/.test(raw.url) ? 'sse' : 'streamable-http', url: raw.url };
    } else if (typeof raw.command === 'string') {
      transport = { type: 'stdio', command: raw.command, args: Array.isArray(raw.args) ? raw.args.map(String) : [], package: null, cwd: 'scratch' };
    } else { errors.push(`${rawName}: weder "url" noch "command" angegeben.`); continue; }
    const manifest = customManifest({ id: `custom-${id}`, name: rawName, description: `Importierter MCP-Server „${rawName}“`, transport, auth, env });
    const problems = validateManifest(manifest);
    if (problems.length) { errors.push(`${rawName}: ${problems.join(' ')}`); continue; }
    manifests.push(manifest);
  }
  return { manifests, secrets, errors };
}

export function customManifest(input: { id: string; name: string; description: string; transport: McpTransport; auth: AuthSpec; env?: IntegrationManifest['env']; kind?: 'mcp' | 'api'; baseUrl?: string | null; operations?: IntegrationManifest['operations'] }): IntegrationManifest {
  return {
    manifestVersion: MANIFEST_VERSION, id: input.id, name: input.name, description: input.description, publisher: 'Eigener Eintrag', category: 'development', tags: ['eigener Server'],
    kind: input.kind ?? 'mcp', verification: 'custom', registryName: null, version: '1.0.0', sources: [], docsUrl: null, lastVerified: new Date().toISOString().slice(0, 10),
    runtime: input.transport?.type === 'stdio' ? ['runner'] : ['runner', 'browser'], transport: input.kind === 'api' ? null : input.transport, auth: input.auth, env: input.env ?? [], config: [],
    operations: input.operations, baseUrl: input.baseUrl ?? null,
    defaultPolicy: { ...SAFE_DEFAULT_POLICY }, resources: { network: [], requires: input.transport?.type === 'stdio' ? ['Cloud-Worker'] : [], notes: null }, healthCheck: { type: input.kind === 'api' ? 'http-get' : 'list-tools' },
    cost: { software: 'unknown', serverOperation: input.transport?.type === 'stdio' ? 'runner' : 'user-hosted', service: 'unknown', notes: 'Kosten des Dienstes vom Nutzer zu prüfen.', sources: [] },
    setup: [], support: 'ready', supportNote: null, keywords: input.name.toLowerCase().split(/\W+/).filter((word) => word.length > 3),
  };
}
