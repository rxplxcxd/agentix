import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const HOST = '127.0.0.1';
const PORT = Number(process.env.FREIRAUM_WORKER_PORT || 4318);
const DATA_DIR = process.env.FREIRAUM_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'FreiraumAgent');
const STATE_PATH = path.join(DATA_DIR, 'providers.enc.json');
const PAIR_PATH = path.join(DATA_DIR, 'pairing-token');
const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173'];
const ORIGINS = new Set((process.env.FREIRAUM_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean).concat(DEFAULT_ORIGINS));
const PROVIDERS = {
  gemini: { id: 'gemini', label: 'Google Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', needsKey: true },
  openrouter: { id: 'openrouter', label: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  groq: { id: 'groq', label: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  deepseek: { id: 'deepseek', label: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com', needsKey: true },
  together: { id: 'together', label: 'Together AI', kind: 'openai', baseUrl: 'https://api.together.xyz/v1', needsKey: true },
  cerebras: { id: 'cerebras', label: 'Cerebras', kind: 'openai', baseUrl: 'https://api.cerebras.ai/v1', needsKey: true },
  huggingface: { id: 'huggingface', label: 'Hugging Face Inference Providers', kind: 'openai', baseUrl: 'https://router.huggingface.co/v1', needsKey: true },
};

await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
let pairingToken;
try { pairingToken = (await fs.readFile(PAIR_PATH, 'utf8')).trim(); }
catch { pairingToken = randomBytes(32).toString('hex'); await fs.writeFile(PAIR_PATH, pairingToken, { mode: 0o600 }); }
let state = await readEncryptedState();
let masterKey = await unlockStore(state);
let providerKeys = decryptKeys(state, masterKey);

function askHidden(label) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') return Promise.reject(new Error('Starte den Worker in einem interaktiven Terminal.'));
  return new Promise((resolve, reject) => {
    process.stdout.write(label);
    const stdin = process.stdin;
    let value = '';
    const cleanup = () => { stdin.off('data', onData); if (stdin.isRaw) stdin.setRawMode(false); stdin.pause(); process.stdout.write('\n'); };
    const onData = (buffer) => {
      for (const char of buffer.toString('utf8')) {
        if (char === '\u0003') { cleanup(); reject(new Error('Abgebrochen.')); return; }
        if (char === '\r' || char === '\n') { cleanup(); resolve(value); return; }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    stdin.setRawMode(true); stdin.resume(); stdin.on('data', onData);
  });
}

async function readEncryptedState() {
  try { return JSON.parse(await fs.readFile(STATE_PATH, 'utf8')); }
  catch { return { salt: randomBytes(16).toString('base64'), providers: {} }; }
}

async function unlockStore(current) {
  if (Object.keys(current.providers).length) {
    const passphrase = await askHidden('Worker-Speicherpasswort: ');
    const key = scryptSync(passphrase, Buffer.from(current.salt, 'base64'), 32);
    try { decryptKeys(current, key); return key; }
    catch { process.stderr.write('Passwort stimmt nicht oder der Providerspeicher ist beschädigt.\n'); process.exit(1); }
  }
  const first = await askHidden('Neues Passwort für den verschlüsselten lokalen Providerspeicher: ');
  if (first.length < 12) { process.stderr.write('Bitte mindestens 12 Zeichen verwenden.\n'); process.exit(1); }
  const again = await askHidden('Passwort wiederholen: ');
  if (first !== again) { process.stderr.write('Passwörter stimmen nicht überein.\n'); process.exit(1); }
  return scryptSync(first, Buffer.from(current.salt, 'base64'), 32);
}

function decryptKeys(current, key) {
  const result = {};
  for (const [id, entry] of Object.entries(current.providers || {})) {
    if (!entry.secret) continue;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.secret.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(entry.secret.tag, 'base64'));
    result[id] = Buffer.concat([decipher.update(Buffer.from(entry.secret.data, 'base64')), decipher.final()]).toString('utf8');
  }
  return result;
}

function encryptSecret(secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

async function saveState() {
  const data = JSON.stringify(state, null, 2);
  const temp = `${STATE_PATH}.tmp`;
  await fs.writeFile(temp, data, { mode: 0o600 });
  await fs.rename(temp, STATE_PATH);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readBody(req, maximum = 2_000_000) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > maximum) throw new Error('Anfrage überschreitet das Größenlimit.');
  }
  return data ? JSON.parse(data) : {};
}

function isLoopbackHost(host) { return host === `127.0.0.1:${PORT}` || host === `localhost:${PORT}`; }
function cors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !ORIGINS.has(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
  // Chromium may preflight HTTPS-to-loopback requests as Private Network Access.
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  return true;
}
function authorized(req) {
  const received = req.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
  const a = Buffer.from(received); const b = Buffer.from(pairingToken);
  return a.length === b.length && timingSafeEqual(a, b);
}
function requireProvider(id) {
  if (id === 'ollama') return { id, label: 'Ollama (lokal)', kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', needsKey: false };
  return PROVIDERS[id] ?? null;
}
function publicConfig(id, config) {
  return { id, label: requireProvider(id)?.label ?? id, model: config.model || '', enabled: Boolean(config.enabled), freeOnly: Boolean(config.freeOnly), configured: Boolean(config.secret || id === 'ollama'), mode: id === 'ollama' ? 'local' : config.freeOnly ? 'user-confirmed-free-tier' : 'blocked-until-free-tier-confirmed' };
}
function providerList() {
  return Object.keys(PROVIDERS).map((id) => publicConfig(id, state.providers[id] || {}));
}
function validateModelName(value) {
  if (typeof value !== 'string' || !/^[\w./:-]{1,180}$/.test(value)) throw new Error('Ungültige Modell-ID.');
  if (value.includes('..')) throw new Error('Ungültige Modell-ID.');
  return value;
}
function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length > 80) throw new Error('Ungültiger Gesprächsverlauf.');
  return messages.map((message) => {
    if (!message || !['user', 'assistant', 'tool'].includes(message.role)) throw new Error('Ungültige Nachrichtenrolle.');
    return message;
  });
}
async function fetchJSON(url, options = {}, timeout = 120_000) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 500) }; }
  if (!response.ok) throw new Error(data.error?.message || data.message || `Anbieter antwortete mit HTTP ${response.status}`);
  return data;
}

function toOpenAIMessages(history) {
  const result = [];
  for (const item of history) {
    if (item.role === 'tool') result.push({ role: 'tool', tool_call_id: item.toolCallId, name: item.name, content: String(item.content ?? '') });
    else if (item.role === 'assistant' && item.toolCalls?.length) result.push({ role: 'assistant', content: item.content || null, tool_calls: item.toolCalls.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } })) });
    else result.push({ role: item.role, content: String(item.content ?? '') });
  }
  return result;
}

function toGeminiContents(history) {
  const contents = [];
  for (const item of history) {
    if (item.role === 'system') continue;
    if (item.role === 'user') contents.push({ role: 'user', parts: [{ text: String(item.content ?? '') }] });
    else if (item.role === 'assistant' && item.providerData) contents.push(item.providerData);
    else if (item.role === 'assistant') contents.push({ role: 'model', parts: [{ text: String(item.content ?? '') }] });
    else if (item.role === 'tool') contents.push({ role: 'user', parts: [{ functionResponse: { name: item.name, response: { result: item.content } } }] });
  }
  return contents;
}

async function runGemini(config, request) {
  const turns = toGeminiContents(request.history);
  const systemText = request.history.find((item) => item.role === 'system')?.content;
  const payload = {
    contents: turns,
    ...(systemText ? { systemInstruction: { parts: [{ text: String(systemText) }] } } : {}),
    generationConfig: { temperature: 0.4 },
    ...(request.tools?.length ? { tools: [{ functionDeclarations: request.tools }] , toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {}),
  };
  const data = await fetchJSON(`${PROVIDERS.gemini.baseUrl}/models/${encodeURIComponent(request.model)}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': providerKeys.gemini }, body: JSON.stringify(payload),
  });
  const candidate = data.candidates?.[0];
  const providerData = candidate?.content;
  const parts = providerData?.parts ?? [];
  const text = parts.map((part) => part.text ?? '').join('').trim();
  const toolCalls = parts.filter((part) => part.functionCall).map((part, index) => ({ id: `gemini_${request.history.length}_${index}`, name: part.functionCall.name, arguments: part.functionCall.args ?? {} }));
  return { text, toolCalls, providerData };
}

async function runOpenAI(config, id, request) {
  const template = PROVIDERS[id];
  const response = await fetchJSON(`${template.baseUrl}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${providerKeys[id]}` },
    body: JSON.stringify({ model: request.model, messages: toOpenAIMessages(request.history), ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })), tool_choice: 'auto' } : {}), stream: false }),
  }, 180_000);
  const message = response.choices?.[0]?.message;
  if (!message) throw new Error('Anbieter hat keine Antwort geliefert.');
  const toolCalls = (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: parseArguments(call.function.arguments) }));
  return { text: typeof message.content === 'string' ? message.content : '', toolCalls };
}

async function runOllama(request) {
  const response = await fetchJSON('http://127.0.0.1:11434/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: request.model, messages: toOpenAIMessages(request.history), ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) } : {}), stream: false }),
  }, 300_000);
  const message = response.choices?.[0]?.message;
  if (!message) throw new Error('Ollama hat keine Antwort geliefert.');
  return { text: typeof message.content === 'string' ? message.content : '', toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: parseArguments(call.function.arguments) })) };
}
function parseArguments(value) { if (typeof value !== 'string') return value ?? {}; try { return JSON.parse(value); } catch { return {}; } }

async function ollamaStatus() {
  try {
    const version = await fetchJSON('http://127.0.0.1:11434/api/version', {}, 2500);
    const [tags, running] = await Promise.all([fetchJSON('http://127.0.0.1:11434/api/tags'), fetchJSON('http://127.0.0.1:11434/api/ps')]);
    return { available: true, version: version.version ?? 'unbekannt', models: tags.models ?? [], running: running.models ?? [] };
  } catch { return { available: false, version: null, models: [], running: [] }; }
}

async function route(req, res, url) {
  if (!isLoopbackHost(req.headers.host || '')) return send(res, 403, { error: 'Localhost-Zugriff erforderlich.' });
  if (!cors(req, res)) return send(res, 403, { error: 'Ursprung nicht zugelassen. FREIRAUM_ALLOWED_ORIGINS konfigurieren.' });
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/api/status' && req.method === 'GET') {
    const ollama = await ollamaStatus();
    return send(res, 200, { name: 'Freiraum Local Worker', version: '0.1.0', paired: true, ollama: { available: ollama.available, version: ollama.version }, hardware: { platform: process.platform, architecture: process.arch, cpu: os.cpus()[0]?.model ?? 'unbekannt', cores: os.cpus().length, ramTotalBytes: os.totalmem(), ramFreeBytes: os.freemem(), gpu: 'unbekannt', vramBytes: null } });
  }
  if (!authorized(req)) return send(res, 401, { error: 'Worker ist nicht gekoppelt. Pairing-Code in Einstellungen eingeben.' });
  if (url.pathname === '/api/providers' && req.method === 'GET') return send(res, 200, { providers: providerList(), local: { id: 'ollama', label: 'Ollama (lokal)', configured: true, enabled: true, mode: 'local' } });
  if (url.pathname === '/api/providers' && req.method === 'PUT') {
    const body = await readBody(req, 20_000);
    const provider = PROVIDERS[body.id];
    if (!provider) return send(res, 400, { error: 'Unbekannter Provider.' });
    const model = validateModelName(body.model);
    if (typeof body.apiKey !== 'string' || body.apiKey.length < 8 || body.apiKey.length > 5000) return send(res, 400, { error: 'API-Key fehlt oder ist ungültig.' });
    const previous = state.providers[body.id] || {};
    state.providers[body.id] = { model, enabled: body.enabled !== false, freeOnly: body.freeOnly === true, secret: encryptSecret(body.apiKey) };
    providerKeys[body.id] = body.apiKey;
    await saveState();
    return send(res, 200, { provider: publicConfig(body.id, state.providers[body.id]) });
  }
  const providerMatch = url.pathname.match(/^\/api\/providers\/([a-z0-9_-]+)$/);
  if (providerMatch && req.method === 'DELETE') {
    const id = providerMatch[1];
    if (!PROVIDERS[id]) return send(res, 400, { error: 'Unbekannter Provider.' });
    delete state.providers[id]; delete providerKeys[id]; await saveState(); return send(res, 200, { removed: true });
  }
  if (providerMatch && req.method === 'PATCH') {
    const id = providerMatch[1]; const provider = PROVIDERS[id]; const config = state.providers[id];
    if (!provider || !config?.secret) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    const body = await readBody(req, 20_000);
    if (body.model !== undefined) config.model = validateModelName(body.model);
    if (body.enabled !== undefined) config.enabled = body.enabled === true;
    if (body.freeOnly !== undefined) config.freeOnly = body.freeOnly === true;
    await saveState(); return send(res, 200, { provider: publicConfig(id, config) });
  }
  if (providerMatch && req.method === 'POST') {
    const id = providerMatch[1]; const provider = PROVIDERS[id]; const config = state.providers[id];
    if (!provider || !config?.secret) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    const testModel = config.model;
    const request = { model: testModel, history: [{ role: 'user', content: 'Antworte nur mit: Verbindung erfolgreich.' }], tools: [] };
    try { const result = provider.kind === 'gemini' ? await runGemini(config, request) : await runOpenAI(config, id, request); return send(res, 200, { ok: true, model: testModel, response: result.text.slice(0, 100) }); }
    catch (error) { return send(res, 502, { error: error.message }); }
  }
  const modelsMatch = url.pathname.match(/^\/api\/providers\/([a-z0-9_-]+)\/models$/);
  if (modelsMatch && req.method === 'GET') {
    const id = modelsMatch[1]; const provider = PROVIDERS[id]; const config = state.providers[id];
    if (!provider || !config?.enabled || !providerKeys[id]) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    if (!config.freeOnly) return send(res, 402, { error: 'FREE_ONLY blockiert Cloud-Modellabfragen, bis du das kostenlose Kontingent ausdrücklich bestätigt hast.' });
    try {
      let raw;
      if (provider.kind === 'gemini') raw = await fetchJSON(`${provider.baseUrl}/models`, { headers: { 'x-goog-api-key': providerKeys[id] } }, 30_000);
      else raw = await fetchJSON(`${provider.baseUrl}/models`, { headers: { Authorization: `Bearer ${providerKeys[id]}` } }, 30_000);
      const rows = raw.models ?? raw.data ?? [];
      const models = rows.map((item) => ({ id: String(item.name ?? item.id ?? '').replace(/^models\//, ''), label: item.displayName ?? item.name ?? item.id, description: item.description ?? null, contextLength: item.inputTokenLimit ?? item.context_length ?? null, capabilities: item.supportedGenerationMethods ?? null, source: `${provider.label} API` })).filter((item) => item.id);
      return send(res, 200, { models });
    } catch (error) { return send(res, 502, { error: error.message }); }
  }
  if (url.pathname === '/api/chat' && req.method === 'POST') {
    const body = await readBody(req, 2_000_000);
    const id = String(body.providerId || ''); const provider = requireProvider(id);
    if (!provider) return send(res, 400, { error: 'Provider nicht registriert.' });
    const model = validateModelName(body.model);
    const history = validateMessages(body.history);
    const config = state.providers[id];
    if (id !== 'ollama' && (!config?.enabled || !providerKeys[id])) return send(res, 403, { error: 'Provider ist nicht aktiviert oder API-Key fehlt.' });
    if (id !== 'ollama' && !config.freeOnly) return send(res, 402, { error: 'FREE_ONLY blockiert diesen Cloud-Provider. Aktiviere ihn erst nach ausdrücklicher Prüfung deines kostenlosen Kontingents und der Billing-Einstellungen.' });
    if (id === 'openrouter' && !model.endsWith(':free')) return send(res, 402, { error: 'FREE_ONLY erlaubt bei OpenRouter nur Modell-IDs mit :free.' });
    try {
      const result = provider.kind === 'ollama' ? await runOllama({ model, history, tools: body.tools ?? [] }) : provider.kind === 'gemini' ? await runGemini(config, { model, history, tools: body.tools ?? [] }) : await runOpenAI(config, id, { model, history, tools: body.tools ?? [] });
      return send(res, 200, result);
    } catch (error) { return send(res, 502, { error: error.message }); }
  }
  if (url.pathname === '/api/ollama/models' && req.method === 'GET') {
    const result = await ollamaStatus();
    return send(res, result.available ? 200 : 503, result);
  }
  if (url.pathname === '/api/ollama/pull' && req.method === 'POST') {
    const body = await readBody(req, 20_000); const model = validateModelName(body.model);
    if (!/^[\w./-]+(?::[\w.-]+)?$/.test(model)) return send(res, 400, { error: 'Nur Modell-IDs der Ollama Library sind zugelassen.' });
    const result = await fetch('http://127.0.0.1:11434/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, stream: true }), signal: AbortSignal.timeout(1000 * 60 * 60) });
    if (!result.ok || !result.body) return send(res, 502, { error: 'Ollama konnte den Modell-Download nicht starten.' });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const reader = result.body.getReader();
    try { while (true) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); } res.end(); }
    catch { res.destroy(); }
    return;
  }
  if (url.pathname === '/api/ollama/test' && req.method === 'POST') {
    const body = await readBody(req, 20_000); const model = validateModelName(body.model);
    try { const data = await fetchJSON('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, prompt: 'Antworte nur mit: bereit', stream: false, keep_alive: '5m' }) }, 300_000); return send(res, 200, { ok: true, response: data.response ?? '', duration: data.total_duration ?? null }); }
    catch (error) { return send(res, 502, { error: error.message }); }
  }
  if (url.pathname === '/api/ollama/unload' && req.method === 'POST') {
    const body = await readBody(req, 20_000); const model = validateModelName(body.model);
    try { await fetchJSON('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, prompt: '', stream: false, keep_alive: 0 }) }, 30_000); return send(res, 200, { stopped: true }); }
    catch (error) { return send(res, 502, { error: error.message }); }
  }
  const deleteModel = url.pathname.match(/^\/api\/ollama\/models\/([\w./:-]+)$/);
  if (deleteModel && req.method === 'DELETE') {
    const model = validateModelName(decodeURIComponent(deleteModel[1]));
    try { await fetchJSON('http://127.0.0.1:11434/api/delete', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) }, 60_000); return send(res, 200, { deleted: true }); }
    catch (error) { return send(res, 502, { error: error.message }); }
  }
  if (url.pathname === '/api/catalog/huggingface' && req.method === 'GET') {
    const query = (url.searchParams.get('q') ?? '').slice(0, 120);
    if (query.length < 2) return send(res, 200, { models: [] });
    const upstream = new URL('https://huggingface.co/api/models');
    upstream.searchParams.set('search', query); upstream.searchParams.set('limit', '30'); upstream.searchParams.set('sort', 'downloads'); upstream.searchParams.set('direction', '-1');
    try {
      const models = await fetchJSON(upstream.toString(), { headers: { Accept: 'application/json' } }, 30_000);
      return send(res, 200, { models: models.map((item) => ({ id: item.id ?? item.modelId, downloads: item.downloads ?? null, likes: item.likes ?? null, lastModified: item.lastModified ?? null, pipeline: item.pipeline_tag ?? null, license: item.cardData?.license ?? item.tags?.find((tag) => tag.startsWith('license:'))?.slice(8) ?? null, tags: (item.tags ?? []).slice(0, 12), source: 'Hugging Face Hub API' })) });
    } catch (error) { return send(res, 502, { error: error.message }); }
  }
  return send(res, 404, { error: 'Route nicht gefunden.' });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`); }
  catch { return send(res, 400, { error: 'Ungültige Anfrage.' }); }
  void route(req, res, url).catch((error) => {
    if (!res.headersSent) send(res, 500, { error: error instanceof Error ? error.message : 'Worker-Fehler.' });
    else res.destroy();
  });
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Freiraum Local Worker läuft auf http://${HOST}:${PORT}\n`);
  process.stdout.write(`Zugelassene Browser-Ursprünge: ${[...ORIGINS].join(', ')}\n`);
  process.stdout.write(`Pairing-Code (nur lokal aufbewahren): ${pairingToken}\n`);
  process.stdout.write('Provider-Secrets werden mit AES-256-GCM verschlüsselt; Schlüssel bleibt nur im Arbeitsspeicher dieses Prozesses.\n');
});

process.on('SIGINT', () => { server.close(() => process.exit(0)); });
