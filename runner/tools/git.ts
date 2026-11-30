import fs from 'node:fs/promises';
import path from 'node:path';
import { truncate } from '../../src/core/util';
import { relativeTo, resolveInside, runProcess, scrubbedEnv } from '../sandbox';
import { num, ok, str, type GitHubContext, type ToolContext, type ToolImplementation } from './context';

const IDENTITY = process.env.GITHUB_ACTIONS === 'true'
  ? { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' }
  : { name: 'Agentix Agent', email: 'agentix-agent@users.noreply.github.com' };

export async function git(cwd: string, args: string[], options: { github?: GitHubContext | null; timeoutMs?: number; allowFail?: boolean } = {}) {
  const auth = options.github ? ['-c', `http.${options.github.serverUrl}/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${options.github.token}`).toString('base64')}`] : [];
  const result = await runProcess('git', [...auth, ...args], {
    cwd, timeoutMs: options.timeoutMs ?? 120_000, keepEnv: false,
    env: { ...scrubbedEnv() as Record<string, string>, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: IDENTITY.name, GIT_AUTHOR_EMAIL: IDENTITY.email, GIT_COMMITTER_NAME: IDENTITY.name, GIT_COMMITTER_EMAIL: IDENTITY.email },
  });
  if (result.exitCode !== 0 && !options.allowFail) throw new Error(`git ${args[0]} fehlgeschlagen: ${truncate((result.stderr || result.stdout).trim(), 1500)}`);
  return result;
}

export async function isGitRepo(cwd: string) { return (await git(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFail: true })).stdout.trim() === 'true'; }
export async function currentBranch(cwd: string) { return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() || null; }
export async function headCommit(cwd: string) { const result = await git(cwd, ['rev-parse', 'HEAD'], { allowFail: true }); return result.exitCode === 0 ? result.stdout.trim() : null; }
export async function isDirty(cwd: string) { return (await git(cwd, ['status', '--porcelain'], { allowFail: true })).stdout.trim().length > 0; }

export function assertWorkBranch(name: string) {
  if (!/^agentix\/[A-Za-z0-9._\/-]{1,120}$/.test(name) || name.includes('..')) throw new Error('Der Agent darf nur Branches mit dem Präfix agentix/ anlegen und pushen.');
}

export async function commitAll(cwd: string, message: string) {
  await git(cwd, ['add', '-A']);
  if (!(await isDirty(cwd))) return null;
  await git(cwd, ['commit', '-q', '-m', message.slice(0, 2000)]);
  return headCommit(cwd);
}

export async function githubApi(github: GitHubContext, method: string, endpoint: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(`${github.apiUrl}${endpoint}`, {
    method, signal,
    headers: { Authorization: `Bearer ${github.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`GitHub ${method} ${endpoint}: ${response.status} ${data?.message ?? text.slice(0, 200)}`);
  return data;
}

function requireGithub(ctx: ToolContext) {
  if (!ctx.github) throw new Error('Kein GitHub-Zugang in dieser Ausführungsumgebung (GITHUB_TOKEN fehlt).');
  return ctx.github;
}

export const gitTools: ToolImplementation[] = [
  {
    name: 'git_status', permission: 'read', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(_args, ctx) {
      const status = await git(ctx.workspace, ['status', '--short', '--branch']);
      const log = await git(ctx.workspace, ['log', '--oneline', '-n', '8'], { allowFail: true });
      return ok(`${status.stdout}\nLetzte Commits:\n${log.stdout}`);
    },
  },
  {
    name: 'git_diff', permission: 'read', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const target = str(args, 'path', { optional: true });
      const extra = target ? ['--', relativeTo(ctx.workspace, await resolveInside(ctx.workspace, target))] : [];
      const result = await git(ctx.workspace, ['diff', ...(args.staged ? ['--staged'] : []), '--stat', '-p', ...extra]);
      return ok(truncate(result.stdout || 'Keine Änderungen.', 60_000));
    },
  },
  {
    name: 'git_log', permission: 'read', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const target = str(args, 'path', { optional: true });
      const result = await git(ctx.workspace, ['log', `-n`, String(num(args, 'limit', 20, 1, 200)), '--date=iso', '--pretty=format:%h %ad %an %s', ...(target ? ['--', target] : [])]);
      return ok(result.stdout || 'Keine Commits.');
    },
  },
  {
    name: 'git_commit', permission: 'write', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const commit = await commitAll(ctx.workspace, str(args, 'message', { max: 2000 }));
      if (!commit) return ok('Keine Änderungen zum Committen.');
      const stat = await git(ctx.workspace, ['show', '--stat', '--oneline', '-1', commit]);
      ctx.events.emit({ kind: 'tool', agentId: ctx.agentId, taskId: ctx.taskId, tool: 'git_commit', status: 'ok', title: `GitHub-Commit erstellt: ${commit.slice(0, 7)}`, detail: truncate(stat.stdout, 4000), data: { commit } });
      return ok(`Commit ${commit.slice(0, 10)} erstellt.\n${truncate(stat.stdout, 4000)}`, { commit });
    },
  },
  {
    name: 'git_branch', permission: 'write', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const name = str(args, 'name', { max: 140 });
      assertWorkBranch(name);
      const exists = (await git(ctx.workspace, ['rev-parse', '--verify', '--quiet', name], { allowFail: true })).exitCode === 0;
      await git(ctx.workspace, exists ? ['checkout', '-q', name] : ['checkout', '-q', '-b', name]);
      return ok(`${exists ? 'Gewechselt zu' : 'Branch erstellt:'} ${name}`);
    },
  },
  {
    name: 'git_push', permission: 'external', available: (caps) => (caps.git && caps.githubToken ? null : 'git oder GitHub-Token fehlt'),
    async run(_args, ctx) {
      const github = requireGithub(ctx);
      const branch = await currentBranch(ctx.workspace);
      if (!branch) throw new Error('Kein aktueller Branch.');
      assertWorkBranch(branch);
      const commit = await headCommit(ctx.workspace);
      const { replayed } = await ctx.idempotent('git_push', { branch, commit }, async () => { await git(ctx.workspace, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], { github, timeoutMs: 300_000 }); return { branch, commit }; });
      return ok(`${replayed ? 'Bereits gepusht' : 'Gepusht'}: ${branch} @ ${commit?.slice(0, 7)}`, { branch, commit });
    },
  },
  {
    name: 'git_pull', permission: 'network', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const github = ctx.github;
      const branch = str(args, 'branch', { optional: true }) || github?.baseBranch || 'main';
      await git(ctx.workspace, ['fetch', '-q', 'origin', branch], { github, timeoutMs: 300_000 });
      const merge = await git(ctx.workspace, ['merge', '--no-edit', `origin/${branch}`], { allowFail: true });
      if (merge.exitCode !== 0) { await git(ctx.workspace, ['merge', '--abort'], { allowFail: true }); return { content: `Merge-Konflikt mit origin/${branch} – Merge abgebrochen.\n${truncate(merge.stdout + merge.stderr, 4000)}`, isError: true }; }
      return ok(`origin/${branch} zusammengeführt.\n${truncate(merge.stdout, 4000)}`);
    },
  },
  {
    name: 'file_history', permission: 'read', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const absolute = await resolveInside(ctx.workspace, str(args, 'path'));
      const rel = relativeTo(ctx.workspace, absolute);
      const restore = str(args, 'restoreCommit', { optional: true });
      if (restore) {
        if (!/^[0-9a-f]{4,40}$/i.test(restore)) throw new Error('Ungültige Commit-ID.');
        ctx.assertWritable(rel);
        const shown = await git(ctx.workspace, ['show', `${restore}:${rel}`]);
        const before = await fs.readFile(absolute, 'utf8').catch(() => '');
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, shown.stdout);
        const { makeDiff } = await import('./files');
        ctx.fileEvent('modify', rel, { diff: makeDiff(rel, before, shown.stdout), title: `Version ${restore.slice(0, 7)} wiederhergestellt: ${rel}` });
        return ok(`${rel} aus ${restore} wiederhergestellt.`);
      }
      const log = await git(ctx.workspace, ['log', '--follow', '-n', '30', '--date=iso', '--pretty=format:%h %ad %s', '--', rel], { allowFail: true });
      return ok(log.stdout || 'Keine Versionen in Git.');
    },
  },
  {
    name: 'github_search', permission: 'network', available: (caps) => (caps.githubToken ? null : 'GitHub-Token fehlt'),
    async run(args, ctx) {
      const github = requireGithub(ctx);
      const type = (str(args, 'type', { optional: true }) || 'code') as 'code' | 'issues' | 'repositories';
      if (!['code', 'issues', 'repositories'].includes(type)) throw new Error('type muss code, issues oder repositories sein.');
      const scope = type === 'repositories' ? '' : ` repo:${github.owner}/${github.repo}`;
      const data = await githubApi(github, 'GET', `/search/${type}?q=${encodeURIComponent(str(args, 'query', { max: 256 }) + scope)}&per_page=20`, undefined, ctx.signal);
      const items = (data.items ?? []).map((item: any) => type === 'code' ? `${item.path} – ${item.html_url}` : type === 'issues' ? `#${item.number} ${item.title} (${item.state}) – ${item.html_url}` : `${item.full_name} ★${item.stargazers_count} – ${item.html_url}`);
      return ok(`${data.total_count ?? 0} Treffer\n${items.join('\n')}`, { total: data.total_count });
    },
  },
  {
    name: 'github_clone', permission: 'network', available: (caps) => (caps.git ? null : 'git nicht installiert'),
    async run(args, ctx) {
      const repo = str(args, 'repo', { max: 200 });
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('Format owner/name erwartet.');
      const ref = str(args, 'ref', { optional: true, max: 200 });
      if (ref && !/^[A-Za-z0-9._\/-]+$/.test(ref)) throw new Error('Ungültiger Ref.');
      const target = await resolveInside(ctx.workspace, `external/${repo.replace('/', '__')}`);
      await fs.rm(target, { recursive: true, force: true });
      await fs.mkdir(path.dirname(target), { recursive: true });
      const sameRepo = ctx.github && `${ctx.github.owner}/${ctx.github.repo}`.toLowerCase() === repo.toLowerCase();
      await git(ctx.workspace, ['clone', '-q', '--depth', '1', ...(ref ? ['--branch', ref] : []), `https://github.com/${repo}.git`, target], { github: sameRepo ? ctx.github : null, timeoutMs: 600_000 });
      ctx.fileEvent('download', relativeTo(ctx.workspace, target), { title: `Repository geklont: ${repo}` });
      return ok(`Geklont nach ${relativeTo(ctx.workspace, target)} (nur lesend verwenden; Ordner external/ ist für Commits ignoriert).`);
    },
  },
  {
    name: 'github_create_pr', permission: 'external', available: (caps) => (caps.githubToken ? null : 'GitHub-Token fehlt'),
    async run(args, ctx) {
      const github = requireGithub(ctx);
      const branch = await currentBranch(ctx.workspace) ?? github.workBranch;
      assertWorkBranch(branch);
      const title = str(args, 'title', { max: 250 }); const body = str(args, 'body', { max: 60_000 });
      const findExisting = async () => { const list = await githubApi(github, 'GET', `/repos/${github.owner}/${github.repo}/pulls?head=${encodeURIComponent(`${github.owner}:${branch}`)}&state=open`); return list?.[0] ? { number: list[0].number, url: list[0].html_url } : null; };
      const { result, replayed } = await ctx.idempotent('github_create_pr', { branch, base: github.baseBranch }, async () => {
        const existing = await findExisting();
        if (existing) return existing;
        const pr = await githubApi(github, 'POST', `/repos/${github.owner}/${github.repo}/pulls`, { title, body: `${body}\n\n---\n_Erstellt vom Agentix-Agenten (Lauf ${ctx.runId})._`, head: branch, base: github.baseBranch, draft: Boolean(args.draft) }, ctx.signal);
        return { number: pr.number as number, url: pr.html_url as string };
      }, findExisting);
      return ok(`${replayed ? 'Pull Request existiert bereits' : 'Pull Request erstellt'}: #${result.number} ${result.url}`, result);
    },
  },
  {
    name: 'github_issue', permission: 'external', available: (caps) => (caps.githubToken ? null : 'GitHub-Token fehlt'),
    async run(args, ctx) {
      const github = requireGithub(ctx);
      const body = str(args, 'body', { max: 60_000 });
      const number = args.number ? num(args, 'number', 0, 1) : null;
      const { result, replayed } = await ctx.idempotent('github_issue', { number, title: args.title ?? null, body }, async () => {
        if (number) { const comment = await githubApi(github, 'POST', `/repos/${github.owner}/${github.repo}/issues/${number}/comments`, { body }, ctx.signal); return { url: comment.html_url as string }; }
        const issue = await githubApi(github, 'POST', `/repos/${github.owner}/${github.repo}/issues`, { title: str(args, 'title', { max: 250 }), body }, ctx.signal);
        return { url: issue.html_url as string, number: issue.number as number };
      });
      return ok(`${replayed ? 'Bereits ausgeführt' : 'Erledigt'}: ${result.url}`, result);
    },
  },
  {
    name: 'github_actions', permission: 'network', available: (caps) => (caps.githubToken ? null : 'GitHub-Token fehlt'),
    async run(args, ctx) {
      const github = requireGithub(ctx);
      if (args.runId) {
        const id = num(args, 'runId', 0, 1);
        const run = await githubApi(github, 'GET', `/repos/${github.owner}/${github.repo}/actions/runs/${id}`, undefined, ctx.signal);
        const jobs = await githubApi(github, 'GET', `/repos/${github.owner}/${github.repo}/actions/runs/${id}/jobs`, undefined, ctx.signal);
        return ok(`${run.name}: ${run.status}/${run.conclusion} – ${run.html_url}\n${(jobs.jobs ?? []).map((job: any) => `• ${job.name}: ${job.status}/${job.conclusion}\n${(job.steps ?? []).filter((step: any) => step.conclusion === 'failure').map((step: any) => `   ✗ ${step.name}`).join('\n')}`).join('\n')}`);
      }
      const runs = await githubApi(github, 'GET', `/repos/${github.owner}/${github.repo}/actions/runs?per_page=15`, undefined, ctx.signal);
      return ok((runs.workflow_runs ?? []).map((run: any) => `${run.id} ${run.name} · ${run.head_branch} · ${run.status}/${run.conclusion ?? '–'} · ${run.created_at}`).join('\n') || 'Keine Läufe.');
    },
  },
];
