/**
 * Repository-Auswahl: listet alle Repositories, für die der GitHub-Token der App Zugriff hat, erkennt im Chat, wenn
 * jemand mit einem Repository arbeiten will, und gibt dem Worker – nach ausdrücklicher Freigabe – Zugriff auf
 * Repositories außerhalb des Worker-Repositories.
 */
import { signal } from '@preact/signals';
import { runnerSecretName } from '../../core/integrations/policy';
import type { RepoChoice } from '../../core/types';
import { effectiveSettings, secrets, setSecret } from '../state';
import { ensureWorkerSecrets, githubClient } from './runs';

export interface RepoItem extends RepoChoice { pushedAt: string | null; admin: boolean }
export const repoList = signal<{ items: RepoItem[]; loadedAt: number; error: string | null } | null>(null);

export async function loadRepos(force = false): Promise<RepoItem[]> {
  const cached = repoList.value;
  if (!force && cached && !cached.error && Date.now() - cached.loadedAt < 5 * 60_000) return cached.items;
  const client = githubClient();
  if (!client) { repoList.value = { items: [], loadedAt: Date.now(), error: secrets.value ? 'Kein GitHub-Token hinterlegt – unter Einrichtung → GitHub verbinden.' : 'Tresor gesperrt – entsperre ihn, um deine Repositories zu sehen.' }; return []; }
  try {
    const raw = await client.allRepos();
    const items = raw.map((repo) => ({ owner: repo.owner.login, name: repo.name, defaultBranch: repo.default_branch, private: repo.private, canPush: repo.permissions?.push ?? true, admin: repo.permissions?.admin ?? false, pushedAt: repo.pushed_at ?? null }));
    repoList.value = { items, loadedAt: Date.now(), error: null };
    return items;
  } catch (error) {
    repoList.value = { items: cached?.items ?? [], loadedAt: Date.now(), error: error instanceof Error ? error.message : String(error) };
    return cached?.items ?? [];
  }
}

/** Will der Nutzer mit einem GitHub-Repository arbeiten? (Erkennung im Chat, deutsch und englisch) */
export function repoIntent(text: string): boolean {
  return /\b(github|git[- ]?hub|repo|repos|repository|repositories|repositorys|repositorium|repositorien|pull[- ]?requests?|merge[- ]?requests?|branch(es)?|commits?|issues?)\b/i.test(text);
}

export const repoKey = (repo: Pick<RepoChoice, 'owner' | 'name'>) => `${repo.owner}/${repo.name}`.toLowerCase();

/** Das Repository, in dem der Cloud-Worker läuft (dort arbeitet er ohne weiteren Token). */
export function workerRepo(): string | null {
  const setup = effectiveSettings.value.github;
  return setup ? repoKey({ owner: setup.owner, name: setup.repo }) : null;
}

const TOKEN_SECRET = runnerSecretName('github', 'GITHUB_PERSONAL_ACCESS_TOKEN');

/** Braucht der Worker für dieses Repository noch die Freigabe des GitHub-Tokens? */
export function needsWorkerGrant(repo: RepoChoice | null): boolean {
  if (!repo) return false;
  if (repoKey(repo) === workerRepo()) return false;
  // Mit installierter GitHub App holt der Worker sich je Repository ein eigenes, kurzlebiges Token.
  if (effectiveSettings.value.githubApp?.installedAt) return false;
  return !secrets.value?.[TOKEN_SECRET];
}

/**
 * Freigabe durch den Nutzer: Der GitHub-Token wird verschlüsselt im Tresor als Integrations-Secret abgelegt und sofort
 * als Repository-Secret des Workers hinterlegt (dieselbe Übernahme wie bei der GitHub-Integration).
 */
export async function grantWorkerAccess() {
  const token = secrets.value?.GITHUB_PAT;
  if (!token) throw new Error('Kein GitHub-Token im Tresor.');
  await setSecret(TOKEN_SECRET, token);
  // Sofort als verschlüsseltes Repository-Secret hinterlegen (und Workflow um den Namen ergänzen) – nicht erst beim nächsten Start.
  await ensureWorkerSecrets(true).catch(() => undefined);
}

// ── Neues Repository anlegen ────────────────────────────────────────────────────────────────────────────────────
export interface NewRepoInput { owner: string | null; name: string; description: string; private: boolean; readme: boolean; gitignore: string | null; license: string | null; branch: string }
export const GITIGNORE_TEMPLATES = ['Node', 'Python', 'Godot', 'Unity', 'UnrealEngine', 'VisualStudio', 'C++', 'Java', 'Go', 'Rust'];
export const LICENSE_TEMPLATES: Array<[string, string]> = [['mit', 'MIT'], ['apache-2.0', 'Apache 2.0'], ['gpl-3.0', 'GPL 3.0'], ['bsd-3-clause', 'BSD 3-Clause'], ['unlicense', 'Unlicense']];

/** GitHub-Regeln für Repository-Namen (Buchstaben, Ziffern, . _ -; max. 100). */
export function validateRepoName(name: string): string | null {
  const value = name.trim();
  if (!value) return 'Bitte einen Namen eingeben.';
  if (value.length > 100) return 'Höchstens 100 Zeichen.';
  if (!/^[A-Za-z0-9._-]+$/.test(value)) return 'Nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich (keine Leerzeichen/Umlaute).';
  if (value === '.' || value === '..' || value.endsWith('.git')) return 'Dieser Name ist bei GitHub nicht erlaubt.';
  if (repoList.value?.items.some((repo) => repo.name.toLowerCase() === value.toLowerCase())) return 'Ein Repository mit diesem Namen gibt es schon.';
  return null;
}
export function validateBranch(name: string): string | null {
  return /^(?!\/|.*\/\/|.*\.\.|.*\.lock$|.*\/$)[A-Za-z0-9._\/-]{1,100}$/.test(name.trim()) ? null : 'Ungültiger Branch-Name.';
}

/** Legt das Repository über die GitHub-API an (Token bleibt im Browser-Tresor), lädt die Liste neu und liefert es zurück. */
export async function createRepository(input: NewRepoInput): Promise<RepoItem> {
  const client = githubClient();
  if (!client) throw new Error('Kein GitHub-Token im entsperrten Tresor – unter Einrichtung → GitHub verbinden.');
  const problem = validateRepoName(input.name) ?? validateBranch(input.branch);
  if (problem) throw new Error(problem);
  const login = (await client.user()).login;
  const owner = input.owner && input.owner.toLowerCase() !== login.toLowerCase() ? input.owner : null;
  const body = { name: input.name.trim(), description: input.description.trim().slice(0, 350), private: input.private, auto_init: input.readme || Boolean(input.gitignore) || Boolean(input.license), ...(input.gitignore ? { gitignore_template: input.gitignore } : {}), ...(input.license ? { license_template: input.license } : {}) };
  let created: { name: string; owner: { login: string }; default_branch: string; private: boolean };
  try {
    created = await client.request('POST', owner ? `/orgs/${encodeURIComponent(owner)}/repos` : '/user/repos', body);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/\b(403|401)\b|not accessible|permission|Resource not accessible/i.test(message)) throw new Error('Dein GitHub-Token darf keine Repositories anlegen. Bei GitHub den Token um „Administration: Lesen und Schreiben“ für alle Repositories erweitern (oder einen klassischen Token mit „repo“ nutzen).');
    if (/\b422\b|already exists|name already/i.test(message)) throw new Error('GitHub lehnt den Namen ab – vermutlich gibt es ihn schon in diesem Konto.');
    throw error;
  }
  let branch = created.default_branch;
  if (body.auto_init && input.branch.trim() && input.branch.trim() !== branch) {
    await client.request('POST', `/repos/${created.owner.login}/${created.name}/branches/${encodeURIComponent(branch)}/rename`, { new_name: input.branch.trim() }).then(() => { branch = input.branch.trim(); }).catch(() => undefined);
  }
  await loadRepos(true);
  return { owner: created.owner.login, name: created.name, defaultBranch: branch, private: created.private, canPush: true, admin: true, pushedAt: new Date().toISOString() };
}
