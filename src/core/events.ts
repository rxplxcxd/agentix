import type { AgentEvent, FileOp } from './types';
import { TOOL_BY_NAME } from './tools/spec';

export interface ActivityGroup {
  id: string;
  agentId: string;
  kind: 'group' | 'single';
  events: AgentEvent[];
  summary: string;
  startedAt: string;
  endedAt: string;
  status: 'running' | 'ok' | 'error' | 'warning';
  durationMs: number | null;
}

/** Ereignisarten, die bei aufeinanderfolgendem Auftreten zu einer Aktivitätsgruppe zusammengefasst werden. */
const GROUPABLE = new Set(['tool', 'file', 'model', 'artifact', 'integration']);

const FILE_VERB: Record<FileOp, [string, string]> = {
  read: ['Datei gelesen', 'Dateien gelesen'], create: ['Datei erstellt', 'Dateien erstellt'], modify: ['Datei geändert', 'Dateien geändert'], delete: ['Datei gelöscht', 'Dateien gelöscht'],
  download: ['Download', 'Downloads'], extract: ['Datei extrahiert', 'Dateien extrahiert'], save: ['Datei gespeichert', 'Dateien gespeichert'], check: ['Datei geprüft', 'Dateien geprüft'],
  move: ['Datei verschoben', 'Dateien verschoben'], copy: ['Datei kopiert', 'Dateien kopiert'],
};

/** Zusammenfassung wie „12 Dateien gelesen, 5 Befehle ausgeführt“ – ausschließlich aus echten Ereignissen. */
export function summarize(events: AgentEvent[]): string {
  const fileOps = new Map<FileOp, Set<string>>();
  const toolCounts = new Map<string, number>();
  let modelCalls = 0; let artifacts = 0; let errors = 0; let integrationCalls = 0;
  for (const event of events) {
    if (event.status === 'error') errors += 1;
    if (event.kind === 'file' && event.file) {
      const set = fileOps.get(event.file.op) ?? new Set<string>(); set.add(event.file.path); fileOps.set(event.file.op, set);
    } else if (event.kind === 'integration' && event.tool && event.status !== 'started') {
      integrationCalls += 1;
    } else if (event.kind === 'tool' && event.tool && event.status !== 'started') {
      toolCounts.set(event.tool, (toolCounts.get(event.tool) ?? 0) + 1);
    } else if (event.kind === 'model' && event.status !== 'started') modelCalls += 1;
    else if (event.kind === 'artifact') artifacts += 1;
  }
  const parts: string[] = [];
  for (const [op, files] of fileOps) parts.push(`${files.size} ${files.size === 1 ? FILE_VERB[op][0] : FILE_VERB[op][1]}`);
  const commandTools = ['run_command', 'run_python', 'run_node', 'blender_run', 'blender_render', 'ffmpeg', 'unreal_build'];
  const commands = commandTools.reduce((sum, tool) => sum + (toolCounts.get(tool) ?? 0), 0);
  if (commands) parts.push(`${commands} ${commands === 1 ? 'Befehl' : 'Befehle'} ausgeführt`);
  const searches = (toolCounts.get('web_search') ?? 0) + (toolCounts.get('search_files') ?? 0) + (toolCounts.get('github_search') ?? 0);
  if (searches) parts.push(`${searches} ${searches === 1 ? 'Suche' : 'Suchen'}`);
  const pages = (toolCounts.get('fetch_url') ?? 0) + (toolCounts.get('browser_open') ?? 0);
  if (pages) parts.push(`${pages} ${pages === 1 ? 'Webseite' : 'Webseiten'} gelesen`);
  const gitOps = ['git_commit', 'git_push', 'github_create_pr'].reduce((sum, tool) => sum + (toolCounts.get(tool) ?? 0), 0);
  if (gitOps) parts.push(`${gitOps} Git-${gitOps === 1 ? 'Aktion' : 'Aktionen'}`);
  const others = [...toolCounts.entries()].filter(([tool]) => ![...commandTools, 'web_search', 'search_files', 'github_search', 'fetch_url', 'browser_open', 'git_commit', 'git_push', 'github_create_pr', 'read_file', 'write_file', 'edit_file', 'list_files'].includes(tool));
  const otherCount = others.reduce((sum, [, count]) => sum + count, 0);
  if (otherCount) parts.push(`${otherCount} weitere ${otherCount === 1 ? 'Aktion' : 'Aktionen'}`);
  if (integrationCalls) parts.push(`${integrationCalls} ${integrationCalls === 1 ? 'Integrationsaufruf' : 'Integrationsaufrufe'}`);
  if (modelCalls) parts.push(`${modelCalls} ${modelCalls === 1 ? 'Modellaufruf' : 'Modellaufrufe'}`);
  if (artifacts) parts.push(`${artifacts} ${artifacts === 1 ? 'Ergebnis' : 'Ergebnisse'}`);
  if (errors) parts.push(`${errors} Fehler`);
  return parts.join(', ') || `${events.length} ${events.length === 1 ? 'Aktion' : 'Aktionen'}`;
}

/**
 * Gruppiert die chronologische Ereignisliste. Status-, Nachrichten-, Plan-, Checkpoint-, Subagent- und Ressourcenereignisse
 * bleiben einzeln sichtbar; aufeinanderfolgende Tool-/Dateiaktionen desselben Agenten werden aufklappbar gebündelt.
 */
export function groupEvents(events: AgentEvent[], options: { agentId?: string | null } = {}): ActivityGroup[] {
  const sorted = [...events].filter((event) => !options.agentId || event.agentId === options.agentId).sort((a, b) => a.seq - b.seq);
  // "started"-Ereignisse werden durch ihr Abschlussereignis ersetzt, solange es existiert.
  const finished = new Set(sorted.filter((event) => event.callId && event.status !== 'started').map((event) => event.callId));
  const visible = sorted.filter((event) => !(event.status === 'started' && event.callId && finished.has(event.callId)));
  const groups: ActivityGroup[] = [];
  let current: AgentEvent[] = [];
  const flush = () => {
    if (!current.length) return;
    const first = current[0]; const last = current[current.length - 1];
    const running = current.some((event) => event.status === 'started');
    const failed = current.some((event) => event.status === 'error');
    groups.push({
      id: `g_${first.id}`, agentId: first.agentId, kind: current.length > 1 ? 'group' : 'single', events: current,
      summary: current.length > 1 ? summarize(current) : describe(first), startedAt: first.at, endedAt: last.at,
      status: running ? 'running' : failed ? 'error' : current.some((event) => event.status === 'warning' || event.status === 'blocked') ? 'warning' : 'ok',
      durationMs: Date.parse(last.at) - Date.parse(first.at) + (last.durationMs ?? 0),
    });
    current = [];
  };
  for (const event of visible) {
    if (GROUPABLE.has(event.kind) && !isVisualEvent(event)) {
      if (current.length && current[0].agentId !== event.agentId) flush();
      current.push(event);
    } else {
      flush();
      current = [event];
      flush();
    }
  }
  flush();
  return groups;
}

/** Bild- und Video-Ergebnisse erscheinen als eigene Zwischenmeldung mit Vorschau statt in einer Gruppe. */
export function isVisualEvent(event: AgentEvent): boolean {
  return event.kind === 'artifact' && (event.data?.kind === 'image' || event.data?.kind === 'video');
}

export function describe(event: AgentEvent): string {
  if (event.title) return event.title;
  if (event.tool) return TOOL_BY_NAME.get(event.tool)?.label ?? event.tool;
  return event.kind;
}

export function toolLabel(name: string | null) { return name ? TOOL_BY_NAME.get(name)?.label ?? name : ''; }

/** Dateiaktivität eines Laufs aus Ereignissen (gelesen, erstellt, geändert …). */
export function fileActivity(events: AgentEvent[]) {
  const map = new Map<string, { path: string; ops: FileOp[]; last: AgentEvent; events: AgentEvent[] }>();
  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!event.file) continue;
    const entry = map.get(event.file.path) ?? { path: event.file.path, ops: [], last: event, events: [] };
    if (!entry.ops.includes(event.file.op)) entry.ops.push(event.file.op);
    entry.last = event; entry.events.push(event);
    map.set(event.file.path, entry);
  }
  return [...map.values()].sort((a, b) => b.last.seq - a.last.seq);
}
