/** Im Chat gewähltes Repository: Der Worker klont es (statt im eigenen Repository zu arbeiten) und arbeitet darin. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Run } from '../../src/core/types';
import { allEvents, buildRunner, makeEnv, runRunner, seed, testModel } from '../helpers/harness';
import { startScriptedModel, toolResults } from '../helpers/scriptedModel';

beforeAll(() => buildRunner(), 120_000);
const cleanups: Array<() => Promise<void>> = [];
afterAll(async () => { for (const cleanup of cleanups) await cleanup(); });

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' } }).toString();

async function remotes(tmp: string) {
  const server = path.join(tmp, 'server');
  for (const [owner, name, file, content] of [['ich', 'worker', 'WORKER.md', 'worker'], ['andere', 'projekt', 'README.md', 'Hallo aus dem Zielrepository']]) {
    const src = path.join(tmp, `src-${name}`);
    await fs.mkdir(src, { recursive: true });
    gitIn(src, 'init', '-q', '-b', 'main'); await fs.writeFile(path.join(src, file), content); gitIn(src, 'add', '.'); gitIn(src, 'commit', '-q', '-m', 'init');
    await fs.mkdir(path.join(server, owner), { recursive: true });
    gitIn(tmp, 'clone', '-q', '--bare', src, path.join(server, owner, `${name}.git`));
  }
  return server;
}

describe('Arbeit in einem gewählten Repository', () => {
  it('klont das Zielrepository und liest dort Dateien statt im Worker-Repository', async () => {
    const env = await makeEnv('target'); cleanups.push(env.cleanup);
    const server = await remotes(env.tmp);
    await fs.rm(env.workspace, { recursive: true, force: true });
    gitIn(env.tmp, 'clone', '-q', path.join(server, 'ich', 'worker.git'), env.workspace);
    const model = await startScriptedModel((messages) => {
      const results = toolResults(messages);
      const read = results.find((result) => result.call?.name === 'read_file');
      if (!read) return { calls: [{ name: 'read_file', args: { path: 'README.md' } }] };
      return { text: `Gelesen: ${read.content.includes('Hallo aus dem Zielrepository') ? 'Zielrepository' : 'falsch'}` };
    }, { models: ['m1'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'custom_t', templateId: 'custom', label: 'T', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_T_API_KEY' }],
      models: [testModel('custom_t', 'm1')],
      run: { title: 'README lesen', prompt: 'Lies README.md.', repo: { owner: 'andere', name: 'projekt', baseBranch: 'main', workBranch: 'agentix/test-target' } },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_T_API_KEY: 'x', GITHUB_TOKEN: 'worker-token', GITHUB_REPOSITORY: 'ich/worker', GITHUB_SERVER_URL: `file://${server}`, AGENTIX_SECRET_INT_GITHUB_GITHUB_PERSONAL_ACCESS_TOKEN: 'nutzer-token' });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status, state.error ?? '').toBe('completed');
    expect(state.result).toBe('Gelesen: Zielrepository');
    expect(await fs.readFile(path.join(env.workspace, '.agentix-repos', 'andere__projekt', 'README.md'), 'utf8')).toBe('Hallo aus dem Zielrepository');
    expect((await allEvents(env.repo, run.id)).some((event) => event.title.startsWith('Arbeite im Repository andere/projekt'))).toBe(true);
    expect(result.output).not.toContain('nutzer-token');
    await model.close();
  }, 90_000);

  it('ohne freigegebenen Token: verständlicher Fehler statt stiller Arbeit im falschen Repository', async () => {
    const env = await makeEnv('target-missing'); cleanups.push(env.cleanup);
    const server = await remotes(env.tmp);
    await fs.rm(env.workspace, { recursive: true, force: true });
    gitIn(env.tmp, 'clone', '-q', path.join(server, 'ich', 'worker.git'), env.workspace);
    const model = await startScriptedModel(() => ({ text: 'nie' }), { models: ['m1'] });
    const run = await seed(env.repo, {
      providers: [{ id: 'custom_t', templateId: 'custom', label: 'T', baseUrl: model.url, freeConfirmed: true, secretName: 'CUSTOM_T_API_KEY' }],
      models: [testModel('custom_t', 'm1')],
      run: { title: 'x', prompt: 'x', repo: { owner: 'andere', name: 'projekt', baseBranch: 'main', workBranch: 'agentix/test-target' } },
    });
    const result = await runRunner(env, { AGENTIX_RUN_ID: run.id, CUSTOM_T_API_KEY: 'x', GITHUB_TOKEN: 'worker-token', GITHUB_REPOSITORY: 'ich/worker', GITHUB_SERVER_URL: `file://${server}` });
    expect(result.code, result.output).toBe(0);
    const state = (await env.repo.run(run.id))!.data as Run;
    expect(state.status).toBe('failed');
    expect(state.error).toContain('Freigabe deines GitHub-Tokens');
    expect(model.requests).toHaveLength(0);
    await model.close();
  }, 90_000);
});
