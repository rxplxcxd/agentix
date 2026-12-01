/**
 * Einheitliche Tool Registry: native Werkzeuge, MCP-Werkzeuge und API-Operationen mit einheitlicher ID,
 * Herkunft, Schema, Berechtigung und Verfügbarkeit. Der Orchestrator bezieht Werkzeuge ausschließlich hier.
 * Außerdem: dynamische Tool Discovery – der Supervisor wählt anhand der Aufgabe nur passende Integrationen aus.
 */
import type { ToolSpec } from '../tools/spec';
import { classifyTool, decisionFor, externalToolName } from './policy';
import type { InstalledIntegration, IntegrationManifest, PermissionLevel, RegistryTool } from './types';

const NATIVE_LEVEL: Record<ToolSpec['permission'], PermissionLevel> = { read: 'read', write: 'write', execute: 'execute', network: 'read', external: 'write' };

export function nativeRegistryTools(specs: ToolSpec[], available: (spec: ToolSpec) => string | null): RegistryTool[] {
  return specs.map((spec) => {
    const reason = available(spec);
    return {
      id: `native:${spec.name}`, name: spec.name, label: spec.label, description: spec.description, origin: 'native', integrationId: null, integrationName: null,
      schema: spec.parameters, level: spec.name === 'delete_file' ? 'delete' : NATIVE_LEVEL[spec.permission], decision: spec.requiresApproval ? 'approval' : 'auto',
      available: reason === null, unavailableReason: reason, lastSuccessAt: null, errors: [],
    };
  });
}

/** Werkzeuge einer installierten Integration (MCP: zuletzt erkannte Werkzeuge, API: Operationen aus dem Manifest). */
export function integrationRegistryTools(installed: InstalledIntegration, availability: string | null): RegistryTool[] {
  const manifest = installed.manifest;
  if (manifest.kind === 'native') return [];
  const stats = installed.toolStats ?? {};
  if (manifest.kind === 'api') {
    return (manifest.operations ?? []).map((operation) => ({
      id: `api:${installed.id}:${operation.name}`, name: externalToolName('api', installed.id, operation.name), label: `${manifest.name}: ${operation.name}`,
      description: `[${manifest.name} · API] ${operation.description}`, origin: 'api', integrationId: installed.id, integrationName: manifest.name, schema: operation.parameters,
      level: operation.level, decision: decisionFor(installed, operation.name, operation.level), available: availability === null, unavailableReason: availability,
      lastSuccessAt: stats[operation.name]?.lastSuccessAt ?? null, errors: stats[operation.name]?.lastError ? [stats[operation.name].lastError!] : [],
    }));
  }
  return (installed.tools ?? []).map((tool) => {
    const level = tool.level ?? classifyTool(tool);
    return {
      id: `mcp:${installed.id}:${tool.name}`, name: externalToolName('mcp', installed.id, tool.name), label: `${manifest.name}: ${tool.title || tool.name}`,
      description: `[${manifest.name} · MCP] ${(tool.description || tool.title || tool.name).slice(0, 900)}`, origin: 'mcp', integrationId: installed.id, integrationName: manifest.name,
      schema: sanitizeSchema(tool.inputSchema), level, decision: decisionFor(installed, tool.name, level), available: availability === null, unavailableReason: availability,
      lastSuccessAt: stats[tool.name]?.lastSuccessAt ?? null, errors: stats[tool.name]?.lastError ? [stats[tool.name].lastError!] : [], annotations: tool.annotations ?? null,
    };
  });
}

/** Schemas externer Server sind nicht vertrauenswürdig: Größe begrenzen, nur ein Objekt-Schema zulassen. */
export function sanitizeSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || schema.type !== 'object') return { type: 'object', properties: {} };
  const text = JSON.stringify(schema);
  if (text.length > 20_000) return { type: 'object', properties: {}, description: 'Schema gekürzt (zu groß)' };
  return JSON.parse(text) as Record<string, unknown>;
}

// ───────────────────────────── Dynamische Tool Discovery ─────────────────────────────

const normalize = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/** Relevanz einer Integration für eine Aufgabe (0 = nicht benötigt). */
export function integrationRelevance(manifest: IntegrationManifest, taskText: string, toolNames: string[] = []): number {
  const text = normalize(taskText);
  let score = 0;
  for (const keyword of manifest.keywords) {
    const key = normalize(keyword);
    if (!key) continue;
    const pattern = new RegExp(`(^|[^a-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
    if (pattern.test(text)) score += key.length > 5 ? 3 : 2;
  }
  if (normalize(manifest.name).split(/\s+/).some((word) => word.length > 3 && text.includes(word))) score += 2;
  for (const tool of toolNames) if (text.includes(normalize(tool.replace(/_/g, ' ')))) score += 1;
  return score;
}

export interface ToolSelection { integrations: Array<{ id: string; name: string; score: number; reason: string }>; tools: RegistryTool[] }

/**
 * Wählt für eine Aufgabe nur die benötigten Integrationen aus (Supervisor-Entscheidung).
 * Werkzeuge nicht ausgewählter Integrationen landen nicht im Modellkontext, sind aber über discover_tools auffindbar.
 */
export function selectIntegrationTools(installed: InstalledIntegration[], registry: RegistryTool[], taskText: string, options: { maxIntegrations?: number; maxTools?: number; explicit?: string[] } = {}): ToolSelection {
  const ranked = installed
    .filter((item) => item.enabled && item.manifest.kind !== 'native')
    .map((item) => ({ item, score: options.explicit?.includes(item.id) ? 100 : integrationRelevance(item.manifest, taskText, (item.tools ?? []).map((tool) => tool.name)) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, options.maxIntegrations ?? 4);
  const ids = new Set(ranked.map(({ item }) => item.id));
  const tools = registry.filter((tool) => tool.integrationId && ids.has(tool.integrationId) && tool.available && tool.decision !== 'blocked').slice(0, options.maxTools ?? 40);
  return {
    integrations: ranked.map(({ item, score }) => ({ id: item.id, name: item.manifest.name, score, reason: score >= 100 ? 'ausdrücklich angefordert' : `passt zur Aufgabe (Relevanz ${score})` })),
    tools,
  };
}

/** Suche in der Registry (Werkzeug discover_tools). */
export function searchRegistry(registry: RegistryTool[], query: string, limit = 12): RegistryTool[] {
  const words = normalize(query).split(/\W+/).filter((word) => word.length > 2);
  if (!words.length) return registry.filter((tool) => tool.origin !== 'native').slice(0, limit);
  return registry
    .map((tool) => ({ tool, score: words.reduce((sum, word) => sum + (normalize(`${tool.name} ${tool.label} ${tool.description} ${tool.integrationName ?? ''}`).includes(word) ? 1 : 0), 0) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ tool }) => tool);
}

/** Registry-Eintrag → Werkzeugspezifikation für die Agentenschleife. */
export function toToolSpec(tool: RegistryTool): ToolSpec {
  return {
    name: tool.name, category: 'integration', label: tool.label, description: tool.description.slice(0, 1000), permission: tool.level === 'read' ? 'network' : 'external',
    requiresApproval: tool.decision === 'approval', parameters: tool.schema, requires: [],
  };
}
