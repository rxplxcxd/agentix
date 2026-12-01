/**
 * TEST-DOPPELGÄNGER: MCP-Server über Streamable HTTP (offizielles SDK v2, createMcpHandler: 2026-07-28 und
 * zustandsloser 2025-Rückfall) sowie eine kleine REST-API für API-Integrationen. Nur für Tests.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';

async function toRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value); else if (Array.isArray(value)) headers.set(key, value.join(', '));
  return new Request(new URL(req.url ?? '/', origin), { method: req.method, headers, body: ['GET', 'HEAD', 'DELETE'].includes(req.method ?? 'GET') || !chunks.length ? undefined : Buffer.concat(chunks) });
}

async function send(res: ServerResponse, response: Response) {
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  if (!response.body) { res.end(); return; }
  const reader = response.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); }
  res.end();
}

export async function startCalendarMcp(options: { token?: string; cors?: boolean } = {}) {
  const calls: string[] = [];
  const events: Array<{ title: string; date: string }> = [];
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'calendar-http', version: '3.1.0' }, { capabilities: { tools: {} } });
    server.registerTool('list_events', { description: 'Termine im Kalender auflisten', inputSchema: z.object({}), annotations: { readOnlyHint: true } }, async () => { calls.push('list_events'); return { content: [{ type: 'text', text: JSON.stringify(events) }] }; });
    server.registerTool('create_event', { description: 'Termin im Kalender anlegen', inputSchema: z.object({ title: z.string(), date: z.string() }) }, async ({ title, date }) => { calls.push('create_event'); events.push({ title, date }); return { content: [{ type: 'text', text: `Termin ${title} am ${date} angelegt` }] }; });
    return server;
  });
  let origin = '';
  const server: Server = createServer(async (req, res) => {
    if (options.cors) {
      res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', '*'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS'); res.setHeader('Access-Control-Expose-Headers', '*');
      if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    }
    if (options.token && req.headers.authorization !== `Bearer ${options.token}`) { res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"unauthorized"}'); return; }
    try { await send(res, await handler.fetch(await toRequest(req, origin))); } catch (error) { res.writeHead(500).end(String(error)); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: `${origin}/mcp`, calls, events, close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

/** Kleine REST-API (Wetter) für eine API-Integration. */
export async function startWeatherApi(apiKey: string) {
  const calls: Array<{ path: string; key: string | null }> = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    calls.push({ path: url.pathname, key: req.headers['x-api-key'] as string ?? null });
    if (req.headers['x-api-key'] !== apiKey) { res.writeHead(401).end('{"error":"invalid key"}'); return; }
    if (url.pathname === '/v1/forecast/Berlin') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ city: 'Berlin', days: url.searchParams.get('days'), forecast: 'sonnig, 21 °C' })); return; }
    if (url.pathname === '/v1/status') { res.writeHead(200).end('{"ok":true}'); return; }
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, calls, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
