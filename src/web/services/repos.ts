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
