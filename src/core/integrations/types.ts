/**
 * Integrations-SDK: einheitliches Manifest für MCP-Server, API-Integrationen und native Werkzeuge.
 * Ein Manifest beschreibt Metadaten, Transport, Authentifizierung, Werkzeuge, Berechtigungen, Konfiguration,
 * Ressourcenbedarf, Health Check und Kostenmodell. Katalogeinträge und eigene Server nutzen dasselbe Format.
 */

export const MANIFEST_VERSION = 'agentix.integration/v1';

export type IntegrationKind = 'mcp' | 'api' | 'native';
/** official: vom Hersteller selbst betrieben/veröffentlicht · verified: von Agentix getestet · community: Dritte, ungeprüft · custom: vom Nutzer hinzugefügt */
export type Verification = 'official' | 'verified' | 'community' | 'custom';
export type IntegrationCategory = 'development' | 'cloud-storage' | 'design-media' | 'project-management' | 'communication' | 'automation' | 'research' | 'data';
export type PermissionLevel = 'read' | 'write' | 'execute' | 'delete' | 'admin';
export const PERMISSION_LEVELS: PermissionLevel[] = ['read', 'write', 'execute', 'delete', 'admin'];
export type PermissionDecision = 'auto' | 'approval' | 'blocked';

export type McpTransport =
  | { type: 'streamable-http'; url: string; headers?: Record<string, string> }
  | { type: 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args: string[]; package?: { registry: 'npm' | 'pypi' | 'oci'; name: string; version: string; bin?: string } | null; cwd?: 'workspace' | 'scratch' };

export type AuthSpec =
  | { type: 'none' }
  | { type: 'bearer'; secret: string; label: string; signupUrl?: string | null }
  | { type: 'header'; header: string; secret: string; label: string; prefix?: string | null; signupUrl?: string | null }
  | { type: 'basic'; userSecret: string; passwordSecret: string; label: string; signupUrl?: string | null }
  | { type: 'query'; param: string; secret: string; label: string; signupUrl?: string | null }
  | { type: 'oauth'; scopes?: string[]; note?: string | null };

export interface EnvVarSpec { name: string; description: string; secret: boolean; required: boolean; example?: string }

export interface ApiOperation {
  name: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Pfad relativ zur Basis-URL; Platzhalter {param} werden aus den Argumenten ersetzt. */
  path: string;
  level: PermissionLevel;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /** Argumente, die als Query-Parameter gesendet werden. */
  query?: string[];
  /** Argumente, die als JSON-Body gesendet werden (Standard: alle übrigen bei POST/PUT/PATCH). */
  body?: string[] | 'rest';
  /** GraphQL: feste Abfrage; Argumente werden als Variablen übergeben. */
  graphql?: string;
}

export interface CostModel {
  /** Ist die Software selbst kostenlos (Open Source / kostenlos nutzbar)? */
  software: 'free' | 'paid' | 'unknown';
  /** Wer betreibt den Server? */
  serverOperation: 'runner' | 'vendor-hosted' | 'user-hosted' | 'none';
  /** Kosten des angebundenen Dienstes / der API. */
  service: 'free' | 'free-tier' | 'paid' | 'unknown';
  notes: string;
  sources: Array<{ label: string; url: string }>;
}

export interface IntegrationManifest {
  manifestVersion: typeof MANIFEST_VERSION;
  id: string;
  name: string;
  description: string;
  publisher: string;
  category: IntegrationCategory;
  tags: string[];
  kind: IntegrationKind;
  verification: Verification;
  /** Eintrag im offiziellen MCP-Registry (registry.modelcontextprotocol.io), falls vorhanden. */
  registryName?: string | null;
  version: string;
  sources: Array<{ label: string; url: string }>;
  docsUrl: string | null;
  lastVerified: string;
  /** Wo kann die Integration laufen? runner = Cloud-Worker (stdio, Pakete), browser = direkt aus der App (HTTP mit CORS). */
  runtime: Array<'runner' | 'browser'>;
  transport: McpTransport | null;
  /** Alternative Transporte (z. B. Remote-Server des Herstellers neben lokalem Paket). */
  alternatives?: McpTransport[];
  auth: AuthSpec;
  env: EnvVarSpec[];
  /** Nutzerkonfiguration ohne Geheimnisse (z. B. Instanz-URL). Platzhalter {{name}} in URL/Argumenten. */
  config: Array<{ key: string; label: string; required: boolean; placeholder?: string; pattern?: string }>;
  /** Statische Werkzeuge (API/native); MCP-Werkzeuge werden dynamisch erkannt. */
  operations?: ApiOperation[];
  baseUrl?: string | null;
  /** Native Werkzeuge der Plattform, die diese Integration abdecken. */
  nativeTools?: string[];
  /** Standard-Berechtigungen je Stufe (Nutzer kann je Integration ändern). */
  defaultPolicy: Partial<Record<PermissionLevel, PermissionDecision>>;
  resources: { network: string[]; requires: string[]; notes: string | null };
  healthCheck: { type: 'list-tools' | 'ping' | 'http-get' | 'native'; path?: string };
  cost: CostModel;
  /** Konkrete Einrichtungsschritte (Weboberfläche des Anbieters). */
  setup: string[];
  /** Ehrliche Einordnung der Unterstützung in Agentix. */
  support: 'ready' | 'needs-own-instance' | 'needs-app-registration' | 'catalog-only';
  supportNote: string | null;
  /** Begriffe, an denen der Supervisor den Bedarf einer Aufgabe erkennt. */
  keywords: string[];
}

export type IntegrationStatus = 'not-installed' | 'needs-configuration' | 'connecting' | 'connected' | 'degraded' | 'rate-limited' | 'offline' | 'error';
export const STATUS_LABEL: Record<IntegrationStatus, string> = {
  'not-installed': 'Nicht installiert', 'needs-configuration': 'Konfiguration nötig', connecting: 'Verbindet …', connected: 'Verbunden', degraded: 'Eingeschränkt', 'rate-limited': 'Rate Limit', offline: 'Offline', error: 'Fehler',
};

export interface DiscoveredTool {
  name: string;
  title?: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; title?: string } | null;
  level: PermissionLevel;
}

/** Firestore: users/{uid}/integrations/{id} – keine Geheimnisse, nur Namen der Secrets. */
export interface InstalledIntegration {
  id: string;
  catalogId: string | null;
  manifest: IntegrationManifest;
  enabled: boolean;
  scope: 'user' | 'project';
  projectIds: string[];
  config: Record<string, string>;
  /** Zuordnung Secret-Platzhalter → Name des GitHub-Actions-Secrets (Runner) */
  secretNames: Record<string, string>;
  /** Geheimnis liegt (zusätzlich) im verschlüsselten Browser-Tresor. */
  browserSecrets: string[];
  /** Secrets, die erfolgreich als GitHub-Actions-Secret für den Worker hochgeladen wurden. */
  workerSecrets?: string[];
  /** Nutzerentscheidung je Stufe; überschreibt manifest.defaultPolicy. */
  policy: Partial<Record<PermissionLevel, PermissionDecision>>;
  /** Einzelne Werkzeuge gezielt sperren/freigeben. */
  toolOverrides: Record<string, PermissionDecision>;
  /** Nutzer bestätigt: kostenlose Nutzung ohne Zahlungsmethode (Zero-Cost). */
  freeConfirmed: boolean;
  status: IntegrationStatus;
  statusDetail: string | null;
  protocol: { version: string | null; era: 'modern' | 'legacy' | null } | null;
  serverInfo: { name: string; version: string } | null;
  tools: DiscoveredTool[];
  resources: Array<{ uri: string; name: string; mimeType?: string | null }>;
  prompts: Array<{ name: string; description?: string | null }>;
  lastTest: { at: string; ok: boolean; where: 'browser' | 'runner'; message: string; latencyMs: number | null } | null;
  lastConnectedAt: string | null;
  lastSuccessAt: string | null;
  lastError: { at: string; message: string } | null;
  toolStats: Record<string, { calls: number; errors: number; lastSuccessAt: string | null; lastError: string | null }>;
  usage: { calls: number; errors: number; rateLimited: number; lastLatencyMs: number | null; connectedMs: number };
  installedAt: string;
  updatedAt: string;
}

export interface RegistryTool {
  /** Eindeutige ID: native:<name> | mcp:<integration>:<tool> | api:<integration>:<operation> */
  id: string;
  /** Für das Modell sichtbarer Name (≤ 64 Zeichen, [a-zA-Z0-9_-]). */
  name: string;
  label: string;
  description: string;
  origin: IntegrationKind;
  integrationId: string | null;
  integrationName: string | null;
  schema: Record<string, unknown>;
  level: PermissionLevel;
  decision: PermissionDecision;
  available: boolean;
  unavailableReason: string | null;
  lastSuccessAt: string | null;
  errors: string[];
  annotations?: DiscoveredTool['annotations'];
}
