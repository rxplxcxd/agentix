/**
 * MCP-Verbindungsaufbau (isomorph: Browser und Cloud-Worker) auf Basis des offiziellen MCP-SDK v2.
 * Versionsverhandlung „auto“: zuerst server/discover (Protokoll 2026-07-28, ohne Sitzungen), sonst klassischer
 * initialize-Handshake (2025-11-25 und älter). Streamable HTTP mit Rückfall auf das veraltete HTTP+SSE.
 */
import { Client, SSEClientTransport, StreamableHTTPClientTransport, type Transport } from '@modelcontextprotocol/client';
import { classifyTool } from './policy';
import type { DiscoveredTool } from './types';

export const AGENTIX_CLIENT = { name: 'agentix', version: '2.1.0' };

export interface OpenedClient {
  client: Client;
  transport: Transport;
  protocol: { version: string | null; era: 'modern' | 'legacy' | null };
  serverInfo: { name: string; version: string } | null;
  instructions: string | null;
}

export function newClient() {
  // Keine Sampling-/Elicitation-/Roots-Fähigkeiten: Server können darüber keine Modellaufrufe oder Nutzerdialoge auslösen.
  return new Client(AGENTIX_CLIENT, { capabilities: {}, versionNegotiation: { mode: 'auto' } } as never);
}

function describe(client: Client, transport: Transport): OpenedClient {
  const info = client.getServerVersion();
  const era = (client as unknown as { getProtocolEra?: () => 'modern' | 'legacy' | undefined }).getProtocolEra?.() ?? null;
  return { client, transport, protocol: { version: client.getNegotiatedProtocolVersion() ?? null, era }, serverInfo: info ? { name: info.name, version: info.version } : null, instructions: client.getInstructions() ?? null };
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}: Zeitüberschreitung nach ${Math.round(ms / 1000)} s`)), ms); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Verbindet per HTTP. Bei Streamable-HTTP-Fehlern (404/405) wird das ältere HTTP+SSE versucht. */
export async function openHttpClient(spec: { type: 'streamable-http' | 'sse'; url: string }, init: { headers: Record<string, string>; fetch?: typeof fetch; timeoutMs?: number; authProvider?: unknown }): Promise<OpenedClient> {
  const url = new URL(spec.url);
  const requestInit: RequestInit = { headers: init.headers };
  const timeout = init.timeoutMs ?? 30_000;
  const attempt = async (type: 'streamable-http' | 'sse') => {
    const client = newClient();
    const transport = type === 'sse'
      ? new SSEClientTransport(url, { requestInit, fetch: init.fetch, authProvider: init.authProvider as never } as never)
      : new StreamableHTTPClientTransport(url, { requestInit, fetch: init.fetch, authProvider: init.authProvider as never } as never);
    try {
      await withTimeout(client.connect(transport as Transport), timeout, 'Verbindungsaufbau');
      return describe(client, transport as Transport);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  };
  if (spec.type === 'sse') return attempt('sse');
  try { return await attempt('streamable-http'); }
  catch (error) {
    const text = String((error as Error)?.message ?? error);
    if (/\b(404|405)\b|Method Not Allowed|Not Found/i.test(text)) {
      try { return await attempt('sse'); } catch { /* ursprünglichen Fehler melden */ }
    }
    throw error;
  }
}

export interface Discovery { tools: DiscoveredTool[]; resources: Array<{ uri: string; name: string; mimeType?: string | null }>; prompts: Array<{ name: string; description?: string | null }> }

/** Erkennt Werkzeuge (mit Pagination), Ressourcen und Prompts – soweit vom Server angeboten. */
export async function discover(client: Client, limits = { tools: 300, resources: 200, prompts: 100 }, timeoutMs = 30_000): Promise<Discovery> {
  const caps = client.getServerCapabilities() ?? {};
  const tools: DiscoveredTool[] = [];
  if (caps.tools) {
    let cursor: string | undefined;
    do {
      const page = await withTimeout(client.listTools(cursor ? { cursor } : undefined), timeoutMs, 'tools/list');
      for (const tool of page.tools) {
        const annotations = tool.annotations ? { readOnlyHint: tool.annotations.readOnlyHint, destructiveHint: tool.annotations.destructiveHint, idempotentHint: tool.annotations.idempotentHint, openWorldHint: tool.annotations.openWorldHint, title: tool.annotations.title } : null;
        tools.push({ name: tool.name, title: tool.title ?? annotations?.title ?? null, description: String(tool.description ?? '').slice(0, 2000), inputSchema: (tool.inputSchema ?? { type: 'object' }) as Record<string, unknown>, annotations, level: classifyTool({ name: tool.name, description: tool.description, annotations }) });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor && tools.length < limits.tools);
  }
  const resources: Discovery['resources'] = [];
  if (caps.resources) {
    try {
      const page = await withTimeout(client.listResources(), timeoutMs, 'resources/list');
      for (const resource of page.resources.slice(0, limits.resources)) resources.push({ uri: resource.uri, name: resource.name, mimeType: resource.mimeType ?? null });
    } catch { /* optional */ }
  }
  const prompts: Discovery['prompts'] = [];
  if (caps.prompts) {
    try {
      const page = await withTimeout(client.listPrompts(), timeoutMs, 'prompts/list');
      for (const prompt of page.prompts.slice(0, limits.prompts)) prompts.push({ name: prompt.name, description: prompt.description ?? null });
    } catch { /* optional */ }
  }
  return { tools: tools.slice(0, limits.tools), resources, prompts };
}

/** Wandelt ein MCP-Werkzeugergebnis in Text (+ Binärinhalte zur Ablage). */
export function renderToolResult(result: { content?: Array<Record<string, unknown>>; structuredContent?: unknown; isError?: boolean }, maxChars = 30_000): { text: string; isError: boolean; binaries: Array<{ mime: string; base64: string; kind: 'image' | 'audio' | 'blob' }> } {
  const parts: string[] = []; const binaries: Array<{ mime: string; base64: string; kind: 'image' | 'audio' | 'blob' }> = [];
  for (const block of result.content ?? []) {
    if (block.type === 'text') parts.push(String(block.text ?? ''));
    else if (block.type === 'image' || block.type === 'audio') { binaries.push({ mime: String(block.mimeType ?? 'application/octet-stream'), base64: String(block.data ?? ''), kind: block.type }); parts.push(`[${block.type === 'image' ? 'Bild' : 'Audio'} ${String(block.mimeType)} – als Ergebnisdatei gespeichert]`); }
    else if (block.type === 'resource_link') parts.push(`[Ressource: ${String(block.name ?? '')} ${String(block.uri ?? '')}]`);
    else if (block.type === 'resource') {
      const resource = block.resource as { uri?: string; text?: string; blob?: string; mimeType?: string } | undefined;
      if (resource?.text) parts.push(`[Ressource ${resource.uri}]\n${resource.text}`);
      else if (resource?.blob) { binaries.push({ mime: resource.mimeType ?? 'application/octet-stream', base64: resource.blob, kind: 'blob' }); parts.push(`[Binärressource ${resource.uri}]`); }
    }
  }
  if (!parts.length && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  let text = parts.join('\n').trim() || '(leeres Ergebnis)';
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n… [${text.length - maxChars} Zeichen gekürzt]`;
  return { text, isError: Boolean(result.isError), binaries };
}

/** Entfernt bekannte Geheimnisse aus Texten (Timeline, Logs, Modellkontext). */
export function redact(text: string, secrets: string[]): string {
  let output = text;
  for (const secret of secrets) if (secret && secret.length >= 6) output = output.split(secret).join('***');
  return output;
}

/** Eingabe-Zusammenfassung für die Timeline: Felder mit Geheimnis-Namen werden maskiert. */
export function summarizeArgs(args: Record<string, unknown>, secrets: string[]): string {
  const masked = Object.fromEntries(Object.entries(args).map(([key, value]) => [key, /token|secret|password|passwd|api.?key|authorization|cookie/i.test(key) ? '***' : typeof value === 'string' && value.length > 200 ? `${value.slice(0, 200)}…` : value]));
  return redact(JSON.stringify(masked).slice(0, 800), secrets);
}
