import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runProcess, which } from './sandbox';

/**
 * Ollama im Cloud-Runner (CPU): Binary aus den offiziellen GitHub-Releases, Modellgewichte direkt von der Quelle
 * (z. B. hf.co/…) in den Werkzeug-Cache (~/.cache/agentix/ollama), der per actions/cache erhalten bleibt.
 */
let server: ChildProcess | null = null;
const HOST = '127.0.0.1:11434';

async function up() { try { return (await fetch(`http://${HOST}/api/version`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } }

async function binary(cacheDir: string, log: (text: string) => void): Promise<string> {
  const system = await which('ollama');
  if (system) return system;
  const dir = path.join(cacheDir, 'ollama');
  const local = path.join(dir, 'bin', 'ollama');
  try { await fs.access(local); return local; } catch { /* installieren */ }
  await fs.mkdir(dir, { recursive: true });
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  for (const [asset, flag] of [[`ollama-linux-${arch}.tar.zst`, '--zstd'], [`ollama-linux-${arch}.tgz`, '-z']] as const) {
    const url = `https://github.com/ollama/ollama/releases/latest/download/${asset}`;
    log(`Ich lade Ollama (${asset}) aus den offiziellen GitHub-Releases.`);
    const response = await fetch(url, { redirect: 'follow' });
    if (!response.ok || !response.body) continue;
    const archive = path.join(dir, asset);
    const handle = await fs.open(archive, 'w');
    const reader = response.body.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; await handle.write(value); }
    await handle.close();
    const result = await runProcess('tar', ['-x', flag, '-f', archive, '-C', dir], { cwd: dir, timeoutMs: 600_000, keepEnv: true });
    await fs.rm(archive, { force: true });
    if (result.exitCode === 0) { await fs.writeFile(path.join(cacheDir, '.changed'), new Date().toISOString()); return local; }
  }
  throw new Error('Ollama konnte nicht installiert werden (Release-Download fehlgeschlagen).');
}

export async function ensureOllama(cacheDir: string, log: (text: string) => void) {
  if (await up()) return;
  const bin = await binary(cacheDir, log);
  const models = path.join(cacheDir, 'ollama', 'models');
  await fs.mkdir(models, { recursive: true });
  server = spawn(bin, ['serve'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, OLLAMA_HOST: HOST, OLLAMA_MODELS: models, OLLAMA_KEEP_ALIVE: '30m', OLLAMA_CONTEXT_LENGTH: process.env.OLLAMA_CONTEXT_LENGTH ?? '16384' }, stdio: 'ignore', detached: false });
  for (let attempt = 0; attempt < 60; attempt += 1) { if (await up()) return; await new Promise((resolve) => setTimeout(resolve, 500)); }
  throw new Error('Ollama-Server ist nicht gestartet.');
}

/** Lädt ein Modell, falls es noch nicht im Cache liegt. Liefert true, wenn ein Download stattfand. */
export async function ensureModel(cacheDir: string, model: string, log: (text: string) => void): Promise<boolean> {
  await ensureOllama(cacheDir, log);
  const tags = await (await fetch(`http://${HOST}/api/tags`)).json();
  if ((tags.models ?? []).some((item: { name: string }) => item.name === model || item.name === `${model}:latest`)) return false;
  log(`Ich lade die Modellgewichte ${model} direkt von der Quelle in den Runner-Cache.`);
  const response = await fetch(`http://${HOST}/api/pull`, { method: 'POST', body: JSON.stringify({ model, stream: true }) });
  if (!response.ok || !response.body) throw new Error(`Ollama pull fehlgeschlagen: HTTP ${response.status}`);
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let lastLog = 0; let error: string | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if (item.error) error = item.error;
      if (item.total && item.completed && Date.now() - lastLog > 15_000) { lastLog = Date.now(); log(`Download ${model}: ${Math.round((item.completed / item.total) * 100)} % von ${(item.total / 1e9).toFixed(2)} GB`); }
    }
    if (done) break;
  }
  if (error) throw new Error(`Ollama pull: ${error}`);
  await fs.writeFile(path.join(cacheDir, '.changed'), new Date().toISOString());
  return true;
}

/** Tatsächliche Fähigkeiten laut Ollama (z. B. ["completion", "tools"]). */
export async function modelCapabilities(model: string): Promise<string[] | null> {
  try { const data = await (await fetch(`http://${HOST}/api/show`, { method: 'POST', body: JSON.stringify({ model }) })).json(); return Array.isArray(data.capabilities) ? data.capabilities : null; } catch { return null; }
}

export function stopOllama() { server?.kill(); server = null; }
