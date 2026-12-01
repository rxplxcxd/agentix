/**
 * MCP Manager / Integration Hub im Cloud-Worker.
 *
 * Verwaltet alle Integrationen eines Nutzers (MCP über stdio und Streamable HTTP/SSE, API-Adapter, native Werkzeuge),
 * baut die gemeinsame Tool Registry, verbindet bei Bedarf, ruft Werkzeuge mit Timeout, Ausgabelimit, Rate Limit und
 * Verbindungsüberwachung auf, schreibt Status und Nutzung nach Firestore (ohne Geheimnisse) und meldet jeden Aufruf
 * in der Live-Timeline. Werkzeugausgaben externer Server gelten immer als nicht vertrauenswürdige Daten.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { CATALOG_BY_ID } from '../src/core/integrations/catalog';
import { discover, newClient, openHttpClient, redact, renderToolResult, summarizeArgs, withTimeout, type OpenedClient } from '../src/core/integrations/mcpClient';
import { applyConfig, evaluateIntegrationCost, requiredSecrets, runnerSecretName } from '../src/core/integrations/policy';
import { integrationRegistryTools, integrationRelevance, nativeRegistryTools, searchRegistry, selectIntegrationTools, toToolSpec } from '../src/core/integrations/registry';
import type { ApiOperation, InstalledIntegration, IntegrationStatus, McpTransport, RegistryTool } from '../src/core/integrations/types';
import type { UsageLedger } from '../src/core/resources/manager';
import type { ToolSpec } from '../src/core/tools/spec';
import type { CostPolicy } from '../src/core/types';
import { errorMessage, truncate } from '../src/core/util';
import type { EventBus } from './events';
import type { Repo } from './repo';
import { runProcess, which } from './sandbox';
import { assertPublicUrl } from './tools/code';

interface Connection { opened: OpenedClient; connectedAt: number; alive: boolean; stderr: string[] }
interface CallBucket { stamps: number[] }

export interface IntegrationCallContext { agentId: string; taskId: string | null; callId: string; signal: AbortSignal; publishBinary?: (name: string, data: Buffer, mime: string) => Promise<string | null> }

const DEFAULT_CALL_TIMEOUT = 60_000;
const DEFAULT_RATE_PER_MINUTE = 60;
const MAX_OUTPUT = 30_000;

export class IntegrationManager {
  installed: InstalledIntegration[] = [];
  registry: RegistryTool[] = [];
  private connections = new Map<string, Connection>();
  private connecting = new Map<string, Promise<Connection>>();
  private buckets = new Map<string, CallBucket>();
  private dirty = new Set<string>();
  private sessionStart = Date.now();
  private secretValues: string[] = [];

  constructor(private deps: {
    repo: Repo; secrets: Record<string, string>; workspace: string; cacheDir: string; events: EventBus | null; policy: () => CostPolicy;
    ledger: UsageLedger | null; environment: 'runner' | 'local'; projectId: string | null; log?: (message: string) => void;
    /** Nur Tests: Server auf 127.0.0.1 zulassen. */ allowLocalhost?: boolean;
  }) {
    this.secretValues = Object.values(deps.secrets).filter((value) => value && value.length >= 6);
  }

  private get repo() { return this.deps.repo; }
  private emit(event: Parameters<EventBus['emit']>[0]) { this.deps.events?.emit(event); }

  async load(): Promise<InstalledIntegration[]> {
    const docs = await this.repo.store.query<InstalledIntegration>(this.repo.path('integrations')).catch(() => []);
    this.installed = docs.map((doc) => doc.data).filter((item) => item.enabled && (item.scope !== 'project' || (this.deps.projectId && item.projectIds.includes(this.deps.projectId))))
      // Katalogeinträge mit aktuellem Manifest (feste Versionen) – eigene Einträge bleiben unverändert.
      .map((item) => (item.catalogId && CATALOG_BY_ID.has(item.catalogId) ? { ...item, manifest: { ...CATALOG_BY_ID.get(item.catalogId)!, id: item.id } } : item));
    return this.installed;
  }

  byId(id: string) { return this.installed.find((item) => item.id === id) ?? null; }

  // ───────────────────────────── Geheimnisse & Konfiguration ─────────────────────────────

  private secret(item: InstalledIntegration, name: string): string | null {
    const mapped = item.secretNames?.[name];
    const candidates = [mapped, runnerSecretName(item.id, name)].filter(Boolean).map((value) => value!.replace(/^AGENTIX_SECRET_/, ''));
    for (const candidate of candidates) if (this.deps.secrets[candidate]) return this.deps.secrets[candidate];
    return null;
  }

  /** null = nutzbar, sonst Grund (Konfiguration, Secrets, Kosten, Laufzeit). */
  availability(item: InstalledIntegration): string | null {
    const manifest = item.manifest;
    if (manifest.support === 'catalog-only') return 'Nur Katalogeintrag – nicht installierbar.';
    if (!manifest.runtime.includes('runner')) return 'Läuft nicht im Cloud-Worker.';
    const cost = evaluateIntegrationCost(this.deps.policy(), manifest, item.freeConfirmed);
    if (!cost.allowed) return cost.reason ?? 'Kostenprüfung nicht bestanden.';
    for (const field of manifest.config) if (field.required && !item.config?.[field.key]) return `Konfiguration „${field.label}“ fehlt.`;
    for (const name of requiredSecrets(manifest)) {
      const spec = manifest.env.find((env) => env.name === name);
      if ((spec ? spec.required : true) && !this.secret(item, name)) return `Secret ${name} ist im Worker nicht vorhanden (in Agentix unter Integrationen hinterlegen).`;
    }
    if (manifest.kind === 'mcp' && manifest.auth.type === 'oauth' && !this.secret(item, 'OAUTH_TOKENS')) return 'OAuth-Anmeldung fehlt (in der App „Anmelden“ ausführen).';
    return null;
  }

  private resolve(item: InstalledIntegration, text: string, scratch: string): string {
    const withSecrets = text.replace(/\{\{secret:([A-Z0-9_]+)\}\}/g, (_match, name: string) => {
      const value = this.secret(item, name);
      if (!value) throw new Error(`Secret ${name} fehlt.`);
      return value;
    });
    return applyConfig(withSecrets.replace(/\{\{workspace\}\}/g, this.deps.workspace).replace(/\{\{scratch\}\}/g, scratch), item.config ?? {});
  }

  private async authHeaders(item: InstalledIntegration): Promise<{ headers: Record<string, string>; query: Record<string, string> }> {
    const auth = item.manifest.auth;
    const headers: Record<string, string> = {}; const query: Record<string, string> = {};
    if (auth.type === 'bearer') { const value = this.secret(item, auth.secret); if (value) headers.Authorization = `Bearer ${value}`; }
    else if (auth.type === 'header') { const value = this.secret(item, auth.secret); if (value) headers[auth.header] = `${auth.prefix ?? ''}${value}`; }
    else if (auth.type === 'basic') { const user = this.secret(item, auth.userSecret); const pass = this.secret(item, auth.passwordSecret); if (user && pass) headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`; }
    else if (auth.type === 'query') { const value = this.secret(item, auth.secret); if (value) query[auth.param] = value; }
    else if (auth.type === 'oauth') { const token = await this.oauthAccessToken(item); if (token) headers.Authorization = `Bearer ${token}`; }
    // Zusätzliche Query-Secrets (z. B. Trello-Key)
    for (const env of item.manifest.env) if (env.secret && item.manifest.kind === 'api' && /_KEY$/.test(env.name) && auth.type === 'query') { const value = this.secret(item, env.name); if (value) query.key = value; }
    return { headers, query };
  }

  /** OAuth-Token aus dem Browser-Login (verschlüsselt als GitHub-Secret übertragen); bei Ablauf Refresh (Public Client, PKCE). */
  private async oauthAccessToken(item: InstalledIntegration): Promise<string | null> {
    const raw = this.secret(item, 'OAUTH_TOKENS');
    if (!raw) return null;
    let stored: { access_token: string; refresh_token?: string; expires_at?: number; token_endpoint?: string; client_id?: string; resource?: string };
    try { stored = JSON.parse(raw); } catch { return null; }
    if (!stored.expires_at || stored.expires_at > Date.now() + 60_000 || !stored.refresh_token || !stored.token_endpoint || !stored.client_id) return stored.access_token;
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: stored.refresh_token, client_id: stored.client_id, ...(stored.resource ? { resource: stored.resource } : {}) });
    const response = await fetch(stored.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body });
    if (!response.ok) { this.emit({ kind: 'integration', status: 'warning', title: `${item.manifest.name}: OAuth-Token abgelaufen – bitte in der App erneut anmelden.` }); return null; }
    const fresh = await response.json() as { access_token: string };
    this.emit({ kind: 'integration', status: 'info', title: `${item.manifest.name}: Zugriffstoken erneuert (gilt für diese Sitzung).` });
    this.secretValues.push(fresh.access_token);
    return fresh.access_token;
  }

  // ───────────────────────────── Verbindungen ─────────────────────────────

  private scratchDir(item: InstalledIntegration) { return path.join(this.deps.cacheDir, 'mcp-scratch', item.id); }

  /** Bereitet ein PyPI-Paket in einer eigenen virtuellen Umgebung vor (feste Version, Cache). */
  private async pythonCommand(pkg: { name: string; version: string; bin?: string }): Promise<string> {
    const venv = path.join(this.deps.cacheDir, 'mcp-venvs', `${pkg.name}-${pkg.version}`);
    const bin = path.join(venv, 'bin', pkg.bin ?? pkg.name);
    if (await fs.stat(bin).then(() => true, () => false)) return bin;
    this.emit({ kind: 'integration', status: 'info', title: `Installiere ${pkg.name}==${pkg.version} (PyPI) …` });
    await fs.mkdir(path.dirname(venv), { recursive: true });
    const python = (await which('python3')) ?? 'python3';
    const created = await runProcess(python, ['-m', 'venv', venv], { cwd: this.deps.cacheDir, timeoutMs: 120_000 });
    if (created.exitCode !== 0) throw new Error(`venv fehlgeschlagen: ${truncate(created.stderr, 400)}`);
    const installed = await runProcess(path.join(venv, 'bin', 'pip'), ['install', '--disable-pip-version-check', '-q', `${pkg.name}==${pkg.version}`], { cwd: this.deps.cacheDir, timeoutMs: 600_000 });
    if (installed.exitCode !== 0) throw new Error(`pip install ${pkg.name} fehlgeschlagen: ${truncate(installed.stderr, 600)}`);
    return bin;
  }

  private async stdioEnv(item: InstalledIntegration, scratch: string): Promise<Record<string, string>> {
    // Minimale Umgebung: keine Agentix-/GitHub-/Provider-Secrets, nur deklarierte Variablen dieser Integration.
    const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(scratch, 'home'), LANG: 'C.UTF-8', npm_config_cache: path.join(this.deps.cacheDir, 'npm'), npm_config_update_notifier: 'false', npm_config_fund: 'false', PIP_DISABLE_PIP_VERSION_CHECK: '1', PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(this.deps.cacheDir, 'ms-playwright') };
    await fs.mkdir(env.HOME, { recursive: true });
    for (const spec of item.manifest.env) {
      let value = spec.secret ? this.secret(item, spec.name) : (item.config?.[spec.name] ?? (spec.example ? this.resolve(item, spec.example, scratch) : null));
      if (!value) continue;
      // Dienstkonto-JSON als Datei bereitstellen (z. B. GOOGLE_APPLICATION_CREDENTIALS)
      if (spec.secret && value.trim().startsWith('{') && /CREDENTIALS|SERVICE_ACCOUNT/.test(spec.name)) {
        const file = path.join(scratch, `${spec.name.toLowerCase()}.json`);
        await fs.writeFile(file, value, { mode: 0o600 });
        value = file;
      }
      env[spec.name] = value;
    }
    return env;
  }

  private async openStdio(item: InstalledIntegration, transport: Extract<McpTransport, { type: 'stdio' }>): Promise<Connection> {
    const scratch = this.scratchDir(item);
    await fs.mkdir(scratch, { recursive: true });
    let command = transport.command;
    if (transport.package?.registry === 'pypi') command = await this.pythonCommand(transport.package);
    else if (!(await which(command))) throw new Error(`Programm „${command}“ ist im Worker nicht verfügbar.`);
    const args = transport.args.map((arg) => this.resolve(item, arg, scratch));
    const stderr: string[] = [];
    const stdio = new StdioClientTransport({ command, args, env: await this.stdioEnv(item, scratch), cwd: transport.cwd === 'workspace' ? this.deps.workspace : scratch, stderr: 'pipe' });
    stdio.stderr?.on('data', (chunk: Buffer) => { stderr.push(chunk.toString('utf8')); if (stderr.length > 40) stderr.shift(); });
    const client = newClient();
    const firstUse = transport.package && transport.package.registry !== 'oci' ? 180_000 : 90_000;
    try { await withTimeout(client.connect(stdio), firstUse, 'Start des MCP-Servers'); }
    catch (error) { await client.close().catch(() => undefined); throw new Error(`${errorMessage(error)}${stderr.length ? `\nServer-Ausgabe: ${truncate(redact(stderr.join(''), this.secretValues), 1200)}` : ''}`); }
    const opened: OpenedClient = { client, transport: stdio, protocol: { version: client.getNegotiatedProtocolVersion() ?? null, era: (client as unknown as { getProtocolEra?: () => 'modern' | 'legacy' }).getProtocolEra?.() ?? null }, serverInfo: client.getServerVersion() ? { name: client.getServerVersion()!.name, version: client.getServerVersion()!.version } : null, instructions: client.getInstructions() ?? null };
    return { opened, connectedAt: Date.now(), alive: true, stderr };
  }

  private async openHttp(item: InstalledIntegration, transport: Extract<McpTransport, { type: 'streamable-http' | 'sse' }>): Promise<Connection> {
    const scratch = this.scratchDir(item);
    const url = this.resolve(item, transport.url, scratch);
    const local = this.deps.allowLocalhost && /^http:\/\/127\.0\.0\.1:\d+/.test(url);
    if (!local) await assertPublicUrl(url);
    const { headers, query } = await this.authHeaders(item);
    const target = new URL(url);
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    const opened = await openHttpClient({ type: transport.type, url: target.toString() }, { headers: { ...(transport.headers ?? {}), ...headers }, timeoutMs: 45_000 });
    return { opened, connectedAt: Date.now(), alive: true, stderr: [] };
  }

  /** Verbindet (einmal pro Sitzung) und aktualisiert die erkannten Werkzeuge. */
  async connect(id: string): Promise<Connection> {
    const existing = this.connections.get(id);
    if (existing?.alive) return existing;
    const pending = this.connecting.get(id);
    if (pending) return pending;
    const item = this.byId(id);
    if (!item) throw new Error(`Integration ${id} ist nicht installiert.`);
    const promise = (async () => {
      const reason = this.availability(item);
      if (reason) throw new Error(reason);
      const transport = item.manifest.transport;
      if (!transport) throw new Error('Kein MCP-Transport konfiguriert.');
      const started = Date.now();
      this.setStatus(item, 'connecting', null);
      let connection: Connection;
      try {
        connection = transport.type === 'stdio' ? await this.openStdio(item, transport) : await this.openHttp(item, transport);
      } catch (error) {
        const message = redact(errorMessage(error), this.secretValues);
        this.setStatus(item, /429|rate/i.test(message) ? 'rate-limited' : /ECONN|ENOTFOUND|fetch failed|Zeitüberschreitung|offline/i.test(message) ? 'offline' : 'error', message);
        item.lastError = { at: new Date().toISOString(), message: truncate(message, 1500) };
        this.emit({ kind: 'integration', status: 'error', title: `${item.manifest.name}: Verbindung fehlgeschlagen`, detail: truncate(message, 2000), durationMs: Date.now() - started, data: { integration: id } });
        throw new Error(message);
      }
      const client = connection.opened.client;
      // Client.onclose (nicht transport.onclose überschreiben – das SDK braucht seinen eigenen Handler, um offene Anfragen abzubrechen)
      client.onclose = () => { connection.alive = false; if (this.connections.get(id) === connection) { this.setStatus(item, 'offline', 'Verbindung beendet'); this.emit({ kind: 'integration', status: 'warning', title: `${item.manifest.name}: Verbindung getrennt`, data: { integration: id } }); } };
      const found = await discover(client).catch((error) => { throw new Error(`Werkzeugerkennung fehlgeschlagen: ${errorMessage(error)}`); });
      item.tools = found.tools; item.resources = found.resources; item.prompts = found.prompts;
      item.protocol = connection.opened.protocol; item.serverInfo = connection.opened.serverInfo;
      item.lastConnectedAt = new Date().toISOString();
      this.setStatus(item, 'connected', null);
      this.connections.set(id, connection);
      this.rebuildIntegration(item);
      this.emit({ kind: 'integration', status: 'ok', title: `${item.manifest.name} ${item.manifest.kind === 'mcp' ? 'MCP ' : ''}verbunden – ${found.tools.length} Werkzeuge${found.resources.length ? `, ${found.resources.length} Ressourcen` : ''}${found.prompts.length ? `, ${found.prompts.length} Prompts` : ''}`, detail: `Protokoll ${item.protocol?.version ?? '?'} (${item.protocol?.era === 'modern' ? 'ohne Sitzungen, server/discover' : 'initialize-Handshake'})${item.serverInfo ? ` · Server ${item.serverInfo.name} ${item.serverInfo.version}` : ''}`, durationMs: Date.now() - started, data: { integration: id, tools: found.tools.length, protocol: item.protocol } });
      return connection;
    })().finally(() => this.connecting.delete(id));
    this.connecting.set(id, promise);
    return promise;
  }

  private setStatus(item: InstalledIntegration, status: IntegrationStatus, detail: string | null) {
    item.status = status; item.statusDetail = detail ? truncate(detail, 500) : null;
    this.dirty.add(item.id);
  }

  // ───────────────────────────── Registry & Auswahl ─────────────────────────────

  buildRegistry(nativeSpecs: ToolSpec[], nativeAvailable: (spec: ToolSpec) => string | null): RegistryTool[] {
    const tools = nativeRegistryTools(nativeSpecs, nativeAvailable);
    for (const item of this.installed) tools.push(...integrationRegistryTools(item, this.availability(item)));
    this.registry = tools;
    return tools;
  }

  private rebuildIntegration(item: InstalledIntegration) {
    this.registry = [...this.registry.filter((tool) => tool.integrationId !== item.id), ...integrationRegistryTools(item, this.availability(item))];
  }

  tool(name: string) { return this.registry.find((tool) => tool.name === name) ?? null; }

  /**
   * Supervisor: Werkzeuge der für die Aufgabe relevanten Integrationen. MCP-Server ohne bekannte Werkzeugliste
   * werden dafür verbunden (Discovery), alle anderen bleiben außerhalb des Modellkontexts.
   */
  async selectFor(taskText: string, options: { explicit?: string[]; maxIntegrations?: number } = {}) {
    const preliminary = selectIntegrationTools(this.installed.filter((item) => this.availability(item) === null), this.registry, taskText, options);
    for (const chosen of preliminary.integrations) {
      const item = this.byId(chosen.id)!;
      if (item.manifest.kind === 'mcp' && !item.tools?.length) await this.connect(item.id).catch(() => undefined);
    }
    const selection = selectIntegrationTools(this.installed.filter((item) => this.availability(item) === null), this.registry, taskText, options);
    return { ...selection, specs: selection.tools.map(toToolSpec) };
  }

  search(query: string) { return searchRegistry(this.registry, query); }

  /** discover_tools: passende, noch nicht verbundene MCP-Server zuerst verbinden (Werkzeugerkennung), dann suchen. */
  async discoverFor(query: string) {
    const candidates = this.installed.filter((item) => item.manifest.kind === 'mcp' && !item.tools?.length && this.availability(item) === null && integrationRelevance(item.manifest, query) > 0);
    await Promise.all(candidates.slice(0, 3).map((item) => this.connect(item.id).catch(() => undefined)));
    return this.search(query);
  }

  // ───────────────────────────── Aufrufe ─────────────────────────────

  private async rateLimit(item: InstalledIntegration) {
    const bucket = this.buckets.get(item.id) ?? { stamps: [] };
    this.buckets.set(item.id, bucket);
    const limit = DEFAULT_RATE_PER_MINUTE;
    const now = Date.now();
    bucket.stamps = bucket.stamps.filter((stamp) => now - stamp < 60_000);
    if (bucket.stamps.length >= limit) {
      const wait = 60_000 - (now - bucket.stamps[0]);
      if (wait > 15_000) { this.setStatus(item, 'rate-limited', `Agentix-Limit ${limit}/min erreicht`); throw new Error(`Rate Limit: höchstens ${limit} Aufrufe pro Minute an ${item.manifest.name}. Erneut versuchen in ${Math.ceil(wait / 1000)} s.`); }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    bucket.stamps.push(Date.now());
  }

  private record(item: InstalledIntegration, tool: string, ok: boolean, latency: number, error: string | null, rateLimited = false) {
    const now = new Date().toISOString();
    const stats = item.toolStats?.[tool] ?? { calls: 0, errors: 0, lastSuccessAt: null, lastError: null };
    stats.calls += 1;
    if (ok) stats.lastSuccessAt = now; else { stats.errors += 1; stats.lastError = error ? truncate(error, 300) : 'Fehler'; }
    item.toolStats = { ...(item.toolStats ?? {}), [tool]: stats };
    item.usage = { calls: (item.usage?.calls ?? 0) + 1, errors: (item.usage?.errors ?? 0) + (ok ? 0 : 1), rateLimited: (item.usage?.rateLimited ?? 0) + (rateLimited ? 1 : 0), lastLatencyMs: latency, connectedMs: item.usage?.connectedMs ?? 0 };
    if (ok) item.lastSuccessAt = now; else item.lastError = { at: now, message: truncate(error ?? 'Fehler', 1500) };
    this.dirty.add(item.id);
    // Ressourcenüberwachung: Integrationsaufrufe im Verbrauchsbuch (Anbieter „int:<id>“).
    void this.deps.ledger?.record({ providerId: `int:${item.id}`, model: tool, at: now, requests: 1, failed: ok ? 0 : 1, rateLimited: rateLimited ? 1 : 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, reasoningTokens: 0, live: null, blockedUntil: null }).catch(() => undefined);
  }

  /** Führt ein Registry-Werkzeug aus (Berechtigung/Freigabe prüft der Orchestrator vorher). */
  async call(tool: RegistryTool, args: Record<string, unknown>, ctx: IntegrationCallContext): Promise<{ content: string; isError: boolean; data: Record<string, unknown> }> {
    const item = tool.integrationId ? this.byId(tool.integrationId) : null;
    if (!item) return { content: 'Fehler: Integration nicht installiert.', isError: true, data: {} };
    const reason = this.availability(item);
    if (reason) return { content: `Fehler: ${item.manifest.name} ist nicht verfügbar: ${reason}`, isError: true, data: {} };
    const toolName = tool.id.split(':').slice(2).join(':');
    const started = Date.now();
    const inputSummary = summarizeArgs(args, this.secretValues);
    this.emit({ kind: 'integration', agentId: ctx.agentId, taskId: ctx.taskId, tool: tool.name, status: 'started', title: `${item.manifest.name}: ${toolName}`, callId: ctx.callId, data: { integration: item.id, tool: toolName, origin: tool.origin, input: inputSummary, trigger: ctx.agentId } });
    try {
      await this.rateLimit(item);
      const result = tool.origin === 'api' ? await this.callApi(item, toolName, args, ctx) : await this.callMcp(item, toolName, args, ctx);
      const latency = Date.now() - started;
      const text = redact(result.text, this.secretValues);
      this.record(item, toolName, !result.isError, latency, result.isError ? truncate(text, 300) : null);
      if (!result.isError && item.status !== 'connected' && item.manifest.kind === 'mcp') this.setStatus(item, 'connected', null);
      this.emit({ kind: 'integration', agentId: ctx.agentId, taskId: ctx.taskId, tool: tool.name, status: result.isError ? 'error' : 'ok', title: `${item.manifest.name}: ${toolName}`, detail: truncate(text, 3000), callId: ctx.callId, durationMs: latency, data: { integration: item.id, tool: toolName, origin: tool.origin, input: inputSummary, trigger: ctx.agentId, files: result.files } });
      return { content: text, isError: result.isError, data: { integration: item.id, tool: toolName, files: result.files } };
    } catch (error) {
      const latency = Date.now() - started;
      const message = redact(errorMessage(error), this.secretValues);
      const rateLimited = /rate limit|429/i.test(message);
      this.record(item, toolName, false, latency, message, rateLimited);
      if (rateLimited) this.setStatus(item, 'rate-limited', message);
      else if (item.manifest.kind === 'mcp' && !this.connections.get(item.id)?.alive) this.setStatus(item, 'offline', message);
      else this.setStatus(item, 'degraded', message);
      this.emit({ kind: 'integration', agentId: ctx.agentId, taskId: ctx.taskId, tool: tool.name, status: 'error', title: `${item.manifest.name}: ${toolName} fehlgeschlagen`, detail: truncate(message, 2000), callId: ctx.callId, durationMs: latency, data: { integration: item.id, tool: toolName, origin: tool.origin, input: inputSummary, trigger: ctx.agentId } });
      return { content: `Fehler bei ${item.manifest.name}/${toolName}: ${message}`, isError: true, data: { integration: item.id, tool: toolName } };
    }
  }

  private async callMcp(item: InstalledIntegration, toolName: string, args: Record<string, unknown>, ctx: IntegrationCallContext) {
    let connection = await this.connect(item.id);
    const invoke = (client: Client) => withTimeout(client.callTool({ name: toolName, arguments: args }, { signal: ctx.signal, timeout: DEFAULT_CALL_TIMEOUT } as never), DEFAULT_CALL_TIMEOUT + 5000, `${item.manifest.name}/${toolName}`);
    let result: Awaited<ReturnType<Client['callTool']>>;
    try { result = await invoke(connection.opened.client); }
    catch (error) {
      // Verbindungsabbruch erkennen und genau einmal neu verbinden
      if (connection.alive && !/closed|disconnect|EPIPE|ECONNRESET|not connected|terminated/i.test(errorMessage(error))) throw error;
      connection.alive = false; this.connections.delete(item.id);
      this.emit({ kind: 'integration', status: 'warning', title: `${item.manifest.name}: Verbindung unterbrochen – verbinde neu`, data: { integration: item.id } });
      connection = await this.connect(item.id);
      result = await invoke(connection.opened.client);
    }
    const rendered = renderToolResult(result as never, MAX_OUTPUT);
    const files: string[] = [];
    for (const [index, binary] of rendered.binaries.entries()) {
      if (!ctx.publishBinary || index > 5) break;
      const ext = binary.mime.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'bin';
      const saved = await ctx.publishBinary(`${item.id}-${toolName}-${Date.now()}-${index}.${ext}`, Buffer.from(binary.base64, 'base64'), binary.mime).catch(() => null);
      if (saved) files.push(saved);
    }
    return { text: rendered.text + (files.length ? `\nGespeichert: ${files.join(', ')}` : ''), isError: rendered.isError, files };
  }

  private async callApi(item: InstalledIntegration, operationName: string, args: Record<string, unknown>, ctx: IntegrationCallContext) {
    const operation = item.manifest.operations?.find((entry) => entry.name === operationName);
    if (!operation) throw new Error(`Operation ${operationName} unbekannt.`);
    const { url, init } = await this.buildApiRequest(item, operation, args);
    const response = await fetch(url, { ...init, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(DEFAULT_CALL_TIMEOUT)]), redirect: 'error' });
    const body = await response.text();
    if (response.status === 429) throw new Error(`HTTP 429 Rate Limit (${item.manifest.name})`);
    const text = `HTTP ${response.status}\n${truncate(body, MAX_OUTPUT)}`;
    return { text, isError: !response.ok, files: [] as string[] };
  }

  async buildApiRequest(item: InstalledIntegration, operation: ApiOperation, args: Record<string, unknown>) {
    const scratch = this.scratchDir(item);
    const base = this.resolve(item, item.manifest.baseUrl ?? '', scratch).replace(/\/$/, '');
    const used = new Set<string>();
    const pathPart = operation.path.replace(/\{([a-zA-Z_]+)\}/g, (_match, key: string) => { used.add(key); const value = args[key]; if (value == null || value === '') throw new Error(`Parameter ${key} fehlt.`); return encodeURIComponent(String(value)); });
    const url = new URL(base + pathPart);
    const local = this.deps.allowLocalhost && url.hostname === '127.0.0.1';
    if (!local) await assertPublicUrl(url.toString());
    for (const key of operation.query ?? []) { used.add(key); if (args[key] != null && args[key] !== '') url.searchParams.set(key, String(args[key])); }
    const { headers, query } = await this.authHeaders(item);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    for (const required of operation.parameters.required ?? []) if (args[required] == null || args[required] === '') throw new Error(`Parameter ${required} fehlt.`);
    const init: RequestInit = { method: operation.method, headers: { Accept: 'application/json', 'User-Agent': 'agentix-integration', ...headers } };
    if (operation.graphql) {
      init.body = JSON.stringify({ query: operation.graphql, variables: args });
      (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    } else if (['POST', 'PUT', 'PATCH'].includes(operation.method)) {
      const keys = Array.isArray(operation.body) ? operation.body : Object.keys(args).filter((key) => !used.has(key));
      if (keys.length) { init.body = JSON.stringify(Object.fromEntries(keys.filter((key) => key in args).map((key) => [key, args[key]]))); (init.headers as Record<string, string>)['Content-Type'] = 'application/json'; }
    }
    return { url: url.toString(), init };
  }

  /** Verbindungstest (Werkzeugerkennung) – z. B. für einen Testlauf aus der App. */
  async test(id: string): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const item = this.byId(id);
    if (!item) return { ok: false, message: 'Nicht installiert.', latencyMs: 0 };
    const started = Date.now();
    try {
      if (item.manifest.kind === 'mcp') { await this.connect(id); item.lastTest = { at: new Date().toISOString(), ok: true, where: 'runner', message: `${item.tools.length} Werkzeuge erkannt`, latencyMs: Date.now() - started }; }
      else if (item.manifest.kind === 'api') {
        const reason = this.availability(item);
        if (reason) throw new Error(reason);
        const probe = item.manifest.operations?.find((operation) => operation.level === 'read' && operation.method === 'GET' && !(operation.parameters.required ?? []).length);
        if (probe) { const result = await this.callApi(item, probe.name, {}, { agentId: 'test', taskId: null, callId: 'test', signal: AbortSignal.timeout(30_000) }); if (result.isError) throw new Error(truncate(result.text, 400)); }
        item.lastTest = { at: new Date().toISOString(), ok: true, where: 'runner', message: probe ? `Testaufruf ${probe.name} erfolgreich` : 'Konfiguration vollständig (keine lesende Testoperation ohne Parameter)', latencyMs: Date.now() - started };
        this.setStatus(item, 'connected', null);
      }
      this.dirty.add(id);
      return { ok: true, message: item.lastTest?.message ?? 'OK', latencyMs: Date.now() - started };
    } catch (error) {
      const message = redact(errorMessage(error), this.secretValues);
      item.lastTest = { at: new Date().toISOString(), ok: false, where: 'runner', message: truncate(message, 800), latencyMs: Date.now() - started };
      this.dirty.add(id);
      return { ok: false, message, latencyMs: Date.now() - started };
    }
  }

  /** Status, erkannte Werkzeuge und Nutzung speichern (eine Schreiboperation je geänderter Integration). */
  async flush() {
    const writes = [];
    for (const id of this.dirty) {
      const item = this.byId(id);
      if (!item) continue;
      const connection = this.connections.get(id);
      const connectedMs = (item.usage?.connectedMs ?? 0) + (connection ? Date.now() - Math.max(connection.connectedAt, this.sessionStart) : 0);
      writes.push({ type: 'update' as const, path: this.repo.path('integrations', id), data: {
        status: item.status, statusDetail: item.statusDetail ?? null, tools: item.tools ?? [], resources: item.resources ?? [], prompts: item.prompts ?? [], protocol: item.protocol ?? null, serverInfo: item.serverInfo ?? null,
        lastConnectedAt: item.lastConnectedAt ?? null, lastSuccessAt: item.lastSuccessAt ?? null, lastError: item.lastError ?? null, lastTest: item.lastTest ?? null, toolStats: item.toolStats ?? {}, usage: { ...(item.usage ?? { calls: 0, errors: 0, rateLimited: 0, lastLatencyMs: null }), connectedMs }, updatedAt: new Date().toISOString(),
      } });
    }
    this.dirty.clear();
    if (writes.length) await this.repo.store.commit(writes).catch((error) => this.deps.log?.(`Integrationsstatus nicht gespeichert: ${errorMessage(error)}`));
  }

  async close() {
    await this.flush();
    for (const [id, connection] of this.connections) {
      connection.alive = false;
      await connection.opened.client.close().catch(() => undefined);
      this.connections.delete(id);
    }
  }
}
