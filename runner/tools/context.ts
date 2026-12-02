import type { Artifact, FileOp, ToolPermission } from '../../src/core/types';
import type { EventBus } from '../events';
import type { Repo } from '../repo';

export interface Capabilities {
  python: string | null; node: string | null; git: string | null; ffmpeg: string | null;
  blender: string | null; playwright: string | null; unreal: string | null; githubToken: boolean;
  sandboxUser: string | null; os: string; arch: string;
  /** Desktop-Steuerung (virtueller Bildschirm, Maus/Tastatur, Bildschirmfoto) – erkannt, nicht angenommen. */
  desktop?: import('../desktop').DesktopCapabilities | null;
}

export interface GitHubContext { owner: string; repo: string; token: string; baseBranch: string; workBranch: string; apiUrl: string; serverUrl: string }

export interface ToolResult {
  /** Text für das Modell (gekürzt). */
  content: string;
  /** Strukturierte Daten für die UI. */
  data?: Record<string, unknown>;
  isError?: boolean;
}

export interface PlanningApi {
  planTasks(args: { parentId?: string | null; tasks: Array<{ title: string; description?: string; priority?: number; dependsOn?: string[]; tools?: string[]; validation?: string[] }> }, agentId: string): Promise<ToolResult>;
  startTask(taskId: string, agentId: string): Promise<ToolResult>;
  completeTask(taskId: string, result: string, validation: string | undefined, agentId: string): Promise<ToolResult>;
  failTask(taskId: string, error: string, agentId: string): Promise<ToolResult>;
  report(message: string, agentId: string): Promise<ToolResult>;
  saveNote(note: string, agentId: string): Promise<ToolResult>;
}

export interface ToolContext {
  runId: string;
  agentId: string;
  taskId: string | null;
  callId: string;
  workspace: string;
  cacheDir: string;
  repo: Repo;
  events: EventBus;
  capabilities: Capabilities;
  github: GitHubContext | null;
  secrets: Record<string, string>;
  signal: AbortSignal;
  planning: PlanningApi;
  spawnSubagent: (args: { role: string; taskId?: string; instructions: string; files?: string[] }) => Promise<ToolResult>;
  /** Tool Registry durchsuchen und Integrationswerkzeuge für den aufrufenden Agenten freischalten. */
  discoverTools: (query: string, activate: boolean, names?: string[]) => Promise<ToolResult>;
  publishArtifact: (input: { absolutePath: string; title?: string; description?: string; kind?: Artifact['kind'] }) => Promise<Artifact>;
  /** Idempotente Ausführung externer Aktionen über das Ausführungsjournal. */
  idempotent: <T>(tool: string, args: Record<string, unknown>, run: () => Promise<T>, verify?: () => Promise<T | null>) => Promise<{ result: T; replayed: boolean }>;
  /** Exklusive Schreibsperre für Pfade (Subagent-Konfliktschutz). */
  assertWritable: (relativePath: string) => void;
  fileEvent: (op: FileOp, relativePath: string, extra?: { bytes?: number; diff?: string; artifactId?: string; title?: string }) => void;
  runAs: (command: string, args: string[], options: { cwd: string; timeoutMs: number; env?: Record<string, string>; input?: string }) => Promise<import('../sandbox').ProcessResult>;
}

export interface ToolImplementation {
  name: string;
  permission: ToolPermission;
  available: (capabilities: Capabilities) => string | null; // null = verfügbar, sonst Grund
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
}

export function str(args: Record<string, unknown>, key: string, options: { optional?: boolean; max?: number } = {}): string {
  const value = args[key];
  if (value === undefined || value === null || value === '') {
    if (options.optional) return '';
    throw new Error(`Parameter „${key}“ fehlt.`);
  }
  if (typeof value !== 'string') throw new Error(`Parameter „${key}“ muss Text sein.`);
  if (value.length > (options.max ?? 2_000_000)) throw new Error(`Parameter „${key}“ ist zu lang.`);
  return value;
}
export function num(args: Record<string, unknown>, key: string, fallback: number, min = -Infinity, max = Infinity): number {
  const value = args[key];
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`Parameter „${key}“ muss eine Zahl sein.`);
  return Math.min(max, Math.max(min, parsed));
}
export function strList(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error(`Parameter „${key}“ muss eine Liste von Texten sein.`);
  return value as string[];
}
export const ok = (content: string, data?: Record<string, unknown>): ToolResult => ({ content, data });
