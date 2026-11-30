export const WORKER_URL = 'http://127.0.0.1:4318';
export type WorkerProvider = { id: string; label: string; model: string; enabled: boolean; freeOnly: boolean; configured: boolean; mode: string };
export type WorkerStatus = { name: string; version: string; ollama: { available: boolean; version: string | null }; hardware: { platform: string; architecture: string; cpu: string; cores: number; ramTotalBytes: number; ramFreeBytes: number; gpu: string; vramBytes: number | null } };
const tokenKey = 'freiraum-worker-pairing-token';

export function workerPaired() { return Boolean(sessionStorage.getItem(tokenKey)); }
export function clearPairing() { sessionStorage.removeItem(tokenKey); }

async function request<T>(path: string, init: RequestInit = {}, includeAuth = true): Promise<T> {
  const token = sessionStorage.getItem(tokenKey);
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (includeAuth && token) headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try { response = await fetch(`${WORKER_URL}${path}`, { ...init, headers, cache: 'no-store' }); }
  catch { throw new Error('PC-Dienst nicht erreichbar. Öffne den PC-Dienst auf dem Gerät, das die KI ausführen soll.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `PC-Dienst-Fehler (${response.status}).`);
  return data as T;
}

export async function getWorkerStatus() { return request<WorkerStatus>('/api/status', {}, false); }
export async function pairWorker(token: string) {
  sessionStorage.setItem(tokenKey, token.trim());
  try { const result = await request<{ providers: WorkerProvider[] }>('/api/providers'); return result; }
  catch (error) { clearPairing(); throw error; }
}
export async function getProviders() { return request<{ providers: WorkerProvider[]; local: { id: string; label: string; configured: boolean; enabled: boolean; mode: string } }>('/api/providers'); }
export async function saveProvider(input: { id: string; model: string; apiKey: string; freeOnly: boolean }) {
  return request<{ provider: WorkerProvider }>('/api/providers', { method: 'PUT', body: JSON.stringify(input) });
}
export async function removeProvider(id: string) { return request<{ removed: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
export async function updateProvider(id: string, patch: { model?: string; enabled?: boolean; freeOnly?: boolean }) { return request<{ provider: WorkerProvider }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }); }
export async function testProvider(id: string) { return request<{ ok: boolean; model: string; response: string }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'POST', body: '{}' }); }
export async function listProviderModels(id: string) { return request<{ models: Array<{ id: string; label: string; description: string | null; contextLength: number | null; capabilities: unknown; source: string }> }>(`/api/providers/${encodeURIComponent(id)}/models`); }
export async function chatWithModel(input: { providerId: string; model: string; history: unknown[]; tools?: unknown[] }) {
  return request<{ text: string; toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>; providerData?: unknown }>('/api/chat', { method: 'POST', body: JSON.stringify(input) });
}
export async function getOllamaModels() { return request<{ available: boolean; version: string | null; models: Array<{ name: string; size: number; digest: string; details?: { family?: string; parameter_size?: string; quantization_level?: string; format?: string } }>; running: Array<{ name: string; size: number; size_vram: number; expires_at?: string }> }>('/api/ollama/models'); }
export async function installOllamaModel(model: string, onProgress: (status: string, completed?: number, total?: number) => void) {
  const token = sessionStorage.getItem(tokenKey);
  const response = await fetch(`${WORKER_URL}/api/ollama/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ model }) });
  if (!response.ok || !response.body) { const data = await response.json().catch(() => ({})); throw new Error(data.error ?? `Downloadfehler (${response.status}).`); }
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
  while (true) {
    const { done, value } = await reader.read(); buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const rows = buffer.split('\n'); buffer = rows.pop() ?? '';
    for (const row of rows) { if (!row.trim()) continue; const item = JSON.parse(row); onProgress(item.status ?? 'Lade Modell…', item.completed, item.total); }
    if (done) break;
  }
}
export async function testOllamaModel(model: string) { return request<{ ok: boolean; response: string; duration: number | null }>('/api/ollama/test', { method: 'POST', body: JSON.stringify({ model }) }); }
export async function unloadOllamaModel(model: string) { return request<{ stopped: boolean }>('/api/ollama/unload', { method: 'POST', body: JSON.stringify({ model }) }); }
export async function deleteOllamaModel(model: string) { return request<{ deleted: boolean }>(`/api/ollama/models/${encodeURIComponent(model)}`, { method: 'DELETE' }); }
export async function searchHuggingFace(query: string) { return request<{ models: Array<{ id: string; downloads: number | null; likes: number | null; lastModified: string | null; pipeline: string | null; license: string | null; tags: string[]; source: string }> }>(`/api/catalog/huggingface?q=${encodeURIComponent(query)}`); }
