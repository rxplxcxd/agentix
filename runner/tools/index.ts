import os from 'node:os';
import { TOOL_BY_NAME, TOOL_SPECS, type ToolSpec } from '../../src/core/tools/spec';
import { runProcess, which } from '../sandbox';
import { archiveTools } from './archive';
import { blenderTools, findBlender } from './blender';
import { browserTools } from './browser';
import { codeTools } from './code';
import { ok, str, strList, type Capabilities, type ToolImplementation } from './context';
import { fileTools } from './files';
import { gitTools } from './git';
import { artifactTools, mediaTools } from './media';
import { unrealTools } from './unreal';
import { webTools } from './web';
import { devTools } from './devtools';

const planningTools: ToolImplementation[] = [
  { name: 'plan_tasks', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.planTasks({ parentId: (args.parentId as string) || null, tasks: Array.isArray(args.tasks) ? (args.tasks as never) : [] }, ctx.agentId) },
  { name: 'start_task', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.startTask(str(args, 'taskId'), ctx.agentId) },
  { name: 'complete_task', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.completeTask(str(args, 'taskId'), str(args, 'result', { max: 20_000 }), str(args, 'validation', { optional: true, max: 8000 }) || undefined, ctx.agentId) },
  { name: 'fail_task', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.failTask(str(args, 'taskId'), str(args, 'error', { max: 8000 }), ctx.agentId) },
  { name: 'report_status', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.report(str(args, 'message', { max: 500 }), ctx.agentId) },
  { name: 'save_note', permission: 'read', available: () => null, run: (args, ctx) => ctx.planning.saveNote(str(args, 'note', { max: 4000 }), ctx.agentId) },
  { name: 'discover_tools', permission: 'read', available: () => null, run: (args, ctx) => ctx.discoverTools(typeof args.query === 'string' ? args.query.slice(0, 300) : '', args.activate !== false, Array.isArray(args.names) ? args.names.filter((name): name is string => typeof name === 'string').slice(0, 20) : []) },
  { name: 'spawn_subagent', permission: 'execute', available: () => null, run: (args, ctx) => ctx.spawnSubagent({ role: str(args, 'role', { max: 40 }), taskId: str(args, 'taskId', { optional: true }) || undefined, instructions: str(args, 'instructions', { max: 20_000 }), files: strList(args, 'files') }) },
];

export const IMPLEMENTATIONS = new Map<string, ToolImplementation>([...planningTools, ...fileTools, ...archiveTools, ...codeTools, ...gitTools, ...webTools, ...browserTools, ...blenderTools, ...unrealTools, ...mediaTools, ...artifactTools, ...devTools].map((tool) => [tool.name, tool]));

// Jede Spezifikation braucht eine Implementierung – und umgekehrt (keine Tools, die nur im Menü stehen).
for (const spec of TOOL_SPECS) if (!IMPLEMENTATIONS.has(spec.name)) throw new Error(`Tool ${spec.name} ist spezifiziert, aber nicht implementiert.`);
for (const name of IMPLEMENTATIONS.keys()) if (!TOOL_BY_NAME.has(name)) throw new Error(`Tool ${name} ist implementiert, aber nicht spezifiziert.`);

async function version(command: string, args: string[]) {
  const path = await which(command);
  if (!path) return null;
  try { const result = await runProcess(command, args, { cwd: os.tmpdir(), timeoutMs: 15_000, keepEnv: true }); return (result.stdout || result.stderr).split('\n')[0].trim().slice(0, 80) || path; } catch { return null; }
}

/** Misst tatsächlich vorhandene Werkzeuge der Ausführungsumgebung. */
export async function probeCapabilities(cacheDir: string, options: { githubToken: boolean; sandboxUser: string | null }): Promise<Capabilities> {
  const [python, git, ffmpeg] = await Promise.all([version('python3', ['--version']), version('git', ['--version']), version('ffmpeg', ['-version'])]);
  const blender = await findBlender(cacheDir);
  const playwright = await loadPlaywrightIfPresent(cacheDir).catch(() => null);
  const { probeDesktop } = await import('../desktop');
  const { runProcess } = await import('../sandbox');
  const desktop = await probeDesktop((command, args, opts) => runProcess(command, args, { cwd: cacheDir, timeoutMs: opts?.timeoutMs ?? 5000, env: opts?.env })).catch(() => null);
  return { python, node: process.version, git, ffmpeg, blender, playwright, unreal: process.env.UE_ROOT ?? null, githubToken: options.githubToken, sandboxUser: options.sandboxUser, os: process.platform, arch: process.arch, desktop };
}

async function loadPlaywrightIfPresent(cacheDir: string): Promise<string | null> {
  const { createRequire } = await import('node:module');
  const path = await import('node:path');
  for (const base of [process.cwd(), path.join(cacheDir, 'playwright'), '/usr/lib/node_modules', '/usr/local/lib/node_modules']) {
    try { const require = createRequire(path.join(base, 'noop.js')); return `playwright ${require('playwright/package.json').version}`; } catch { /* weiter */ }
  }
  return 'installierbar (wird bei Bedarf geladen)';
}

export function toolSchemas(specs: ToolSpec[]) {
  return specs.map((spec) => ({ name: spec.name, description: spec.description, parameters: spec.parameters }));
}

export function availableSpecs(capabilities: Capabilities, filter?: (spec: ToolSpec) => boolean) {
  return TOOL_SPECS.filter((spec) => (filter ? filter(spec) : true)).filter((spec) => IMPLEMENTATIONS.get(spec.name)!.available(capabilities) === null);
}

export function availabilityReport(capabilities: Capabilities) {
  return Object.fromEntries(TOOL_SPECS.map((spec) => [spec.name, IMPLEMENTATIONS.get(spec.name)!.available(capabilities)]));
}

export { ok };
