import { toBase64 } from './sealedbox-lite';

/** Browserseitiger GitHub-REST-Client (CORS-fähig) mit fein granularem Personal Access Token. */
export class GitHub {
  constructor(private token: string, private api = 'https://api.github.com') {}

  async request<T = any>(method: string, path: string, body?: unknown, accept = 'application/vnd.github+json'): Promise<T> {
    const response = await fetch(`${this.api}${path}`, {
      method, headers: { Authorization: `Bearer ${this.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
    });
    if (response.status === 204) return undefined as T;
    if (accept.includes('raw')) { if (!response.ok) throw new GitHubError(response.status, `HTTP ${response.status}`); return (await response.blob()) as T; }
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new GitHubError(response.status, data?.message ?? text.slice(0, 200), response.headers.get('x-accepted-github-permissions'));
    return data as T;
  }

  user() { return this.request<{ login: string; id: number; name: string | null; avatar_url: string }>('GET', '/user'); }
  repos() { return this.request<Array<{ full_name: string; name: string; owner: { login: string }; private: boolean; default_branch: string; permissions?: { admin: boolean; push: boolean }; pushed_at: string }>>('GET', '/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator'); }
  /** Alle Repositories, auf die der Token Zugriff hat (fine-grained: genau die freigegebenen), bis 500. */
  async allRepos() {
    const all: Awaited<ReturnType<GitHub['repos']>> = [];
    for (let page = 1; page <= 5; page += 1) {
      const batch = await this.request<Awaited<ReturnType<GitHub['repos']>>>('GET', `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  }
  repo(owner: string, name: string) { return this.request<{ full_name: string; private: boolean; default_branch: string; visibility: string; permissions?: { admin: boolean; push: boolean } }>('GET', `/repos/${owner}/${name}`); }
  createRepo(name: string, isPrivate: boolean, description: string) { return this.request<{ full_name: string; owner: { login: string }; name: string; default_branch: string; private: boolean }>('POST', '/user/repos', { name, private: isPrivate, description, auto_init: true }); }

  async getFile(owner: string, repo: string, path: string, ref?: string): Promise<{ sha: string; content: string } | null> {
    try {
      const data = await this.request<{ sha: string; content: string; encoding: string }>('GET', `/repos/${owner}/${repo}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
      return { sha: data.sha, content: data.encoding === 'base64' ? decodeBase64Utf8(data.content) : data.content };
    } catch (error) { if (error instanceof GitHubError && error.status === 404) return null; throw error; }
  }
  async rawFile(owner: string, repo: string, path: string, ref?: string): Promise<Blob> {
    return this.request<Blob>('GET', `/repos/${owner}/${repo}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`, undefined, 'application/vnd.github.raw');
  }
  async listDir(owner: string, repo: string, path: string, ref?: string) {
    return this.request<Array<{ name: string; path: string; type: 'file' | 'dir'; size: number; sha: string }>>('GET', `/repos/${owner}/${repo}/contents/${encodePath(path)}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`);
  }
  /** Legt eine Datei an oder aktualisiert sie (Contents API). */
  async putFile(owner: string, repo: string, path: string, content: string | Uint8Array, message: string, branch?: string) {
    const existing = await this.getFile(owner, repo, path, branch).catch(() => null);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    return this.request('PUT', `/repos/${owner}/${repo}/contents/${encodePath(path)}`, { message, content: toBase64(bytes), ...(branch ? { branch } : {}), ...(existing ? { sha: existing.sha } : {}) });
  }

  async setSecret(owner: string, repo: string, name: string, value: string) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || name.startsWith('GITHUB_')) throw new Error(`Ungültiger Secret-Name ${name}.`);
    const key = await this.request<{ key_id: string; key: string }>('GET', `/repos/${owner}/${repo}/actions/secrets/public-key`);
    const { encryptSecretForGitHub } = await import('./sealedbox');
    await this.request('PUT', `/repos/${owner}/${repo}/actions/secrets/${name}`, { encrypted_value: encryptSecretForGitHub(value, key.key), key_id: key.key_id });
  }
  listSecrets(owner: string, repo: string) { return this.request<{ secrets: Array<{ name: string; updated_at: string }> }>('GET', `/repos/${owner}/${repo}/actions/secrets?per_page=100`); }
  dispatch(owner: string, repo: string, workflow: string, ref: string, inputs: Record<string, string>) { return this.request('POST', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { ref, inputs }); }
  workflowRuns(owner: string, repo: string, workflow: string) { return this.request<{ workflow_runs: Array<{ id: number; status: string; conclusion: string | null; created_at: string; html_url: string; run_started_at: string; event: string }> }>('GET', `/repos/${owner}/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=10`); }
  runJobs(owner: string, repo: string, runId: number) { return this.request<{ jobs: Array<{ id: number; status: string; conclusion: string | null; html_url: string; steps?: Array<{ name: string; status: string; conclusion: string | null; number: number }> }> }>('GET', `/repos/${owner}/${repo}/actions/runs/${runId}/jobs`); }
  actionsPermissions(owner: string, repo: string) { return this.request<{ enabled: boolean }>('GET', `/repos/${owner}/${repo}/actions/permissions`); }
}

export class GitHubError extends Error {
  constructor(public status: number, message: string, public acceptedPermissions: string | null = null) { super(`GitHub ${status}: ${message}`); this.name = 'GitHubError'; }
}

export function encodePath(path: string) { return path.split('/').map(encodeURIComponent).join('/'); }
export function decodeBase64Utf8(value: string) { const bytes = Uint8Array.from(atob(value.replace(/\n/g, '')), (char) => char.charCodeAt(0)); return new TextDecoder().decode(bytes); }

/** Erforderliche Berechtigungen des fein granularen Tokens (nur für ausgewählte Repositories). */
export const REQUIRED_PAT_PERMISSIONS = [
  { key: 'contents', level: 'Read and write', why: 'Runner-Datei und Arbeitsergebnisse ins Repository schreiben' },
  { key: 'workflows', level: 'Read and write', why: 'Worker-Workflow .github/workflows/agentix-worker.yml anlegen' },
  { key: 'actions', level: 'Read and write', why: 'Worker starten (workflow_dispatch) und Läufe anzeigen' },
  { key: 'secrets', level: 'Read and write', why: 'Zugangsdaten verschlüsselt als Actions-Secrets hinterlegen' },
  { key: 'pull_requests', level: 'Read and write', why: 'optional: Pull Requests anzeigen' },
];

export function patCreationUrl(owner?: string) {
  const params = new URLSearchParams({ name: 'Agentix', description: 'Agentix Setup & Worker-Steuerung', expires_in: '90', contents: 'write', workflows: 'write', actions: 'write', secrets: 'write', pull_requests: 'write', ...(owner ? { target_name: owner } : {}) });
  return `https://github.com/settings/personal-access-tokens/new?${params}`;
}

export const WORKFLOW_FILE = 'agentix-worker.yml';
export const RUNNER_PATH = '.agentix/runner.mjs';

/** Workflow-Vorlage des Cloud-Workers (wird vom Setup-Assistenten ins Projekt-Repository geschrieben). */
export function workerWorkflow(options: { providerSecrets: string[]; cron?: string | null; sandbox?: boolean }) {
  const secretLines = [...new Set(options.providerSecrets)].sort().filter((name) => /^[A-Z_][A-Z0-9_]*$/.test(name) && !name.startsWith('GITHUB_')).map((name) => `          ${name}: \${{ secrets.${name} }}`).join('\n');
  return `# Agentix Cloud-Worker – erzeugt vom Agentix-Setup-Assistenten (Workflow-Format 2).
# Läuft auf GitHub-hosted Runnern (für öffentliche Repositories kostenlos, privat: Free-Kontingent).
# Ein Job läuft höchstens 6 Stunden; der Runner sichert vorher einen Checkpoint und startet bei Bedarf einen Nachfolger.
name: Agentix Worker

on:
  workflow_dispatch:
    inputs:
      run_id:
        description: 'Agentix-Auftrag (leer = Warteschlange)'
        required: false
        default: ''
      chain:
        description: 'Kettenzähler (intern)'
        required: false
        default: '0'
      task:
        description: 'Sonderaufgabe (intern), z. B. integration-test:<id>'
        required: false
        default: ''
${options.cron ? `  schedule:\n    - cron: '${options.cron}'\n` : ''}
permissions:
  contents: write
  actions: write
  pull-requests: write
  issues: write

concurrency:
  group: agentix-\${{ github.event.inputs.run_id || 'queue' }}
  cancel-in-progress: false

jobs:
  work:
    runs-on: ubuntu-latest
    timeout-minutes: 355
    steps:
      - name: Startzeit merken
        run: echo "AGENTIX_JOB_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$GITHUB_ENV"
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Werkzeug-Cache laden
        uses: actions/cache/restore@v4
        with:
          path: ~/.cache/agentix
          key: agentix-tools-\${{ runner.os }}-\${{ github.run_id }}
          restore-keys: agentix-tools-\${{ runner.os }}-
      - name: Agentix Runner
        id: runner
        run: node ${RUNNER_PATH}
        env:
          AGENTIX_FIREBASE_API_KEY: \${{ secrets.AGENTIX_FIREBASE_API_KEY }}
          AGENTIX_FIREBASE_PROJECT_ID: \${{ secrets.AGENTIX_FIREBASE_PROJECT_ID }}
          AGENTIX_REFRESH_TOKEN: \${{ secrets.AGENTIX_REFRESH_TOKEN }}
          AGENTIX_RUN_ID: \${{ github.event.inputs.run_id }}
          AGENTIX_CHAIN: \${{ github.event.inputs.chain || '0' }}
          AGENTIX_SANDBOX: ${options.sandbox === false ? "''" : 'user'}
          AGENTIX_TASK: \${{ github.event.inputs.task || '' }}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          # Nur ausdrücklich benötigte Secrets (Anbieter-Schlüssel, Integrations-Secrets) – keine pauschale Weitergabe.
          # Der Runner entfernt sie sofort aus seiner Umgebung (Kindprozesse erben sie nicht).
${secretLines}
      - name: Werkzeug-Cache speichern
        if: always() && steps.runner.outputs.cache_changed == 'true'
        uses: actions/cache/save@v4
        with:
          path: ~/.cache/agentix
          key: agentix-tools-\${{ runner.os }}-\${{ github.run_id }}
`;
}
