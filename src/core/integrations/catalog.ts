/**
 * Integration Store – kuratierter Katalog (Stand 01.12.2026).
 *
 * Grundlage: offizielles MCP-Registry (registry.modelcontextprotocol.io, Namespace-geprüfte Herausgeber),
 * Herstellerdokumentation und die Paketregister npm/PyPI. Jeder Eintrag nennt seine Quellen.
 * „official“ nur, wenn der Hersteller (bzw. das MCP-Projekt) den Server selbst veröffentlicht.
 * Ein Katalogeintrag ist KEINE Installation – installiert ist erst, was der Nutzer einrichtet und testet.
 */
import { SAFE_DEFAULT_POLICY } from './policy';
import type { ApiOperation, AuthSpec, CostModel, EnvVarSpec, IntegrationCategory, IntegrationManifest, McpTransport, Verification } from './types';
import { MANIFEST_VERSION } from './types';

const VERIFIED = '2026-12-01';
const REGISTRY = (name: string) => ({ label: `MCP Registry: ${name}`, url: `https://registry.modelcontextprotocol.io/v0.1/servers?search=${encodeURIComponent(name.split('/').at(-1) ?? name)}` });
const FREE: CostModel = { software: 'free', serverOperation: 'runner', service: 'free', notes: 'Open Source, läuft im eigenen Cloud-Worker ohne externe Kosten.', sources: [] };

type Base = Omit<IntegrationManifest, 'manifestVersion' | 'lastVerified' | 'defaultPolicy' | 'env' | 'config' | 'tags' | 'runtime' | 'healthCheck' | 'resources' | 'setup' | 'keywords' | 'supportNote'> & Partial<Pick<IntegrationManifest, 'defaultPolicy' | 'env' | 'config' | 'tags' | 'runtime' | 'healthCheck' | 'resources' | 'setup' | 'keywords' | 'supportNote'>>;
function entry(base: Base): IntegrationManifest {
  return {
    manifestVersion: MANIFEST_VERSION, lastVerified: VERIFIED, env: [], config: [], tags: [], setup: [], keywords: [], supportNote: null,
    runtime: base.transport?.type === 'stdio' || base.kind === 'native' ? ['runner'] : ['runner', 'browser'],
    healthCheck: { type: base.kind === 'native' ? 'native' : base.kind === 'api' ? 'http-get' : 'list-tools' },
    resources: { network: [], requires: [], notes: null },
    ...base, defaultPolicy: { ...SAFE_DEFAULT_POLICY, ...(base.defaultPolicy ?? {}) },
  };
}
const npm = (name: string, version: string, args: string[] = [], bin?: string): McpTransport => ({ type: 'stdio', command: 'npx', args: ['-y', `${name}@${version}`, ...args], package: { registry: 'npm', name, version, bin }, cwd: 'scratch' });
const pypi = (name: string, version: string, args: string[] = [], bin = name): McpTransport => ({ type: 'stdio', command: bin, args, package: { registry: 'pypi', name, version, bin }, cwd: 'scratch' });
const remote = (url: string): McpTransport => ({ type: 'streamable-http', url });
const oauth = (note?: string): AuthSpec => ({ type: 'oauth', note: note ?? 'Anmeldung beim Anbieter per OAuth (PKCE) im Browser.' });
const secretEnv = (name: string, description: string, required = true): EnvVarSpec => ({ name, description, secret: true, required });
const native = (id: string, name: string, category: IntegrationCategory, description: string, tools: string[], keywords: string[], requires: string[] = [], verification: Verification = 'verified'): IntegrationManifest => entry({
  id, name, description, publisher: 'Agentix (integriertes Werkzeug)', category, kind: 'native', verification, version: 'integriert', sources: [], docsUrl: null,
  transport: null, auth: { type: 'none' }, nativeTools: tools, cost: FREE, support: 'ready', keywords, resources: { network: [], requires, notes: requires.length ? 'Verfügbarkeit wird vom Worker beim Start gemessen.' : null },
});
const op = (name: string, description: string, method: ApiOperation['method'], path: string, level: ApiOperation['level'], properties: Record<string, unknown>, required: string[] = [], extra: Partial<ApiOperation> = {}): ApiOperation => ({ name, description, method, path, level, parameters: { type: 'object', properties, required }, ...extra });
const s = (description: string) => ({ type: 'string', description });

export const INTEGRATION_CATALOG: IntegrationManifest[] = [
  // ───────────── Entwicklung ─────────────
  entry({
    id: 'github', name: 'GitHub', description: 'Repositories, Issues, Pull Requests, Actions und Code-Suche über den offiziellen GitHub-MCP-Server.', publisher: 'GitHub', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'io.github.github/github-mcp-server', version: '2.3.0',
    sources: [REGISTRY('io.github.github/github-mcp-server'), { label: 'github/github-mcp-server', url: 'https://github.com/github/github-mcp-server' }], docsUrl: 'https://github.com/github/github-mcp-server',
    transport: { type: 'stdio', command: 'docker', args: ['run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', 'ghcr.io/github/github-mcp-server:2.3.0'], package: { registry: 'oci', name: 'ghcr.io/github/github-mcp-server', version: '2.3.0' }, cwd: 'scratch' },
    alternatives: [remote('https://api.githubcopilot.com/mcp/')],
    auth: { type: 'bearer', secret: 'GITHUB_PERSONAL_ACCESS_TOKEN', label: 'GitHub-Token (Fine-grained)', signupUrl: 'https://github.com/settings/personal-access-tokens/new' }, env: [secretEnv('GITHUB_PERSONAL_ACCESS_TOKEN', 'GitHub-Token (Fine-grained) – wird automatisch aus der Einrichtung übernommen')],
    cost: { software: 'free', serverOperation: 'runner', service: 'free', notes: 'MIT-Lizenz; GitHub-API im Rahmen deines Kontos.', sources: [{ label: 'github-mcp-server (MIT)', url: 'https://github.com/github/github-mcp-server' }] },
    resources: { network: ['ghcr.io', 'api.github.com'], requires: ['docker'], notes: 'Docker ist auf GitHub-gehosteten Ubuntu-Workern vorhanden.' },
    setup: ['Installieren – der GitHub-Token aus „Einrichtung → GitHub“ wird automatisch übernommen (Tresor + Worker).', 'Kein Token vorhanden? github.com → Settings → Developer settings → Fine-grained tokens → „Generate new token“: Repository auswählen, Rechte Contents, Issues, Pull requests, Metadata (Read and write).', '„Im Browser testen“ – erwartet: Werkzeuge erkannt.'],
    support: 'ready', tags: ['git', 'code', 'issues'], keywords: ['github', 'pull request', 'issue', 'repository', 'repo', 'actions', 'veröffentlichen', 'publish'], nativeTools: ['git_push', 'github_create_pr', 'github_issue', 'github_search'],
  }),
  entry({
    id: 'gitlab', name: 'GitLab', description: 'GitLab-Projekte, Issues und Merge Requests über den offiziellen GitLab-MCP-Server (Remote).', publisher: 'GitLab', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'com.gitlab/mcp', version: '0.0.1', sources: [REGISTRY('com.gitlab/mcp')], docsUrl: 'https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/',
    transport: remote('https://gitlab.com/api/v4/mcp'), auth: oauth(),
    cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'unknown', notes: 'Version 0.0.1 im Registry; Planvoraussetzungen von GitLab nicht verifiziert – vor Nutzung in der GitLab-Doku prüfen.', sources: [REGISTRY('com.gitlab/mcp')] },
    setup: ['GitLab-Konto auf gitlab.com', 'In Agentix „Mit GitLab anmelden“ (OAuth) und Verbindung testen.'], support: 'ready', supportNote: 'Remote-Server in frühem Stadium (0.0.1).', keywords: ['gitlab', 'merge request'],
  }),
  entry({
    id: 'bitbucket', name: 'Bitbucket Cloud', description: 'Agentix-Adapter für die offizielle Bitbucket-Cloud-REST-API 2.0 (Repositories, Pull Requests). Kein offizieller MCP-Server im Registry gefunden.', publisher: 'Agentix-Adapter für die Atlassian-REST-API', category: 'development', kind: 'api', verification: 'community',
    version: '1.0.0', sources: [{ label: 'Bitbucket Cloud REST API', url: 'https://developer.atlassian.com/cloud/bitbucket/rest/intro/' }], docsUrl: 'https://developer.atlassian.com/cloud/bitbucket/rest/intro/',
    transport: null, baseUrl: 'https://api.bitbucket.org/2.0', auth: { type: 'basic', userSecret: 'BITBUCKET_EMAIL', passwordSecret: 'BITBUCKET_API_TOKEN', label: 'Atlassian-E-Mail + API-Token', signupUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
    operations: [
      op('list_repositories', 'Repositories eines Workspaces auflisten', 'GET', '/repositories/{workspace}', 'read', { workspace: s('Workspace-ID') }, ['workspace']),
      op('list_pull_requests', 'Pull Requests eines Repositories', 'GET', '/repositories/{workspace}/{repo_slug}/pullrequests', 'read', { workspace: s('Workspace'), repo_slug: s('Repository'), state: s('OPEN | MERGED | DECLINED') }, ['workspace', 'repo_slug'], { query: ['state'] }),
      op('get_pull_request', 'Details eines Pull Requests', 'GET', '/repositories/{workspace}/{repo_slug}/pullrequests/{id}', 'read', { workspace: s('Workspace'), repo_slug: s('Repository'), id: s('PR-Nummer') }, ['workspace', 'repo_slug', 'id']),
    ],
    cost: { software: 'free', serverOperation: 'none', service: 'free-tier', notes: 'Bitbucket Free-Plan für kleine Teams.', sources: [{ label: 'Bitbucket Pricing', url: 'https://www.atlassian.com/software/bitbucket/pricing' }] },
    setup: ['API-Token unter id.atlassian.com → Sicherheit → API-Token erstellen.', 'E-Mail und Token in Agentix hinterlegen (verschlüsselt, GitHub-Secret).'], support: 'ready', supportNote: 'Adapter nicht gegen ein echtes Konto getestet.', keywords: ['bitbucket'],
  }),
  entry({
    id: 'filesystem', name: 'Filesystem (MCP-Referenzserver)', description: 'Offizieller Referenzserver des MCP-Projekts für Dateizugriffe, auf den Arbeitsbereich beschränkt. Agentix hat zusätzlich eigene Datei-Werkzeuge.', publisher: 'Model Context Protocol', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-filesystem', version: '2.4.1', sources: [REGISTRY('io.github.modelcontextprotocol/server-filesystem')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    transport: npm('@modelcontextprotocol/server-filesystem', '2.4.1', ['{{workspace}}']), auth: { type: 'none' }, cost: FREE,
    resources: { network: ['registry.npmjs.org'], requires: ['node>=24'], notes: 'Paket verlangt Node 24 (Worker-Workflow nutzt Node 24).' }, support: 'ready', keywords: ['dateien', 'files', 'filesystem', 'ordner'], nativeTools: ['read_file', 'write_file', 'list_files'],
  }),
  entry({
    id: 'git', name: 'Git (MCP-Referenzserver)', description: 'Offizieller Referenzserver für Git-Operationen im Arbeitsbereich.', publisher: 'Model Context Protocol', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-git', version: '2026.11.27', sources: [REGISTRY('io.github.modelcontextprotocol/server-git')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
    transport: pypi('mcp-server-git', '2026.11.27', ['--repository', '{{workspace}}']), auth: { type: 'none' }, cost: FREE, support: 'ready', keywords: ['git', 'commit', 'branch'], nativeTools: ['git_status', 'git_diff', 'git_commit'],
    resources: { network: ['pypi.org'], requires: ['python3'], notes: null },
  }),
  native('docker', 'Docker', 'development', 'Docker-CLI im Cloud-Worker über das Werkzeug „Befehl ausführen“ (Container bauen/starten, Images prüfen). Kein offizieller Docker-MCP-Server im Registry für Headless-Worker.', ['run_command'], ['docker', 'container', 'image'], ['docker']),
  entry({
    id: 'postgresql', name: 'PostgreSQL', description: 'Lesender SQL-Zugriff über den archivierten MCP-Referenzserver. Achtung: vom MCP-Projekt archiviert und ohne Sicherheitsgarantien.', publisher: 'Model Context Protocol (archiviert)', category: 'data', kind: 'mcp', verification: 'community',
    version: '0.6.2', sources: [{ label: 'npm: @modelcontextprotocol/server-postgres (deprecated)', url: 'https://www.npmjs.com/package/@modelcontextprotocol/server-postgres' }, { label: 'servers-archived', url: 'https://github.com/modelcontextprotocol/servers-archived' }], docsUrl: 'https://github.com/modelcontextprotocol/servers-archived',
    transport: npm('@modelcontextprotocol/server-postgres', '0.6.2', ['{{secret:DATABASE_URL}}']), auth: { type: 'none' }, env: [secretEnv('DATABASE_URL', 'postgresql://benutzer:passwort@host:5432/datenbank (vom Worker erreichbar)')],
    defaultPolicy: { execute: 'approval' }, cost: { software: 'free', serverOperation: 'runner', service: 'unknown', notes: 'Kosten hängen von deiner Datenbank ab (z. B. Supabase Free-Plan).', sources: [] },
    support: 'needs-own-instance', supportNote: 'Archiviert und nicht gewartet – nur für unkritische Daten verwenden.', keywords: ['postgres', 'postgresql', 'sql', 'datenbank', 'database', 'schema'],
  }),
  entry({
    id: 'sqlite', name: 'SQLite', description: 'SQLite-Datenbanken im Arbeitsbereich über den archivierten MCP-Referenzserver. Alternativ nativ mit run_python (sqlite3).', publisher: 'Model Context Protocol (archiviert)', category: 'data', kind: 'mcp', verification: 'community',
    version: '2025.4.25', sources: [{ label: 'PyPI: mcp-server-sqlite', url: 'https://pypi.org/project/mcp-server-sqlite/' }, { label: 'servers-archived', url: 'https://github.com/modelcontextprotocol/servers-archived' }], docsUrl: 'https://github.com/modelcontextprotocol/servers-archived',
    transport: pypi('mcp-server-sqlite', '2025.4.25', ['--db-path', '{{workspace}}/{{db_path}}']), auth: { type: 'none' }, config: [{ key: 'db_path', label: 'Pfad der Datenbank im Arbeitsbereich', required: true, placeholder: 'data/app.db', pattern: '^[A-Za-z0-9_./-]+\\.(db|sqlite|sqlite3)$' }],
    defaultPolicy: { execute: 'approval', write: 'approval' }, cost: FREE, support: 'ready', supportNote: 'Archiviert – Agentix empfiehlt für kritische Daten run_python mit sqlite3.', keywords: ['sqlite', 'sql', 'datenbank'], nativeTools: ['run_python'],
  }),
  entry({
    id: 'redis', name: 'Redis', description: 'Offizieller MCP-Server von Redis für Daten und Suche in einer Redis-Datenbank.', publisher: 'Redis', category: 'data', kind: 'mcp', verification: 'official',
    registryName: 'io.github.redis/mcp-redis', version: '0.5.1', sources: [REGISTRY('io.github.redis/mcp-redis'), { label: 'redis/mcp-redis', url: 'https://github.com/redis/mcp-redis' }], docsUrl: 'https://github.com/redis/mcp-redis',
    transport: pypi('redis-mcp-server', '0.5.1', ['--url', '{{secret:REDIS_URL}}']), auth: { type: 'none' }, env: [secretEnv('REDIS_URL', 'redis://benutzer:passwort@host:6379/0 bzw. rediss://… (vom Worker erreichbar)')],
    defaultPolicy: { write: 'approval', delete: 'approval' }, cost: { software: 'free', serverOperation: 'runner', service: 'unknown', notes: 'Kosten hängen von deiner Redis-Instanz ab.', sources: [] }, support: 'needs-own-instance', keywords: ['redis', 'cache', 'key value'],
  }),
  native('browser-automation', 'Browser Automation', 'development', 'Chromium über Playwright: Seiten öffnen, interagieren, Screenshots, Web-Vorschau Desktop/iPhone.', ['browser_open', 'browser_act', 'preview_web'], ['browser', 'webseite', 'screenshot', 'klicken', 'formular'], ['playwright']),
  entry({
    id: 'playwright', name: 'Playwright MCP', description: 'Offizieller Playwright-MCP-Server von Microsoft für Browser-Automatisierung über strukturierte Zugänglichkeits-Snapshots.', publisher: 'Microsoft', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'io.github.microsoft/playwright-mcp', version: '0.0.86', sources: [REGISTRY('io.github.microsoft/playwright-mcp'), { label: 'microsoft/playwright-mcp', url: 'https://github.com/microsoft/playwright-mcp' }], docsUrl: 'https://github.com/microsoft/playwright-mcp',
    transport: npm('@playwright/mcp', '0.0.86', ['--headless', '--isolated', '--output-dir', '{{scratch}}/playwright']), auth: { type: 'none' }, cost: FREE,
    defaultPolicy: { execute: 'auto' }, resources: { network: ['registry.npmjs.org', 'playwright.azureedge.net'], requires: ['node', 'chromium'], notes: 'Lädt bei Bedarf Chromium.' }, support: 'ready', keywords: ['playwright', 'browser', 'e2e', 'webtest'],
  }),

  // ───────────── Cloud & Speicher ─────────────
  entry({
    id: 'google-drive', name: 'Google Drive', description: 'Kein offizieller Google-Drive-MCP-Server im MCP-Registry gefunden; der frühere Referenzserver ist archiviert. Nutzung nur über einen eigenen/Community-Server mit eigener Google-OAuth-App.', publisher: '–', category: 'cloud-storage', kind: 'mcp', verification: 'community',
    version: '–', sources: [{ label: 'servers-archived (gdrive)', url: 'https://github.com/modelcontextprotocol/servers-archived' }], docsUrl: null, transport: null, auth: oauth(), cost: { software: 'unknown', serverOperation: 'none', service: 'free-tier', notes: 'Google Drive kostenlos bis 15 GB.', sources: [] },
    support: 'catalog-only', supportNote: 'Nicht direkt installierbar. Über „Eigener Server“ bzw. Registry-Suche einen Server hinzufügen.', keywords: ['google drive', 'gdrive', 'drive'],
  }),
  entry({
    id: 'dropbox', name: 'Dropbox', description: 'Offizieller Remote-MCP-Server von Dropbox: Dateien und Ordner durchsuchen und lesen.', publisher: 'Dropbox', category: 'cloud-storage', kind: 'mcp', verification: 'official',
    version: 'remote', sources: [{ label: 'Dropbox Help: Remote-MCP-Server verbinden', url: 'https://help.dropbox.com/integrations/connect-dropbox-mcp-server' }], docsUrl: 'https://help.dropbox.com/integrations/connect-dropbox-mcp-server',
    transport: remote('https://mcp.dropbox.com/mcp'), auth: oauth(), cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Dropbox Basic ist kostenlos (begrenzter Speicher).', sources: [] },
    setup: ['Dropbox-Konto', 'In Agentix per OAuth anmelden und Verbindung testen.'], support: 'ready', supportNote: 'Laut Drittquellen Beta-Status.', keywords: ['dropbox'],
  }),
  entry({
    id: 'onedrive', name: 'OneDrive', description: 'Kein offizieller OneDrive-MCP-Server im MCP-Registry gefunden. Microsoft Graph erfordert eine eigene App-Registrierung.', publisher: '–', category: 'cloud-storage', kind: 'mcp', verification: 'community', version: '–', sources: [], docsUrl: 'https://learn.microsoft.com/graph/onedrive-concept-overview',
    transport: null, auth: oauth(), cost: { software: 'unknown', serverOperation: 'none', service: 'free-tier', notes: 'OneDrive Basic kostenlos (5 GB).', sources: [] }, support: 'catalog-only', supportNote: 'Nicht direkt installierbar.', keywords: ['onedrive', 'sharepoint'],
  }),
  entry({
    id: 's3', name: 'S3-kompatible Speicher', description: 'Kein herstellerunabhängiger offizieller S3-MCP-Server im Registry gefunden. Uploads/Downloads sind mit run_command (z. B. aws-CLI im Worker) möglich.', publisher: '–', category: 'cloud-storage', kind: 'mcp', verification: 'community', version: '–', sources: [], docsUrl: null,
    transport: null, auth: { type: 'none' }, cost: { software: 'unknown', serverOperation: 'none', service: 'unknown', notes: 'S3-Speicher ist bei den meisten Anbietern kostenpflichtig oder nur begrenzt kostenlos.', sources: [] }, support: 'catalog-only', supportNote: 'Nicht direkt installierbar.', keywords: ['s3', 'bucket', 'object storage'],
  }),
  entry({
    id: 'firebase', name: 'Firebase', description: 'Offizieller MCP-Server aus den Firebase-Tools: Firestore, Auth, Projekte und Regeln.', publisher: 'Firebase (Google)', category: 'cloud-storage', kind: 'mcp', verification: 'official',
    registryName: 'io.github.firebase/firebase-mcp', version: '14.27.0', sources: [REGISTRY('io.github.firebase/firebase-mcp'), { label: 'Firebase MCP server', url: 'https://firebase.google.com/docs/cli/mcp-server' }], docsUrl: 'https://firebase.google.com/docs/cli/mcp-server',
    transport: npm('firebase-tools', '14.27.0', ['mcp']), auth: { type: 'none' }, env: [{ name: 'GOOGLE_APPLICATION_CREDENTIALS', description: 'Dienstkonto-JSON (wird im Worker als Datei bereitgestellt)', secret: true, required: true }],
    defaultPolicy: { write: 'approval', delete: 'approval', admin: 'blocked' }, cost: { software: 'free', serverOperation: 'runner', service: 'free-tier', notes: 'Spark-Plan kostenlos; Zahlungsmethode im Firebase-Projekt nicht hinterlegen.', sources: [{ label: 'Firebase Pricing', url: 'https://firebase.google.com/pricing' }] },
    setup: ['Google Cloud Console → IAM → Dienstkonten → Schlüssel (JSON) erstellen (nur benötigte Rollen).', 'JSON in Agentix als Secret hinterlegen.'], support: 'ready', keywords: ['firebase', 'firestore'],
  }),
  entry({
    id: 'supabase', name: 'Supabase', description: 'Offizieller Supabase-MCP-Server (Remote): Datenbanken, Projekte, Edge Functions.', publisher: 'Supabase', category: 'cloud-storage', kind: 'mcp', verification: 'official',
    registryName: 'com.supabase/mcp', version: '0.21.0', sources: [REGISTRY('com.supabase/mcp'), { label: 'Supabase MCP', url: 'https://supabase.com/docs/guides/getting-started/mcp' }], docsUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
    transport: remote('https://mcp.supabase.com/mcp'), auth: oauth(), defaultPolicy: { execute: 'approval', write: 'approval', delete: 'approval' },
    cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Supabase Free-Plan.', sources: [{ label: 'Supabase Pricing', url: 'https://supabase.com/pricing' }] }, support: 'ready', keywords: ['supabase', 'postgres', 'datenbank'],
  }),

  // ───────────── Design & Medien ─────────────
  native('blender', 'Blender', 'design-media', 'Blender headless im Cloud-Worker: Szenen per Python-Skript erstellen und mit Cycles rendern. (Der Community-Server „blender-mcp“ setzt eine laufende Blender-Oberfläche voraus und ist im Worker nicht nutzbar.)', ['blender_run', 'blender_render'], ['blender', '3d', 'szene', 'scene', 'render', 'modell'], ['blender']),
  entry({
    id: 'figma', name: 'Figma', description: 'Offizieller Remote-MCP-Server von Figma: Design-Kontext (Frames, Komponenten, Variablen) für die Umsetzung.', publisher: 'Figma', category: 'design-media', kind: 'mcp', verification: 'official',
    registryName: 'com.figma.mcp/mcp', version: '1.0.3', sources: [REGISTRY('com.figma.mcp/mcp')], docsUrl: 'https://help.figma.com/hc/en-us/articles/32132100833559',
    transport: remote('https://mcp.figma.com/mcp'), auth: oauth(), cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'unknown', notes: 'Planvoraussetzungen (Dev-Mode-Sitz) nicht verifiziert – vor Nutzung prüfen.', sources: [] }, support: 'ready', keywords: ['figma', 'design', 'mockup', 'ui'],
  }),
  native('imagemagick', 'ImageMagick', 'design-media', 'ImageMagick über „Befehl ausführen“, sofern im Worker installiert (magick/convert).', ['run_command'], ['imagemagick', 'convert', 'bild'], ['imagemagick']),
  native('ffmpeg', 'FFmpeg', 'design-media', 'Video/Audio konvertieren, Frames extrahieren.', ['ffmpeg'], ['video', 'audio', 'ffmpeg'], ['ffmpeg']),
  native('image-processing', 'Bildverarbeitung', 'design-media', 'Bilder skalieren/konvertieren und Kontaktabzüge erstellen; Ergebnisse in der Galerie.', ['image_process', 'publish_artifact'], ['bild', 'image', 'vorschau', 'thumbnail', 'bildvorschau'], ['ffmpeg']),
  native('asset-management', '3D-Asset-Verwaltung', 'design-media', 'Assets herunterladen, entpacken, prüfen (Prüfsummen), in Blender verarbeiten und als Ergebnis ablegen.', ['download_file', 'archive_extract', 'archive_verify', 'file_info', 'blender_run', 'publish_artifact'], ['asset', 'assets', 'textur', 'gltf', 'fbx', 'obj'], []),

  // ───────────── Projektmanagement ─────────────
  entry({
    id: 'notion', name: 'Notion', description: 'Offizieller Notion-MCP-Server (Remote): Seiten und Datenbanken suchen, lesen und aktualisieren.', publisher: 'Notion', category: 'project-management', kind: 'mcp', verification: 'official',
    registryName: 'com.notion/mcp', version: '1.2.0', sources: [REGISTRY('com.notion/mcp')], docsUrl: 'https://developers.notion.com/docs/mcp',
    transport: remote('https://mcp.notion.com/mcp'), alternatives: [{ type: 'sse', url: 'https://mcp.notion.com/sse' }], auth: oauth(),
    cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Notion Free-Plan.', sources: [] }, support: 'ready', keywords: ['notion', 'wiki', 'dokumentation'],
  }),
  entry({
    id: 'linear', name: 'Linear', description: 'Offizieller Linear-MCP-Server: Issues, Projekte und Dokumente (auch reiner Lesezugang verfügbar).', publisher: 'Linear', category: 'project-management', kind: 'mcp', verification: 'official',
    registryName: 'app.linear/linear', version: '1.0.2', sources: [REGISTRY('app.linear/linear')], docsUrl: 'https://linear.app/docs/mcp',
    transport: remote('https://mcp.linear.app/mcp'), alternatives: [remote('https://mcp.linear.app/mcp/readonly')], auth: oauth(),
    cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Linear Free-Plan.', sources: [] }, support: 'ready', keywords: ['linear', 'issue', 'ticket', 'sprint'],
  }),
  entry({
    id: 'trello', name: 'Trello', description: 'Agentix-Adapter für die offizielle Trello-REST-API (Boards, Karten). Kein offizieller Trello-MCP-Server im Registry gefunden.', publisher: 'Agentix-Adapter für die Trello-REST-API', category: 'project-management', kind: 'api', verification: 'community',
    version: '1.0.0', sources: [{ label: 'Trello REST API', url: 'https://developer.atlassian.com/cloud/trello/rest/' }], docsUrl: 'https://developer.atlassian.com/cloud/trello/guides/rest-api/api-introduction/',
    transport: null, baseUrl: 'https://api.trello.com/1', auth: { type: 'query', param: 'token', secret: 'TRELLO_TOKEN', label: 'Trello-Token (zusätzlich API-Key als Secret TRELLO_KEY)' }, env: [secretEnv('TRELLO_KEY', 'Trello API-Key (Power-Up-Admin-Portal)')],
    operations: [
      op('list_boards', 'Eigene Boards auflisten', 'GET', '/members/me/boards', 'read', {}),
      op('list_cards', 'Karten eines Boards', 'GET', '/boards/{board_id}/cards', 'read', { board_id: s('Board-ID') }, ['board_id']),
      op('create_card', 'Karte anlegen', 'POST', '/cards', 'write', { idList: s('Listen-ID'), name: s('Titel'), desc: s('Beschreibung') }, ['idList', 'name'], { query: ['idList', 'name', 'desc'], body: [] }),
    ],
    cost: { software: 'free', serverOperation: 'none', service: 'free-tier', notes: 'Trello Free-Plan.', sources: [] }, support: 'ready', supportNote: 'Adapter nicht gegen ein echtes Konto getestet.', keywords: ['trello', 'board', 'karte', 'kanban'],
  }),
  entry({
    id: 'atlassian', name: 'Jira & Confluence (Atlassian)', description: 'Offizieller Atlassian-Remote-MCP-Server: Jira-Issues, Confluence-Seiten, Loom.', publisher: 'Atlassian', category: 'project-management', kind: 'mcp', verification: 'official',
    registryName: 'com.atlassian/atlassian-mcp-server', version: '2.0.0', sources: [REGISTRY('com.atlassian/atlassian-mcp-server')], docsUrl: 'https://support.atlassian.com/atlassian-rovo-mcp-server/',
    transport: remote('https://mcp.atlassian.com/v2/mcp'), auth: oauth(), cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Jira/Confluence Free-Plan für kleine Teams.', sources: [] }, support: 'ready', keywords: ['jira', 'confluence', 'atlassian', 'ticket'],
  }),
  entry({
    id: 'asana', name: 'Asana', description: 'Offizieller Asana-MCP-Server (V2, Remote): Aufgaben, Projekte, Workload.', publisher: 'Asana', category: 'project-management', kind: 'mcp', verification: 'official',
    version: 'v2', sources: [{ label: 'Asana: Using Asana’s MCP Server', url: 'https://developers.asana.com/docs/using-asanas-mcp-server' }], docsUrl: 'https://developers.asana.com/docs/using-asanas-mcp-server',
    transport: remote('https://mcp.asana.com/v2/mcp'), auth: oauth(), cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Asana Personal (kostenlos).', sources: [] }, support: 'ready', supportNote: 'Der frühere Endpunkt /sse ist laut Asana abgeschaltet.', keywords: ['asana', 'aufgabe', 'projekt'],
  }),

  // ───────────── Kommunikation ─────────────
  entry({
    id: 'slack', name: 'Slack', description: 'Offizieller Slack-MCP-Server (Remote). Erfordert eine eigene Slack-App mit vertraulichem OAuth und ggf. Admin-Freigabe.', publisher: 'Slack', category: 'communication', kind: 'mcp', verification: 'official',
    version: 'remote', sources: [{ label: 'Slack MCP server overview', url: 'https://docs.slack.dev/ai/slack-mcp-server/' }], docsUrl: 'https://docs.slack.dev/ai/slack-mcp-server/',
    transport: remote('https://mcp.slack.com/mcp'), auth: oauth('Slack verlangt eine registrierte Slack-App (Client-Secret); eine reine Browser-App kann das nicht sicher abbilden.'), defaultPolicy: { write: 'approval' },
    cost: { software: 'free', serverOperation: 'vendor-hosted', service: 'free-tier', notes: 'Slack Free-Plan.', sources: [] }, support: 'needs-app-registration', supportNote: 'Benötigt eigene Slack-App und Admin-Freigabe; ohne Backend mit Client-Secret nicht direkt nutzbar.', keywords: ['slack', 'nachricht', 'channel'],
  }),
  entry({
    id: 'discord', name: 'Discord (Webhook)', description: 'Nachrichten an einen Discord-Kanal über einen Kanal-Webhook senden (offizielle Discord-Webhook-API). Kein offizieller Discord-MCP-Server.', publisher: 'Agentix-Adapter für Discord-Webhooks', category: 'communication', kind: 'api', verification: 'community',
    version: '1.0.0', sources: [{ label: 'Discord: Execute Webhook', url: 'https://discord.com/developers/docs/resources/webhook#execute-webhook' }], docsUrl: 'https://discord.com/developers/docs/resources/webhook',
    transport: null, baseUrl: '{{secret:DISCORD_WEBHOOK_URL}}', auth: { type: 'none' }, env: [secretEnv('DISCORD_WEBHOOK_URL', 'Webhook-URL (Kanal → Einstellungen → Integrationen → Webhooks)')],
    operations: [op('send_message', 'Nachricht in den Kanal senden', 'POST', '', 'write', { content: s('Text (max. 2000 Zeichen)') }, ['content'])],
    defaultPolicy: { write: 'approval' }, cost: { software: 'free', serverOperation: 'none', service: 'free', notes: 'Webhooks sind kostenlos.', sources: [] }, support: 'ready', supportNote: 'Externe Nachrichten werden immer erst nach Freigabe gesendet.', keywords: ['discord'],
  }),
  entry({
    id: 'telegram', name: 'Telegram (Bot API)', description: 'Nachrichten über einen eigenen Telegram-Bot senden und empfangen (offizielle Bot-API). Kein offizieller Telegram-MCP-Server.', publisher: 'Agentix-Adapter für die Telegram Bot API', category: 'communication', kind: 'api', verification: 'community',
    version: '1.0.0', sources: [{ label: 'Telegram Bot API', url: 'https://core.telegram.org/bots/api' }], docsUrl: 'https://core.telegram.org/bots/api',
    transport: null, baseUrl: 'https://api.telegram.org/bot{{secret:TELEGRAM_BOT_TOKEN}}', auth: { type: 'none' }, env: [secretEnv('TELEGRAM_BOT_TOKEN', 'Token von @BotFather')],
    operations: [
      op('get_me', 'Bot-Informationen', 'GET', '/getMe', 'read', {}),
      op('get_updates', 'Neue Nachrichten an den Bot', 'GET', '/getUpdates', 'read', { offset: s('optional Offset') }, [], { query: ['offset'] }),
      op('send_message', 'Nachricht senden', 'POST', '/sendMessage', 'write', { chat_id: s('Chat-ID'), text: s('Text') }, ['chat_id', 'text']),
    ],
    defaultPolicy: { write: 'approval' }, cost: { software: 'free', serverOperation: 'none', service: 'free', notes: 'Bot API kostenlos.', sources: [] }, support: 'ready', keywords: ['telegram', 'bot', 'nachricht'],
  }),
  entry({
    id: 'email', name: 'E-Mail', description: 'Kein offizieller, kostenloser E-Mail-MCP-Server im Registry. Versand erfordert einen eigenen SMTP-/API-Zugang; Agentix sendet keine E-Mails ohne eigenen Server.', publisher: '–', category: 'communication', kind: 'mcp', verification: 'community', version: '–', sources: [], docsUrl: null,
    transport: null, auth: { type: 'none' }, cost: { software: 'unknown', serverOperation: 'none', service: 'unknown', notes: 'Abhängig vom Mail-Anbieter.', sources: [] }, support: 'catalog-only', supportNote: 'Über „Eigener Server“ einen MCP-Server deiner Wahl hinzufügen.', keywords: ['email', 'e-mail', 'mail'],
  }),
  entry({
    id: 'teams', name: 'Microsoft Teams', description: 'Offizieller Microsoft-MCP-Server für Teams (Work IQ / Agent 365) mit Mandanten-URL.', publisher: 'Microsoft', category: 'communication', kind: 'mcp', verification: 'official',
    registryName: 'com.microsoft/workiq-teamsserver', version: '1.0.0', sources: [REGISTRY('com.microsoft/workiq-teamsserver')], docsUrl: null,
    transport: remote('https://agent365.svc.cloud.microsoft/agents/tenants/{{tenant_id}}/servers/mcp_TeamsServer'), auth: oauth(), config: [{ key: 'tenant_id', label: 'Microsoft-365-Mandanten-ID', required: true }],
    cost: { software: 'unknown', serverOperation: 'vendor-hosted', service: 'paid', notes: 'Setzt einen Microsoft-365-Geschäftsmandanten mit Lizenz voraus.', sources: [] }, support: 'needs-app-registration', supportNote: 'Im Zero-Cost-Modus gesperrt.', keywords: ['teams', 'microsoft'],
  }),

  // ───────────── Automatisierung ─────────────
  entry({
    id: 'n8n', name: 'n8n (MCP Server Trigger)', description: 'n8n-Workflows als MCP-Werkzeuge: Der offizielle Knoten „MCP Server Trigger“ stellt eine MCP-URL bereit.', publisher: 'n8n', category: 'automation', kind: 'mcp', verification: 'official',
    version: 'Knoten', sources: [{ label: 'n8n Docs: MCP Server Trigger', url: 'https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-langchain.mcptrigger/' }], docsUrl: 'https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-langchain.mcptrigger/',
    transport: remote('{{mcp_url}}'), auth: { type: 'bearer', secret: 'N8N_MCP_TOKEN', label: 'Bearer-Token des MCP-Trigger-Knotens (falls gesetzt)' }, config: [{ key: 'mcp_url', label: 'Produktions-MCP-URL des Knotens', required: true, placeholder: 'https://n8n.example.com/mcp/…' }],
    defaultPolicy: { execute: 'approval' }, cost: { software: 'free', serverOperation: 'user-hosted', service: 'unknown', notes: 'Selbst gehostet kostenlos (Fair-Code); n8n Cloud ist kostenpflichtig.', sources: [] }, support: 'needs-own-instance', supportNote: 'Deine n8n-Instanz muss aus dem Internet erreichbar sein.', keywords: ['n8n', 'workflow', 'automatisierung'],
  }),
  entry({
    id: 'home-assistant', name: 'Home Assistant', description: 'Die integrierte Home-Assistant-Integration „Model Context Protocol Server“ stellt Assist-Werkzeuge bereit (Geräte steuern, Zustände lesen).', publisher: 'Home Assistant', category: 'automation', kind: 'mcp', verification: 'official',
    version: 'Core-Integration', sources: [{ label: 'Home Assistant: Model Context Protocol Server', url: 'https://www.home-assistant.io/integrations/mcp_server/' }], docsUrl: 'https://www.home-assistant.io/integrations/mcp_server/',
    transport: remote('{{ha_url}}/api/mcp'), auth: { type: 'bearer', secret: 'HA_TOKEN', label: 'Langlebiges Zugriffstoken (Profil → Sicherheit)' }, config: [{ key: 'ha_url', label: 'Öffentliche Home-Assistant-URL', required: true, placeholder: 'https://ha.example.com', pattern: '^https://' }],
    defaultPolicy: { execute: 'approval', write: 'approval' }, cost: { software: 'free', serverOperation: 'user-hosted', service: 'free', notes: 'Open Source, selbst gehostet.', sources: [] },
    setup: ['In Home Assistant: Einstellungen → Geräte & Dienste → „Model Context Protocol Server“ hinzufügen.', 'Profil → Sicherheit → langlebiges Zugriffstoken erstellen.', 'Instanz-URL (HTTPS, aus dem Internet erreichbar) und Token in Agentix eintragen.'],
    support: 'needs-own-instance', supportNote: 'Endpunkt /api/mcp (Streamable HTTP, seit HA 2025.11) laut Community-Quellen – Verbindungstest bestätigt ihn für deine Instanz.', keywords: ['home assistant', 'smart home', 'licht', 'gerät'],
  }),
  entry({
    id: 'webhook', name: 'Webhooks', description: 'Generischer HTTPS-Webhook: JSON an eine eigene URL senden (z. B. Zapier, Make, eigene Dienste).', publisher: 'Agentix', category: 'automation', kind: 'api', verification: 'verified',
    version: '1.0.0', sources: [], docsUrl: null, transport: null, baseUrl: '{{secret:WEBHOOK_URL}}', auth: { type: 'none' }, env: [secretEnv('WEBHOOK_URL', 'Ziel-URL (HTTPS)')],
    operations: [op('send', 'JSON-Daten an den Webhook senden', 'POST', '', 'write', { event: s('Ereignisname'), payload: { type: 'object', description: 'beliebige Daten' } }, ['event'])],
    defaultPolicy: { write: 'approval' }, cost: { software: 'free', serverOperation: 'none', service: 'unknown', notes: 'Abhängig vom Zieldienst.', sources: [] }, support: 'ready', keywords: ['webhook', 'zapier', 'make', 'benachrichtigung'],
  }),
  native('scheduled-tasks', 'Zeitgesteuerte Aufgaben', 'automation', 'Agentix-Automatisierungen: wiederkehrende Aufträge mit Zeitplan (Seite „Automatisierungen“).', [], ['zeitplan', 'täglich', 'wöchentlich', 'cron', 'schedule']),

  // ───────────── Recherche ─────────────
  native('web-search', 'Websuche', 'research', 'Websuche über Wikipedia (ohne Schlüssel) sowie Tavily/Brave/SearXNG mit eigenem Schlüssel.', ['web_search', 'fetch_url'], ['suche', 'recherche', 'search', 'web', 'quellen']),
  native('browser', 'Browser', 'research', 'Seiten in Chromium öffnen und Text/Screenshots erfassen.', ['browser_open'], ['webseite', 'seite öffnen']),
  native('document-search', 'Dokumentensuche', 'research', 'Dateien im Arbeitsbereich durchsuchen und lesen.', ['search_files', 'read_file', 'list_files'], ['dokument', 'pdf', 'datei suchen']),
  native('wikipedia', 'Wikipedia', 'research', 'Wikipedia-Suche ohne Schlüssel (Teil der Websuche).', ['web_search'], ['wikipedia', 'lexikon']),
  entry({
    id: 'fetch', name: 'Fetch (MCP-Referenzserver)', description: 'Offizieller Referenzserver: Webseiten abrufen und als Markdown aufbereiten.', publisher: 'Model Context Protocol', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-fetch', version: '2026.11.27', sources: [REGISTRY('io.github.modelcontextprotocol/server-fetch')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    transport: pypi('mcp-server-fetch', '2026.11.27'), auth: { type: 'none' }, cost: FREE, defaultPolicy: { read: 'auto', execute: 'auto' }, support: 'ready', keywords: ['fetch', 'webseite', 'url', 'markdown'],
    resources: { network: ['*'], requires: ['python3'], notes: 'Ruft beliebige URLs ab – Ergebnisse sind nicht vertrauenswürdige Daten.' },
  }),
  entry({
    id: 'brave-search', name: 'Brave Search', description: 'Offizieller MCP-Server von Brave: Web-, Bild-, Video- und Nachrichtensuche.', publisher: 'Brave', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.brave/brave-search-mcp-server', version: '2.2.0', sources: [REGISTRY('io.github.brave/brave-search-mcp-server')], docsUrl: 'https://github.com/brave/brave-search-mcp-server',
    transport: npm('@brave/brave-search-mcp-server', '2.2.0'), auth: { type: 'none' }, env: [secretEnv('BRAVE_API_KEY', 'Brave Search API-Key')],
    cost: { software: 'free', serverOperation: 'runner', service: 'unknown', notes: 'Kontingente/Preise der Brave Search API vor Nutzung prüfen.', sources: [{ label: 'Brave Search API', url: 'https://brave.com/search/api/' }] }, support: 'ready', keywords: ['brave', 'suche', 'news'],
  }),
  entry({
    id: 'tavily', name: 'Tavily', description: 'Offizieller Tavily-MCP-Server für Websuche und Extraktion.', publisher: 'Tavily', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.tavily-ai/tavily-mcp', version: '0.2.15', sources: [REGISTRY('io.github.tavily-ai/tavily-mcp')], docsUrl: 'https://github.com/tavily-ai/tavily-mcp',
    transport: npm('tavily-mcp', '0.2.15'), auth: { type: 'none' }, env: [secretEnv('TAVILY_API_KEY', 'Tavily API-Key')],
    cost: { software: 'free', serverOperation: 'runner', service: 'free-tier', notes: 'Kostenloses Monatskontingent laut Tavily; keine Zahlungsmethode hinterlegen.', sources: [{ label: 'Tavily Pricing', url: 'https://tavily.com/#pricing' }] }, support: 'ready', keywords: ['tavily', 'recherche', 'suche'],
  }),
  entry({
    id: 'memory', name: 'Memory (MCP-Referenzserver)', description: 'Offizieller Referenzserver: dauerhafter Wissensgraph (Entitäten, Beziehungen) als JSON-Datei im Arbeitsbereich.', publisher: 'Model Context Protocol', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-memory', version: '2.2.2', sources: [REGISTRY('io.github.modelcontextprotocol/server-memory')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    transport: { ...npm('@modelcontextprotocol/server-memory', '2.2.2') as Extract<McpTransport, { type: 'stdio' }>, cwd: 'workspace' }, auth: { type: 'none' }, env: [{ name: 'MEMORY_FILE_PATH', description: 'Speicherort im Arbeitsbereich', secret: false, required: false, example: '{{workspace}}/.agentix-memory.json' }],
    cost: FREE, defaultPolicy: { write: 'auto', delete: 'approval' }, support: 'ready', keywords: ['gedächtnis', 'memory', 'wissensgraph'],
  }),
  entry({
    id: 'time', name: 'Time (MCP-Referenzserver)', description: 'Offizieller Referenzserver für Zeit und Zeitzonen-Umrechnung.', publisher: 'Model Context Protocol', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-time', version: '2026.11.27', sources: [REGISTRY('io.github.modelcontextprotocol/server-time')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time',
    transport: pypi('mcp-server-time', '2026.11.27'), auth: { type: 'none' }, cost: FREE, support: 'ready', keywords: ['zeit', 'zeitzone', 'datum', 'uhrzeit'],
  }),
  entry({
    id: 'sequential-thinking', name: 'Sequential Thinking', description: 'Offizieller Referenzserver für strukturiertes, schrittweises Problemlösen.', publisher: 'Model Context Protocol', category: 'research', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-sequential-thinking', version: '2.2.0', sources: [REGISTRY('io.github.modelcontextprotocol/server-sequential-thinking')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking',
    transport: npm('@modelcontextprotocol/server-sequential-thinking', '2.2.0'), auth: { type: 'none' }, cost: FREE, defaultPolicy: { write: 'auto', execute: 'auto' }, support: 'ready', keywords: ['nachdenken', 'analyse', 'schritt für schritt'],
  }),
  entry({
    id: 'everything', name: 'Everything (MCP-Testserver)', description: 'Offizieller Test-/Referenzserver des MCP-Projekts mit Werkzeugen, Ressourcen und Prompts – ideal zum Prüfen der Verbindung.', publisher: 'Model Context Protocol', category: 'development', kind: 'mcp', verification: 'official',
    registryName: 'io.github.modelcontextprotocol/server-everything', version: '2.4.0', sources: [REGISTRY('io.github.modelcontextprotocol/server-everything')], docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/everything',
    transport: npm('@modelcontextprotocol/server-everything', '2.4.0'), auth: { type: 'none' }, cost: FREE, support: 'ready', keywords: ['mcp test', 'everything'],
  }),
];

export const CATALOG_BY_ID = new Map(INTEGRATION_CATALOG.map((item) => [item.id, item]));

export const CATEGORY_LABEL: Record<IntegrationCategory, string> = {
  development: 'Entwicklung', 'cloud-storage': 'Cloud & Speicher', 'design-media': 'Design & Medien', 'project-management': 'Projektmanagement', communication: 'Kommunikation', automation: 'Automatisierung', research: 'Recherche', data: 'Datenbanken',
};
export const VERIFICATION_LABEL: Record<Verification, string> = { official: 'Offiziell', verified: 'Geprüft', community: 'Community', custom: 'Eigener Eintrag' };
export const SUPPORT_LABEL: Record<IntegrationManifest['support'], string> = { ready: 'Einsatzbereit nach Einrichtung', 'needs-own-instance': 'Eigene Instanz nötig', 'needs-app-registration': 'Eigene App-Registrierung nötig', 'catalog-only': 'Nur Information – nicht installierbar' };

/** Standardzuordnung von Integrations-Secrets zu bereits vorhandenen Agentix-Secrets. */
export const DEFAULT_SECRET_MAPPING: Record<string, Record<string, string>> = { 'brave-search': { BRAVE_API_KEY: 'BRAVE_API_KEY' }, tavily: { TAVILY_API_KEY: 'TAVILY_API_KEY' } };
/** Vorhandene Tresor-Einträge, die eine Integration automatisch übernimmt (Name im Tresor je Integrations-Secret). */
export const ADOPTABLE_SECRETS: Record<string, Record<string, string>> = { github: { GITHUB_PERSONAL_ACCESS_TOKEN: 'GITHUB_PAT' }, 'brave-search': { BRAVE_API_KEY: 'BRAVE_API_KEY' }, tavily: { TAVILY_API_KEY: 'TAVILY_API_KEY' } };
