import fs from 'node:fs/promises';
import path from 'node:path';
import type { Artifact } from '../src/core/types';
import { makeId } from '../src/core/util';
import type { Repo } from './repo';
import { githubApi } from './tools/git';
import type { GitHubContext } from './tools/context';

export const ARTIFACT_BRANCH = 'agentix-artifacts';
const INLINE_LIMIT = 180_000;

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf', '.md': 'text/markdown', '.txt': 'text/plain', '.log': 'text/plain',
  '.json': 'application/json', '.csv': 'text/csv', '.html': 'text/html', '.zip': 'application/zip', '.gz': 'application/gzip', '.tgz': 'application/gzip',
  '.ts': 'text/plain', '.js': 'text/plain', '.py': 'text/plain', '.cpp': 'text/plain', '.h': 'text/plain', '.cs': 'text/plain', '.blend': 'application/octet-stream',
};

export function artifactKind(file: string, mime: string): Artifact['kind'] {
  const ext = path.extname(file).toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.csv') return 'table';
  if (ext === '.html') return 'web';
  if (['.zip', '.gz', '.tgz', '.tar'].includes(ext)) return 'archive';
  if (['.log'].includes(ext)) return 'log';
  if (['.md', '.txt', '.docx'].includes(ext)) return 'document';
  if (['.exe', '.apk', '.wasm', '.pak'].includes(ext)) return 'build';
  return 'code';
}

/** Legt Ergebnisse ab: klein und darstellbar → inline in Firestore; groß → Branch agentix-artifacts im Repository. */
export class ArtifactSink {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private repo: Repo, private runId: string, private github: GitHubContext | null, private workspace: string) {}

  async publish(input: { absolutePath: string; title?: string; description?: string; kind?: Artifact['kind']; agentId: string; taskId: string | null; sourceTool: string }): Promise<Artifact> {
    const data = await fs.readFile(input.absolutePath);
    const ext = path.extname(input.absolutePath).toLowerCase();
    const mime = MIME[ext] ?? 'application/octet-stream';
    const kind = input.kind ?? artifactKind(input.absolutePath, mime);
    const id = makeId('art');
    const name = input.title || path.basename(input.absolutePath);
    let storage: Artifact['storage'];
    const textual = mime.startsWith('text/') || mime === 'application/json' || mime === 'image/svg+xml';
    if (data.length <= INLINE_LIMIT && (textual || mime.startsWith('image/') || mime === 'application/pdf')) {
      storage = textual && mime !== 'image/svg+xml' ? { type: 'inline', text: data.toString('utf8') } : { type: 'inline', base64: data.toString('base64') };
    } else if (this.github) {
      const target = `runs/${this.runId}/${id}-${path.basename(input.absolutePath).replace(/[^\w.-]+/g, '_')}`;
      const sha = await this.enqueue(() => this.uploadToBranch(target, data, `agentix: Ergebnis ${name}`));
      storage = { type: 'github', owner: this.github.owner, repo: this.github.repo, branch: ARTIFACT_BRANCH, path: target, sha };
    } else {
      storage = { type: 'url', url: `local://${path.relative(this.workspace, input.absolutePath).replace(/\\/g, '/')}` };
    }
    const artifact: Artifact = { id, runId: this.runId, taskId: input.taskId, agentId: input.agentId, kind, name, mime, bytes: data.length, sourceTool: input.sourceTool, storage, description: input.description ?? null, createdAt: new Date().toISOString() };
    await this.repo.store.commit([this.repo.artifactWrite(artifact)]);
    return artifact;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Upload über die Git-Data-API (funktioniert für private Repos, bis 100 MB pro Datei). */
  private async uploadToBranch(filePath: string, data: Buffer, message: string, attempt = 0): Promise<string> {
    const github = this.github!;
    const base = `/repos/${github.owner}/${github.repo}`;
    const blob = await githubApi(github, 'POST', `${base}/git/blobs`, { content: data.toString('base64'), encoding: 'base64' });
    let parent: string | null = null; let baseTree: string | null = null;
    try {
      const ref = await githubApi(github, 'GET', `${base}/git/ref/heads/${ARTIFACT_BRANCH}`);
      parent = ref.object.sha;
      baseTree = (await githubApi(github, 'GET', `${base}/git/commits/${parent}`)).tree.sha;
    } catch (error) { if (!String((error as Error).message).includes('404')) throw error; }
    const tree = await githubApi(github, 'POST', `${base}/git/trees`, { ...(baseTree ? { base_tree: baseTree } : {}), tree: [{ path: filePath, mode: '100644', type: 'blob', sha: blob.sha }] });
    const commit = await githubApi(github, 'POST', `${base}/git/commits`, { message, tree: tree.sha, parents: parent ? [parent] : [] });
    try {
      if (parent) await githubApi(github, 'PATCH', `${base}/git/refs/heads/${ARTIFACT_BRANCH}`, { sha: commit.sha, force: false });
      else await githubApi(github, 'POST', `${base}/git/refs`, { ref: `refs/heads/${ARTIFACT_BRANCH}`, sha: commit.sha });
    } catch (error) {
      if (attempt < 4) return this.uploadToBranch(filePath, data, message, attempt + 1);
      throw error;
    }
    return blob.sha as string;
  }
}
