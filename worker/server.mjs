import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import dns from 'node:dns/promises';
import net from 'node:net';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const HOST = '127.0.0.1';
const PORT = Number(process.env.FREIRAUM_WORKER_PORT || 4318);
const DATA_DIR = process.env.FREIRAUM_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'FreiraumAgent');
const STATE_PATH = path.join(DATA_DIR, 'providers.enc.json');
const PAIR_PATH = path.join(DATA_DIR, 'pairing-token');
const DEFAULT_ORIGINS = ['https://rxplxcxd.github.io', 'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173'];
const ORIGINS = new Set((process.env.FREIRAUM_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean).concat(DEFAULT_ORIGINS));
const PROVIDERS = {
  openai: { id: 'openai', label: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', needsKey: true },
  gemini: { id: 'gemini', label: 'Google AI Studio · Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', needsKey: true },
  kimi: { id: 'kimi', label: 'Kimi / Moonshot AI', kind: 'openai', baseUrl: 'https://api.moonshot.ai/v1', needsKey: true },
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
state.providers ??= {};
state.usage ??= {};
let masterKey = null;
let providerKeys = {};

async function readEncryptedState() {
  try { return JSON.parse(await fs.readFile(STATE_PATH, 'utf8')); }
  catch { return { salt: randomBytes(16).toString('base64'), providers: {} }; }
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
  if (!masterKey) throw new Error('Zuerst den verschlüsselten Schlüsselspeicher entsperren.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decryptText(entry, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(entry.data, 'base64')), decipher.final()]).toString('utf8');
}

function encryptText(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

async function unlockVault(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12 || passphrase.length > 256) throw new Error('Bitte ein Passwort mit mindestens 12 Zeichen eingeben.');
  const candidate = scryptSync(passphrase, Buffer.from(state.salt, 'base64'), 32);
  if (state.verifier) {
    try { if (decryptText(state.verifier, candidate) !== 'freiraum-local-vault-v1') throw new Error('Falsches Passwort.'); }
    catch { throw new Error('Das Passwort stimmt nicht. Provider-Schlüssel wurden nicht entsperrt.'); }
  } else if (Object.values(state.providers ?? {}).some((entry) => entry.secret)) {
    try { decryptKeys(state, candidate); }
    catch { throw new Error('Das Passwort stimmt nicht. Provider-Schlüssel wurden nicht entsperrt.'); }
  }
  masterKey = candidate;
  providerKeys = decryptKeys(state, masterKey);
  if (!state.verifier) { state.verifier = encryptText('freiraum-local-vault-v1', masterKey); await saveState(); }
  return { unlocked: true, configured: true };
}

async function saveState() {
  const data = JSON.stringify(state, null, 2);
  const temp = `${STATE_PATH}.tmp`;
  await fs.writeFile(temp, data, { mode: 0o600 });
  await fs.rename(temp, STATE_PATH);
}

function usageKey(providerId, model) { return JSON.stringify([providerId, model]); }
function quotaFailure(error) {
  const code = String(error?.providerCode ?? '').toUpperCase();
  const message = String(error?.message ?? '').toLowerCase();
  return error?.statusCode === 429 || code.includes('RESOURCE_EXHAUSTED') || code.includes('QUOTA') || (error?.statusCode === 403 && /quota|rate.?limit|resource.?exhausted/.test(message));
}
function recordModelUsage(providerId, model, success, usage = {}, error = null) {
  const key = usageKey(providerId, model);
  const row = state.usage[key] ??= { providerId, model, requests: 0, successful: 0, failed: 0, inputTokens: 0, outputTokens: 0, tokenUsageReported: false, lastUsedAt: null, limitStatus: 'unknown', lastError: null };
  row.requests += 1;
  row.successful += success ? 1 : 0;
  row.failed += success ? 0 : 1;
  row.inputTokens += Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
  row.outputTokens += Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0;
  if (usage.reported === true) row.tokenUsageReported = true;
  row.lastUsedAt = new Date().toISOString();
  if (success) row.lastError = null;
  else {
    row.lastError = String(error?.message ?? 'Anbieteraufruf fehlgeschlagen').slice(0, 300);
    if (quotaFailure(error)) row.limitStatus = 'rate-limited';
  }
}
function providerLimitStatus(providerId, model) {
  return state.usage[usageKey(providerId, model)]?.limitStatus ?? 'unknown';
}
async function callProvider(providerId, model, request) {
  let result;
  try {
    const config = state.providers[providerId];
    const provider = requireProvider(providerId);
    if (!provider) throw new Error('Provider nicht registriert.');
    if (provider.custom) await assertPublicProviderHost(provider.baseUrl);
    result = provider.kind === 'ollama'
      ? await runOllama({ ...request, model })
      : provider.kind === 'gemini'
        ? await runGemini(config, { ...request, model })
        : await runOpenAI(config, providerId, { ...request, model });
    recordModelUsage(providerId, model, true, result.usage);
    await saveState();
    return { ...result, providerId, model };
  } catch (error) {
    recordModelUsage(providerId, model, false, {}, error);
    await saveState();
    throw error;
  }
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
const privateAddresses = new net.BlockList();
for (const [subnet, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) privateAddresses.addSubnet(subnet, prefix, 'ipv4');
for (const [subnet, prefix] of [['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) privateAddresses.addSubnet(subnet, prefix, 'ipv6');
function validateCustomBaseUrl(value) {
  if (typeof value !== 'string' || value.length > 500) throw new Error('Bitte eine gültige öffentliche HTTPS-API-Basis-URL eingeben.');
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('Die API-Basis-URL ist ungültig.'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || net.isIP(host) || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Eigene Provider benötigen eine öffentliche HTTPS-URL ohne Zugangsdaten, Query oder Fragment.');
  return url.toString().replace(/\/$/, '');
}
async function assertPublicProviderHost(baseUrl) {
  const host = new URL(baseUrl).hostname;
  const addresses = await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address, family }) => privateAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6'))) throw new Error('Der Provider-Endpunkt löst auf ein privates oder reserviertes Netzwerk auf und wurde blockiert.');
}
function providerTemplate(id) {
  if (PROVIDERS[id]) return PROVIDERS[id];
  const custom = state.providers[id]?.custom;
  return /^custom_[a-z0-9_-]{1,90}$/.test(id) && custom?.baseUrl
    ? { id, label: custom.label, kind: 'openai', baseUrl: custom.baseUrl, needsKey: true, custom: true }
    : null;
}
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
  return providerTemplate(id);
}
function publicConfig(id, config) {
  const provider = requireProvider(id);
  return { id, label: provider?.label ?? id, ...(provider?.custom ? { baseUrl: provider.baseUrl } : {}), model: config.model || '', enabled: Boolean(config.enabled), freeOnly: Boolean(config.freeOnly), configured: Boolean(config.secret || id === 'ollama'), mode: id === 'ollama' ? 'local' : config.freeOnly ? 'user-confirmed-free-tier' : 'blocked-until-free-tier-confirmed', custom: Boolean(provider?.custom) };
}
function providerList() {
  return [...Object.keys(PROVIDERS), ...Object.keys(state.providers).filter((id) => id.startsWith('custom_'))].map((id) => publicConfig(id, state.providers[id] || {}));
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
function decodeHtml(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/gi, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
function plainHtml(value) {
  return decodeHtml(value.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function validateOllamaLibraryId(value) {
  const model = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,80})?$/.test(model) || model.includes('..')) throw new Error('Ungültige Ollama-Library-ID.');
  return model;
}
async function fetchOllamaLibraryPage(url) {
  const response = await fetch(url, { redirect: 'error', headers: { Accept: 'text/html', 'User-Agent': 'Freiraum-Model-Hub/1.0' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Ollama Library antwortete mit HTTP ${response.status}.`);
  return response.text();
}
function parseOllamaVariants(html, model) {
  const marker = '<div class="group px-4 py-3">';
  const blocks = html.split(marker).slice(1);
  const variants = [];
  const seen = new Set();
  for (const block of blocks) {
    const match = block.match(/href="\/library\/([^"?#]+)"/);
    if (!match) continue;
    const id = decodeHtml(match[1]);
    if (!id.startsWith(`${model}:`) || seen.has(id)) continue;
    seen.add(id);
    const text = plainHtml(block.slice(0, 3000));
    const size = text.match(/\b\d+(?:\.\d+)?\s*(?:GB|MB|TB)(?:\s*[-–]\s*\d+(?:\.\d+)?\s*(?:GB|MB|TB))?/i)?.[0]?.replace(/\s+/g, ' ') ?? null;
    const contextLength = text.match(/\b\d+(?:\.\d+)?\s*[KM]\s+context window/i)?.[0] ?? null;
    const tag = id.slice(model.length + 1);
    variants.push({ id, tag, sizeEstimate: size, contextLength, source: 'Ollama Library tags page' });
    if (variants.length >= 40) break;
  }
  return variants;
}
async function fetchJSON(url, options = {}, timeout = 120_000) {
  const response = await fetch(url, { redirect: 'error', ...options, signal: AbortSignal.timeout(timeout) });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 500) }; }
  if (!response.ok) {
    const error = new Error(data.error?.message || data.message || `Anbieter antwortete mit HTTP ${response.status}`);
    error.statusCode = response.status;
    error.providerCode = data.error?.status ?? data.error?.code ?? data.status ?? '';
    throw error;
  }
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
  return { text, toolCalls, providerData, usage: { inputTokens: data.usageMetadata?.promptTokenCount ?? 0, outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0, totalTokens: data.usageMetadata?.totalTokenCount ?? 0, reported: Boolean(data.usageMetadata) } };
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
  return { text: typeof message.content === 'string' ? message.content : '', toolCalls, usage: { inputTokens: response.usage?.prompt_tokens ?? response.usage?.input_tokens ?? 0, outputTokens: response.usage?.completion_tokens ?? response.usage?.output_tokens ?? 0, totalTokens: response.usage?.total_tokens ?? 0, reported: Boolean(response.usage) } };
}

async function runOllama(request) {
  const response = await fetchJSON('http://127.0.0.1:11434/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: request.model, messages: toOpenAIMessages(request.history), ...(request.tools?.length ? { tools: request.tools.map((tool) => ({ type: 'function', function: tool })) } : {}), stream: false }),
  }, 300_000);
  const message = response.choices?.[0]?.message;
  if (!message) throw new Error('Ollama hat keine Antwort geliefert.');
  return { text: typeof message.content === 'string' ? message.content : '', toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: parseArguments(call.function.arguments) })), usage: { inputTokens: response.usage?.prompt_tokens ?? 0, outputTokens: response.usage?.completion_tokens ?? 0, totalTokens: response.usage?.total_tokens ?? 0, reported: Boolean(response.usage) } };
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
  if (url.pathname === '/api/connect' && req.method === 'GET') {
    const configured = Boolean(state.verifier || Object.values(state.providers ?? {}).some((entry) => entry.secret));
    return send(res, 200, { token: pairingToken, vault: { configured, unlocked: Boolean(masterKey) } });
  }
  if (url.pathname === '/api/status' && req.method === 'GET') {
    const ollama = await ollamaStatus();
    const configured = Boolean(state.verifier || Object.values(state.providers ?? {}).some((entry) => entry.secret));
    return send(res, 200, { name: 'Freiraum PC-Dienst', version: '0.3.0', paired: true, vault: { configured, unlocked: Boolean(masterKey) }, ollama: { available: ollama.available, version: ollama.version }, hardware: { platform: process.platform, architecture: process.arch, cpu: os.cpus()[0]?.model ?? 'unbekannt', cores: os.cpus().length, ramTotalBytes: os.totalmem(), ramFreeBytes: os.freemem(), gpu: 'unbekannt', vramBytes: null } });
  }
  if (!authorized(req)) return send(res, 401, { error: 'Worker ist nicht gekoppelt. Pairing-Code in Einstellungen eingeben.' });
  if (url.pathname === '/api/unlock' && req.method === 'POST') {
    const body = await readBody(req, 2_000);
    try { return send(res, 200, await unlockVault(body.passphrase)); }
    catch (error) { return send(res, 401, { error: error instanceof Error ? error.message : 'Speicher konnte nicht entsperrt werden.' }); }
  }
  if (url.pathname === '/api/lock' && req.method === 'POST') {
    masterKey = null; providerKeys = {};
    return send(res, 200, { locked: true });
  }
  if (url.pathname === '/api/shutdown' && req.method === 'POST') {
    masterKey = null; providerKeys = {};
    send(res, 200, { stopping: true });
    setTimeout(() => server.close(() => process.exit(0)), 100);
    return;
  }
  if (url.pathname === '/api/providers' && req.method === 'GET') return send(res, 200, { providers: providerList(), local: { id: 'ollama', label: 'Ollama (lokal)', configured: true, enabled: true, mode: 'local' } });
  if (url.pathname === '/api/usage' && req.method === 'GET') return send(res, 200, { models: Object.values(state.usage).sort((a, b) => String(b.lastUsedAt).localeCompare(String(a.lastUsedAt))), source: 'Gemessene Anfragen dieses PC-Dienstes', quotaSource: 'Providerkontingente werden nicht direkt ausgelesen.' });
  if (url.pathname === '/api/providers' && req.method === 'PUT') {
    if (!masterKey) return send(res, 423, { error: 'Entsperre zuerst den verschlüsselten Schlüsselspeicher.' });
    const body = await readBody(req, 20_000);
    const id = String(body.id ?? '');
    let provider = PROVIDERS[id];
    let custom = null;
    if (!provider && /^custom_[a-z0-9_-]{1,90}$/.test(id)) {
      if (typeof body.label !== 'string' || !body.label.trim() || body.label.trim().length > 80) return send(res, 400, { error: 'Bitte einen Namen mit höchstens 80 Zeichen eingeben.' });
      try { custom = { label: body.label.trim(), baseUrl: validateCustomBaseUrl(body.baseUrl) }; }
      catch (error) { return send(res, 400, { error: error.message }); }
      provider = { id, label: custom.label, kind: 'openai', baseUrl: custom.baseUrl, needsKey: true, custom: true };
      try { await assertPublicProviderHost(custom.baseUrl); }
      catch (error) { return send(res, 400, { error: error.message }); }
    }
    if (!provider) return send(res, 400, { error: 'Unbekannter Provider.' });
    const model = validateModelName(body.model);
    if (typeof body.apiKey !== 'string' || body.apiKey.length < 8 || body.apiKey.length > 5000) return send(res, 400, { error: 'API-Key fehlt oder ist ungültig.' });
    const previous = state.providers[id] || {};
    state.providers[id] = { ...previous, model, enabled: body.enabled !== false, freeOnly: body.freeOnly === true, secret: encryptSecret(body.apiKey), ...(custom ? { custom } : {}) };
    providerKeys[id] = body.apiKey;
    await saveState();
    return send(res, 200, { provider: publicConfig(id, state.providers[id]) });
  }
  const providerMatch = url.pathname.match(/^\/api\/providers\/([a-z0-9_-]+)$/);
  if (providerMatch && req.method === 'DELETE') {
    const id = providerMatch[1];
    if (!providerTemplate(id)) return send(res, 400, { error: 'Unbekannter Provider.' });
    delete state.providers[id]; delete providerKeys[id]; await saveState(); return send(res, 200, { removed: true });
  }
  if (providerMatch && req.method === 'PATCH') {
    const id = providerMatch[1]; const provider = providerTemplate(id); const config = state.providers[id];
    if (!provider || !config?.secret) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    const body = await readBody(req, 20_000);
    if (body.model !== undefined) config.model = validateModelName(body.model);
    if (body.enabled !== undefined) config.enabled = body.enabled === true;
    if (body.freeOnly !== undefined) config.freeOnly = body.freeOnly === true;
    if (body.clearLimit === true && typeof body.limitModel === 'string') {
      const row = state.usage[usageKey(id, body.limitModel)];
      if (row) { row.limitStatus = 'unknown'; row.lastError = null; }
    }
    await saveState(); return send(res, 200, { provider: publicConfig(id, config) });
  }
  if (providerMatch && req.method === 'POST') {
    const id = providerMatch[1]; const provider = providerTemplate(id); const config = state.providers[id];
    if (!provider || !config?.secret) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    if (!masterKey) return send(res, 423, { error: 'Entsperre zuerst den verschlüsselten Schlüsselspeicher.' });
    const testModel = config.model;
    if (providerLimitStatus(id, testModel) === 'rate-limited') return send(res, 429, { error: 'Dieses Modell wurde wegen eines Limits pausiert. Prüfe das Kontingent beim Anbieter und setze die Sperre danach manuell zurück.' });
    const request = { history: [{ role: 'user', content: 'Antworte nur mit: Verbindung erfolgreich.' }], tools: [] };
    try { const result = await callProvider(id, testModel, request); return send(res, 200, { ok: true, model: testModel, response: result.text.slice(0, 100), usage: result.usage }); }
    catch (error) { return send(res, 502, { error: error.message }); }
  }
  const modelsMatch = url.pathname.match(/^\/api\/providers\/([a-z0-9_-]+)\/models$/);
  if (modelsMatch && req.method === 'GET') {
    const id = modelsMatch[1]; const provider = providerTemplate(id); const config = state.providers[id];
    if (!masterKey) return send(res, 423, { error: 'Entsperre zuerst den verschlüsselten Schlüsselspeicher.' });
    if (!provider || !config?.enabled || !providerKeys[id]) return send(res, 404, { error: 'Provider nicht konfiguriert.' });
    if (!config.freeOnly) return send(res, 402, { error: 'FREE_ONLY blockiert Cloud-Modellabfragen, bis du das kostenlose Kontingent ausdrücklich bestätigt hast.' });
    try {
      if (provider.custom) await assertPublicProviderHost(provider.baseUrl);
      let raw;
      if (provider.kind === 'gemini') raw = await fetchJSON(`${provider.baseUrl}/models`, { headers: { 'x-goog-api-key': providerKeys[id] } }, 30_000);
      else raw = await fetchJSON(`${provider.baseUrl}/models`, { headers: { Authorization: `Bearer ${providerKeys[id]}` } }, 30_000);
      const rows = raw.models ?? raw.data ?? [];
      let models = rows.map((item) => {
        const id = String(item.name ?? item.id ?? '').replace(/^models\//, '');
        const freeVariant = id === 'openrouter/free' || id.endsWith(':free') || (item.pricing?.prompt === '0' && item.pricing?.completion === '0');
        return { id, label: item.displayName ?? item.name ?? item.id, description: item.description ?? null, contextLength: item.inputTokenLimit ?? item.context_length ?? null, capabilities: item.supportedGenerationMethods ?? item.architecture?.input_modalities ?? null, freeVariant, source: `${provider.label} API` };
      }).filter((item) => item.id);
      if (id === 'gemini') models = models.filter((item) => Array.isArray(item.capabilities) && item.capabilities.includes('generateContent'));
      if (id === 'openrouter' && config.freeOnly) models = models.filter((item) => item.id === 'openrouter/free' || item.id.endsWith(':free'));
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
    if (id !== 'ollama' && !masterKey) return send(res, 423, { error: 'Entsperre zuerst den verschlüsselten Schlüsselspeicher.' });
    if (id !== 'ollama' && (!config?.enabled || !providerKeys[id])) return send(res, 403, { error: 'Provider ist nicht aktiviert oder API-Key fehlt.' });
    if (id !== 'ollama' && !config.freeOnly) return send(res, 402, { error: 'FREE_ONLY blockiert diesen Cloud-Provider. Aktiviere ihn erst nach ausdrücklicher Prüfung deines kostenlosen Kontingents und der Billing-Einstellungen.' });
    if (id === 'openrouter' && model !== 'openrouter/free' && !model.endsWith(':free')) return send(res, 402, { error: 'FREE_ONLY erlaubt bei OpenRouter nur openrouter/free oder Modell-IDs mit :free.' });
    if (providerLimitStatus(id, model) === 'rate-limited') return send(res, 429, { error: 'Dieses Modell wurde wegen eines Provider-Limits pausiert. Prüfe das Kontingent und setze den Status in Ressourcen manuell zurück.' });
    try {
      const result = await callProvider(id, model, { history, tools: body.tools ?? [] });
      return send(res, 200, result);
    } catch (primaryError) {
      const gemini = state.providers.gemini;
      const fallbackModel = gemini?.model;
      const canFallback = body.allowFallback !== false && id !== 'gemini' && gemini?.enabled && gemini?.freeOnly && providerKeys.gemini && fallbackModel && providerLimitStatus('gemini', fallbackModel) !== 'rate-limited';
      if (!canFallback) return send(res, primaryError.statusCode === 429 ? 429 : 502, { error: primaryError.message, providerId: id, model });
      try {
        const result = await callProvider('gemini', fallbackModel, { history, tools: body.tools ?? [] });
        return send(res, 200, { ...result, fallbackFrom: { providerId: id, model }, fallbackNotice: 'Der ausgewählte Anbieter war nicht verfügbar. Diese Antwort kam vom konfigurierten Gemini-Fallback.' });
      } catch (fallbackError) {
        return send(res, fallbackError.statusCode === 429 ? 429 : 502, { error: `Hauptanbieter fehlgeschlagen: ${primaryError.message} Gemini-Fallback ebenfalls fehlgeschlagen: ${fallbackError.message}`, providerId: 'gemini', model: fallbackModel, fallbackFrom: { providerId: id, model } });
      }
    }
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
    try { const data = await fetchJSON('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, prompt: 'Antworte nur mit: bereit', stream: false, keep_alive: '5m' }) }, 300_000); recordModelUsage('ollama', model, true, { inputTokens: data.prompt_eval_count ?? 0, outputTokens: data.eval_count ?? 0, reported: Number.isFinite(data.prompt_eval_count) || Number.isFinite(data.eval_count) }); await saveState(); return send(res, 200, { ok: true, response: data.response ?? '', duration: data.total_duration ?? null }); }
    catch (error) { recordModelUsage('ollama', model, false, {}, error); await saveState(); return send(res, 502, { error: error.message }); }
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
  if (url.pathname === '/api/catalog/ollama' && req.method === 'GET') {
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 120);
    if (query.length < 2) return send(res, 200, { models: [], source: 'Ollama Library search' });
    const catalogUrl = new URL('https://ollama.com/search'); catalogUrl.searchParams.set('q', query);
    try {
      const html = await fetchOllamaLibraryPage(catalogUrl.toString());
      const cards = [...html.matchAll(/<li\b[\s\S]*?<\/li>/gi)].map((match) => match[0]);
      const models = [];
      const seen = new Set();
      for (const card of cards) {
        const link = card.match(/href="\/library\/([^"?#]+)"/i);
        if (!link) continue;
        const id = decodeHtml(link[1]);
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,120}$/.test(id) || id.includes('..') || seen.has(id)) continue;
        const heading = card.match(/<h2\b[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/i);
        const description = card.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);
        const downloads = card.match(/title="([\d,.]+) downloads?"/i);
        seen.add(id);
        models.push({ id, label: decodeHtml(heading?.[1] ?? plainHtml(heading?.[2] ?? id)), description: description ? plainHtml(description[1]).slice(0, 500) : '', downloads: downloads?.[1] ?? null, source: 'Ollama Library search' });
        if (models.length >= 30) break;
      }
      return send(res, 200, { models, source: 'Ollama Library search' });
    } catch (error) { return send(res, 502, { error: `Ollama-Modellkatalog konnte nicht geladen werden: ${error.message}` }); }
  }
  const ollamaTagsMatch = url.pathname.match(/^\/api\/catalog\/ollama\/([^/]+)\/tags$/);
  if (ollamaTagsMatch && req.method === 'GET') {
    let model;
    try { model = validateOllamaLibraryId(decodeURIComponent(ollamaTagsMatch[1])); }
    catch (error) { return send(res, 400, { error: error.message }); }
    const libraryPath = encodeURIComponent(model).replaceAll('%2F', '/');
    try {
      const html = await fetchOllamaLibraryPage(`https://ollama.com/library/${libraryPath}/tags`);
      return send(res, 200, { model, variants: parseOllamaVariants(html, model), source: 'Ollama Library tags page' });
    } catch (error) { return send(res, 502, { error: `Ollama-Modellvarianten konnten nicht geladen werden: ${error.message}` }); }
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
  process.stdout.write(`Freiraum PC-Dienst ${PORT} bereit; Provider-Schlüssel bleiben im verschlüsselten lokalen Tresor.\n`);
});

process.on('SIGINT', () => { server.close(() => process.exit(0)); });
